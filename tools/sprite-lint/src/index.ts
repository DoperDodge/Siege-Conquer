// sprite-lint CLI (§19.5): pnpm --filter @fallpoint/sprite-lint start [dir]
// Lints every JSON atlas (+ its PNG pages) in `dir` (default assets/atlases/placeholder) and palette-checks
// any other PNG found there (hand-authored sheets). Exit code 1 when errors are found.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG } from '@fallpoint/shared/art/png';
import type { AtlasJSON } from '@fallpoint/shared/art/pack';
import { errorCount, lintAtlas, lintPixels, mergeReports, type LintReport, type RGBAImage } from './lint';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

function readPNG(path: string): RGBAImage {
  const d = decodePNG(new Uint8Array(readFileSync(path)), (b) => new Uint8Array(inflateSync(b)));
  return { w: d.w, h: d.h, rgba: d.rgba };
}

function main(): number {
  const arg = process.argv.slice(2).find((a) => !a.startsWith('-'));
  // pnpm runs scripts inside the package dir; resolve user paths against where pnpm was invoked (INIT_CWD).
  const base = process.env.INIT_CWD ?? process.cwd();
  const dir = arg ? resolve(base, arg) : join(repoRoot, 'assets/atlases/placeholder');
  const verbose = process.argv.includes('--verbose');
  let files: string[];
  try {
    files = walk(dir);
  } catch {
    console.error(`sprite-lint: cannot read ${dir} (run the placeholder-art generator first?)`);
    return 1;
  }
  const reports: LintReport[] = [];
  const covered = new Set<string>();
  for (const f of files.filter((p) => p.endsWith('.json'))) {
    let atlas: AtlasJSON;
    try {
      atlas = JSON.parse(readFileSync(f, 'utf8')) as AtlasJSON;
    } catch {
      continue;
    }
    if (!atlas?.meta?.images || !atlas.sheets || !atlas.frames) continue;
    const pages = atlas.meta.images.map((img) => {
      const p = join(dirname(f), img);
      covered.add(p);
      return readPNG(p);
    });
    reports.push(lintAtlas(atlas, pages, f.slice(dir.length + 1)));
  }
  for (const f of files.filter((p) => p.endsWith('.png') && !covered.has(p))) {
    const img = readPNG(f);
    reports.push({ issues: lintPixels(img, f.slice(dir.length + 1)), sheets: 0, frames: 0, pixels: img.w * img.h, teamCoverage: {} });
  }
  const r = mergeReports(reports);
  const errors = errorCount(r);
  const warnings = r.issues.length - errors;
  const shown = verbose ? r.issues : r.issues.slice(0, 60);
  for (const i of shown) console.log(`${i.severity === 'error' ? 'ERROR' : 'warn '} [${i.rule}] ${i.where}: ${i.message}`);
  if (shown.length < r.issues.length) console.log(`… ${r.issues.length - shown.length} more (use --verbose)`);
  const cov = Object.values(r.teamCoverage);
  const minCov = cov.length ? Math.min(...cov) : 1;
  console.log(
    `sprite-lint: ${dir}\n  ${r.sheets} sheets, ${r.frames} frames, ${(r.pixels / 1e6).toFixed(2)} MP checked; ` +
      `unit team coverage min ${(minCov * 100).toFixed(1)}%\n  ${errors} error(s), ${warnings} warning(s)`,
  );
  return errors > 0 ? 1 : 0;
}

process.exitCode = main();
