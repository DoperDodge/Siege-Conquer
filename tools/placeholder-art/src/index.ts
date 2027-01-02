// placeholder-art CLI (§19.6): pnpm --filter @fallpoint/placeholder-art start [-- --out <dir>] [--preview <png>]
// Generates every placeholder sheet from the data registries and writes, to assets/atlases/placeholder/:
//   <group>-<n>.png + <group>.json   RGBA8 atlas pages (team pixels kept on the magenta source ramp) + frame map
//   font-body5x7.png / font-header7x9.png + fonts.json   bitmap font glyph atlases
//   palette.hex / palette.gpl          master palette + team ramp source (68 colors)
//   manifest.json                      groups, pages, counts, ramps
// PNGs are encoded by the shared tiny encoder over node:zlib (no new dependencies). Output is deterministic.

import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import '@fallpoint/shared';
import { ALL_RAMPS, MASTER_PALETTE, PALETTE_SIZE, paletteHex, rgbR, rgbG, rgbB, paletteRGB } from '@fallpoint/shared/data/palette';
import {
  atlasJSON,
  buildFontAtlas,
  encodePNG,
  FONT_5x7,
  FONT_7x9,
  frameName,
  generateArt,
  packSheets,
  toRGBA,
  type SpriteKind,
  type SpriteSheet,
} from '@fallpoint/shared/art/index';
import { previewRGBA } from './preview';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

/** Atlas groups: loaded together by the client (units/structures always; ui for HUD; terrain for the map). */
export const GROUPS: Record<string, readonly SpriteKind[]> = {
  units: ['infantry', 'beast', 'vehicle', 'turret', 'aircraft', 'commander', 't3', 'shadow'],
  structures: ['structure', 'barrel'],
  terrain: ['terrain', 'edge', 'ore'],
  fx: ['projectile', 'explosion', 'effect', 'pickup'],
  ui: ['cameo', 'icon'],
};

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const png = (rgba: Uint8Array, w: number, h: number) => encodePNG(rgba, w, h, (b) => new Uint8Array(deflateSync(b, { level: 9 })));

function main(): void {
  const base = process.env.INIT_CWD ?? process.cwd();
  const outArg = argValue('--out');
  const out = outArg ? resolve(base, outArg) : join(repoRoot, 'assets/atlases/placeholder');
  const previewArg = argValue('--preview');
  const t0 = performance.now();
  const art = generateArt();
  const tGen = performance.now() - t0;

  mkdirSync(out, { recursive: true });
  // Remove stale outputs of a previous run (only files this tool writes).
  for (const f of readdirSync(out)) if (/\.(png|json|hex|gpl)$/.test(f)) rmSync(join(out, f));

  const manifest: {
    generator: string;
    sheets: number;
    frames: number;
    groups: Record<string, { json: string; pages: string[]; sheets: number; frames: number }>;
    fonts: string;
    palette: string[];
    ramps: { id: number; name: string; indices: readonly number[] }[];
  } = {
    generator: 'fallpoint-placeholder-art',
    sheets: art.sheets.length,
    frames: art.sheets.reduce((n, s) => n + s.frames.length, 0),
    groups: {},
    fonts: 'fonts.json',
    palette: Array.from({ length: PALETTE_SIZE }, (_, i) => paletteHex(i)),
    ramps: ALL_RAMPS.map((r) => ({ id: r.id, name: r.name, indices: r.indices })),
  };

  const assigned = new Set<SpriteSheet>();
  for (const [group, kinds] of Object.entries(GROUPS)) {
    const sheets = art.sheets.filter((s) => kinds.includes(s.kind));
    sheets.forEach((s) => assigned.add(s));
    if (!sheets.length) continue;
    const packed = packSheets(sheets, { maxSize: 2048, padding: 1 });
    const images = packed.pages.map((_, i) => `${group}-${i}.png`);
    packed.pages.forEach((p, i) => writeFileSync(join(out, images[i]), png(toRGBA({ w: p.w, h: p.h, px: p.px }, null), p.w, p.h)));
    const json = atlasJSON(packed, images, (f) => frameName(f.sheet.key, f.frame.anim, f.frame.dir, f.frame.frame));
    writeFileSync(join(out, `${group}.json`), JSON.stringify(json));
    manifest.groups[group] = { json: `${group}.json`, pages: images, sheets: sheets.length, frames: packed.frames.length };
    console.log(`  ${group.padEnd(10)} ${String(sheets.length).padStart(4)} sheets ${String(packed.frames.length).padStart(5)} frames  ${packed.pages.map((p) => `${p.w}×${p.h}`).join(', ')}`);
  }
  const orphans = art.sheets.filter((s) => !assigned.has(s));
  if (orphans.length) throw new Error(`Sheets with no atlas group: ${orphans.map((s) => s.key).join(', ')}`);

  // Fonts: white glyphs (tinted to an exact palette color at runtime).
  const fonts: Record<string, { image: string; cellW: number; cellH: number; descent: number; lineH: number; spacing: number; glyphH: number; glyphs: Record<number, [number, number, number]> }> = {};
  for (const font of [FONT_5x7, FONT_7x9]) {
    const a = buildFontAtlas(font);
    const image = `font-${font.name}.png`;
    writeFileSync(join(out, image), png(toRGBA(a.img, null), a.img.w, a.img.h));
    const glyphs: Record<number, [number, number, number]> = {};
    for (const [cp, r] of a.rects) glyphs[cp] = [r.x, r.y, r.w];
    fonts[font.name] = { image, cellW: font.cellW, cellH: font.cellH, descent: font.descent, lineH: font.lineH, spacing: font.spacing, glyphH: a.cellH, glyphs };
  }
  writeFileSync(join(out, 'fonts.json'), JSON.stringify(fonts));

  // Palette files: hex list and GIMP palette (64 master + 4 team-ramp source colors).
  writeFileSync(join(out, 'palette.hex'), Array.from({ length: PALETTE_SIZE }, (_, i) => paletteHex(i).replace('#', '')).join('\n') + '\n');
  const gpl = ['GIMP Palette', 'Name: FALLPOINT Resurrect 64 + team ramp', 'Columns: 8', '#'];
  for (let i = 0; i < PALETTE_SIZE; i++) {
    const c = paletteRGB(i);
    gpl.push(`${String(rgbR(c)).padStart(3)} ${String(rgbG(c)).padStart(3)} ${String(rgbB(c)).padStart(3)}\t${i < MASTER_PALETTE.length ? `r64-${i}` : `team-${i - MASTER_PALETTE.length}`}`);
  }
  writeFileSync(join(out, 'palette.gpl'), gpl.join('\n') + '\n');
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 1));

  if (previewArg) {
    const p = previewRGBA(art);
    const path = resolve(base, previewArg);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, png(p.rgba, p.w, p.h));
    console.log(`  preview    ${path} (${p.w}×${p.h})`);
  }
  console.log(`placeholder-art: ${manifest.sheets} sheets, ${manifest.frames} frames → ${out} (generate ${tGen.toFixed(0)} ms, total ${(performance.now() - t0).toFixed(0)} ms)`);
}

main();
