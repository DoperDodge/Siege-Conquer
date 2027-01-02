// Client art library: the §19.6 placeholder sprite sheets as Pixi textures. Shared by the renderer and the HUD.
//
// The sheets come from the shared generator (generateArt, deterministic, DOM-free) at first use. That's about
// 300 ms once per page load, so no build step or asset fetch is needed and every client draws identical pixels
// (D-CLIENT-12). They're packed into indexed atlas pages (≤ 2048², §19.5) split into two sets:
//  - plain pages: sheets without team pixels (terrain, fx, icons, shadows...), baked to RGBA once;
//  - team pages: sheets with the reserved team ramp (§19.1 rule 7), baked once per player ramp on first use.
// Baking per ramp is the palette swap done on the CPU at load time; pixels stay exactly on-palette.
//
// Sprites are never rotated (§19.1 rule 4): frame() resolves a logical direction to a stored frame plus a
// horizontal mirror for "draw 9, mirror 7" sheets. Use placeSprite() to put the sheet anchor on a whole pixel.
import {
  buildFontAtlas,
  FONT_5x7,
  FONT_7x9,
  frameName,
  generateArt,
  packSheets,
  resolveDir,
  toRGBA,
  type ArtSet,
  type AtlasPage,
  type FontAtlas,
  type PackResult,
  type SpriteSheet,
} from '@fallpoint/shared/art/index';
import { NEUTRAL_RAMP, PLAYER_RAMPS, type RampDef } from '@fallpoint/shared/data/palette';
import { BufferImageSource, Rectangle, Texture, type Sprite } from 'pixi.js';

/** One drawable frame. */
export interface FrameRef {
  texture: Texture;
  /** Draw mirrored horizontally (sprite.scale.x = −1). */
  flip: boolean;
  /** Sheet anchor (ground contact / footprint origin) in canvas px, already mirrored when `flip`. */
  ax: number;
  ay: number;
  w: number;
  h: number;
  sheet: SpriteSheet;
}

interface FrameLoc {
  set: 0 | 1; // 0 plain, 1 team
  page: number;
  x: number;
  y: number;
}

export interface FontTexture {
  atlas: FontAtlas;
  /** White glyph atlas; tint sprites with an exact palette color. */
  texture: Texture;
  /** Glyph textures by code point (missing glyphs fall back to '?'). */
  glyph(cp: number): Texture;
}

const MAX_PAGE = 2048;

/** RGBA texture from an indexed image/page; nearest sampling (§19.1 rule 2). */
export function indexedTexture(img: { w: number; h: number; px: Uint8Array }, ramp: RampDef | null = null): Texture {
  const source = new BufferImageSource({ resource: toRGBA(img, ramp), width: img.w, height: img.h, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' });
  return new Texture({ source });
}

export class ArtLibrary {
  readonly art: ArtSet;
  private readonly packs: [PackResult, PackResult];
  private readonly locs = new Map<string, FrameLoc>();
  /** `${set}:${page}:${rampId}` → base page texture. */
  private readonly pageTex = new Map<string, Texture>();
  /** `${rampId}|${frameName}|${flip}` → frame ref. */
  private readonly frames = new Map<string, FrameRef>();
  private readonly fonts = new Map<string, FontTexture>();
  private destroyed = false;

  constructor(art: ArtSet = generateArt()) {
    this.art = art;
    const plain = art.sheets.filter((s) => !s.team);
    const team = art.sheets.filter((s) => s.team);
    this.packs = [packSheets(plain, { maxSize: MAX_PAGE }), packSheets(team, { maxSize: MAX_PAGE })];
    this.packs.forEach((p, set) => {
      for (const f of p.frames) this.locs.set(frameName(f.sheet.key, f.frame.anim, f.frame.dir, f.frame.frame), { set: set as 0 | 1, page: f.page, x: f.x, y: f.y });
    });
  }

  sheet(key: string): SpriteSheet | undefined {
    return this.art.byKey.get(key);
  }

  has(key: string): boolean {
    return this.art.byKey.has(key);
  }

  /** Indexed atlas pages (tests / debugging). */
  pages(team: boolean): readonly AtlasPage[] {
    return this.packs[team ? 1 : 0].pages;
  }

  /**
   * Frame for a logical direction (0 = east, clockwise; 8 or 16 dirs; ignored for 1-dir sheets). Unknown
   * animations fall back to the sheet's first animation, out-of-range frames wrap. `ramp` = owner's team
   * ramp (ignored for sheets without team pixels; null keeps the magenta source ramp).
   */
  frame(key: string, anim: string, dir: number, frame: number, ramp: RampDef | null = null): FrameRef | null {
    const sheet = this.art.byKey.get(key);
    if (!sheet) return null;
    const a = sheet.anims[anim] !== undefined ? anim : Object.keys(sheet.anims)[0];
    const n = sheet.anims[a] ?? 1;
    const fi = ((frame % n) + n) % n;
    const r = resolveDir(sheet.dirs, sheet.mirror, dir);
    const name = frameName(key, a, r.dir, fi);
    const rampId = sheet.team && ramp ? ramp.id : -1;
    const ck = `${rampId}|${name}|${r.flip ? 1 : 0}`;
    const hit = this.frames.get(ck);
    if (hit) return hit;
    const loc = this.locs.get(name);
    if (!loc) return null;
    const base = this.page(loc.set, loc.page, sheet.team ? ramp : null);
    const texture = new Texture({ source: base.source, frame: new Rectangle(loc.x, loc.y, sheet.w, sheet.h) });
    const ref: FrameRef = { texture, flip: r.flip, ax: r.flip ? sheet.w - sheet.anchor.x : sheet.anchor.x, ay: sheet.anchor.y, w: sheet.w, h: sheet.h, sheet };
    this.frames.set(ck, ref);
    return ref;
  }

  /** Frame index of a looping animation at its sheet fps (8–12 fps, §19.1 rule 10), from a wall-clock time. */
  animFrame(sheet: SpriteSheet, anim: string, nowMs: number, phase = 0): number {
    const n = sheet.anims[anim] ?? 1;
    if (n <= 1) return 0;
    return (Math.floor((nowMs * sheet.fps) / 1000) + phase) % n;
  }

  /** White bitmap font atlas (§19.1 rule 11): 'body' = 5×7, 'header' = 7×9. */
  font(which: 'body' | 'header'): FontTexture {
    const hit = this.fonts.get(which);
    if (hit) return hit;
    const atlas = buildFontAtlas(which === 'header' ? FONT_7x9 : FONT_5x7, 9);
    const texture = indexedTexture(atlas.img);
    const glyphs = new Map<number, Texture>();
    const ft: FontTexture = {
      atlas,
      texture,
      glyph(cp) {
        const c = atlas.rects.has(cp) ? cp : 63;
        const g = glyphs.get(c);
        if (g) return g;
        const r = atlas.rects.get(c)!;
        const t = new Texture({ source: texture.source, frame: new Rectangle(r.x, r.y, r.w, atlas.cellH) });
        glyphs.set(c, t);
        return t;
      },
    };
    this.fonts.set(which, ft);
    return ft;
  }

  private page(set: 0 | 1, page: number, ramp: RampDef | null): Texture {
    const k = `${set}:${page}:${ramp ? ramp.id : -1}`;
    let t = this.pageTex.get(k);
    if (!t) {
      t = indexedTexture(this.packs[set].pages[page], ramp);
      this.pageTex.set(k, t);
    }
    return t;
  }

  /** Number of baked page textures (tests: ramps are baked lazily). */
  get bakedPages(): number {
    return this.pageTex.size;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const t of this.pageTex.values()) t.destroy(true);
    for (const f of this.fonts.values()) f.texture.destroy(true);
    this.pageTex.clear();
    this.frames.clear();
    this.fonts.clear();
  }
}

let shared: ArtLibrary | null = null;

/** The page-wide art library (generated on first call; textures live for the page lifetime). */
export function getArt(): ArtLibrary {
  if (!shared) shared = new ArtLibrary();
  return shared;
}

/** Team ramp of a player color id (PublicPlayer.color); neutral for owner −1 / unknown. */
export function rampOf(color: number | undefined): RampDef {
  return color === undefined || color < 0 ? NEUTRAL_RAMP : PLAYER_RAMPS[color % PLAYER_RAMPS.length];
}

/**
 * Point a sprite at a frame with the sheet anchor on world pixel (x, y). Positions are rounded to whole native
 * pixels (§19.1 rule 3); mirrored frames use scale.x = −1, never rotation.
 */
export function placeSprite(s: Sprite, f: FrameRef, x: number, y: number): void {
  s.texture = f.texture;
  const px = Math.round(x);
  const py = Math.round(y);
  if (f.flip) {
    // Mirrored: texture x = 0 lands at position.x and runs leftwards, so the left edge is position.x − w.
    s.scale.x = -1;
    s.position.set(px - f.ax + f.w, py - f.ay);
  } else {
    s.scale.x = 1;
    s.position.set(px - f.ax, py - f.ay);
  }
}
