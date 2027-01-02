// Atlas packing for generated sheets (§19.5: atlases ≤ 2048² preferred, ≤ 4096² max; §21.7 mobile).
// Each sheet becomes one block (rows = stored directions, columns = all animation frames in order) so sheets
// stay contiguous and human-readable; blocks are shelf-packed into indexed pages (1 byte per pixel).

import { CLEAR, type IndexedImage } from './image';
import { storedDirs, type SpriteFrame, type SpriteSheet } from './types';

export interface AtlasPage {
  w: number;
  h: number;
  /** Indexed pixels (palette indices, 255 = transparent). */
  px: Uint8Array;
}

export interface PackedFrame {
  sheet: SpriteSheet;
  frame: SpriteFrame;
  page: number;
  x: number;
  y: number;
}

export interface PackOptions {
  maxSize?: number;
  /** Transparent gap between frames / blocks (default 1). */
  padding?: number;
}

export interface PackResult {
  pages: AtlasPage[];
  frames: PackedFrame[];
}

/** Block layout of one sheet: frame → (col, row). */
export function sheetGrid(sheet: SpriteSheet): { cols: number; rows: number; cell: (f: SpriteFrame) => [number, number] } {
  const dirs = storedDirs(sheet.dirs, sheet.mirror);
  const animNames = Object.keys(sheet.anims);
  const offsets: Record<string, number> = {};
  let cols = 0;
  for (const a of animNames) {
    offsets[a] = cols;
    cols += sheet.anims[a];
  }
  return {
    cols,
    rows: dirs.length,
    cell: (f) => [offsets[f.anim] + f.frame, dirs.indexOf(f.dir)],
  };
}

interface Block {
  sheet: SpriteSheet;
  w: number;
  h: number;
  page: number;
  x: number;
  y: number;
}

export function packSheets(sheets: readonly SpriteSheet[], opts: PackOptions = {}): PackResult {
  const max = opts.maxSize ?? 2048;
  const pad = opts.padding ?? 1;
  const blocks: Block[] = sheets.map((sheet) => {
    const g = sheetGrid(sheet);
    return { sheet, w: g.cols * (sheet.w + pad) + pad, h: g.rows * (sheet.h + pad) + pad, page: 0, x: 0, y: 0 };
  });
  for (const b of blocks) if (b.w > max || b.h > max) throw new Error(`Sheet ${b.sheet.key} (${b.w}×${b.h}) exceeds atlas size ${max}`);
  // Shelf packing, tallest first (stable by key for determinism).
  const order = [...blocks].sort((a, b) => b.h - a.h || b.w - a.w || (a.sheet.key < b.sheet.key ? -1 : 1));
  const pageHeights: number[] = [];
  let page = 0;
  let x = 0;
  let y = 0;
  let shelfH = 0;
  for (const b of order) {
    if (x + b.w > max) {
      x = 0;
      y += shelfH;
      shelfH = 0;
    }
    if (y + b.h > max) {
      pageHeights[page] = y;
      page++;
      x = 0;
      y = 0;
      shelfH = 0;
    }
    b.page = page;
    b.x = x;
    b.y = y;
    x += b.w;
    shelfH = Math.max(shelfH, b.h);
    pageHeights[page] = Math.max(pageHeights[page] ?? 0, y + shelfH);
  }
  const pages: AtlasPage[] = pageHeights.map((h) => {
    const ph = Math.max(4, Math.ceil(h / 4) * 4);
    const px = new Uint8Array(max * ph);
    px.fill(CLEAR);
    return { w: max, h: ph, px };
  });
  // Shrink page width to the used width (rounded to 4) for small sets.
  const usedW = pages.map(() => 0);
  for (const b of blocks) usedW[b.page] = Math.max(usedW[b.page], b.x + b.w);
  const frames: PackedFrame[] = [];
  for (const b of blocks) {
    const g = sheetGrid(b.sheet);
    for (const f of b.sheet.frames) {
      const [c, r] = g.cell(f);
      const fx = b.x + pad + c * (b.sheet.w + pad);
      const fy = b.y + pad + r * (b.sheet.h + pad);
      blitIndexed(pages[b.page], f.img, fx, fy);
      frames.push({ sheet: b.sheet, frame: f, page: b.page, x: fx, y: fy });
    }
  }
  for (let i = 0; i < pages.length; i++) {
    const w = Math.max(4, Math.ceil(usedW[i] / 4) * 4);
    if (w < pages[i].w) pages[i] = cropPage(pages[i], w);
  }
  return { pages, frames };
}

function blitIndexed(page: AtlasPage, img: IndexedImage, x: number, y: number): void {
  for (let j = 0; j < img.h; j++) page.px.set(img.px.subarray(j * img.w, (j + 1) * img.w), (y + j) * page.w + x);
}

function cropPage(p: AtlasPage, w: number): AtlasPage {
  const px = new Uint8Array(w * p.h);
  for (let y = 0; y < p.h; y++) px.set(p.px.subarray(y * p.w, y * p.w + w), y * w);
  return { w, h: p.h, px };
}

/** JSON atlas description (TexturePacker-like "hash" format + FALLPOINT sheet metadata). */
export interface AtlasJSON {
  meta: { app: string; version: string; images: string[]; format: 'RGBA8888'; scale: 1; palette: 'resurrect-64+team' };
  sheets: Record<
    string,
    {
      kind: string;
      w: number;
      h: number;
      dirs: number;
      mirror: boolean;
      anims: Record<string, number>;
      anchor: { x: number; y: number };
      fps: number;
      team: boolean;
      meta?: Record<string, number | string | boolean>;
    }
  >;
  frames: Record<string, { page: number; x: number; y: number; w: number; h: number }>;
}

export function atlasJSON(result: PackResult, images: string[], frameNameOf: (f: PackedFrame) => string): AtlasJSON {
  const sheets: AtlasJSON['sheets'] = {};
  const frames: AtlasJSON['frames'] = {};
  for (const f of result.frames) {
    const s = f.sheet;
    if (!sheets[s.key]) sheets[s.key] = { kind: s.kind, w: s.w, h: s.h, dirs: s.dirs, mirror: s.mirror, anims: s.anims, anchor: s.anchor, fps: s.fps, team: s.team, ...(s.meta ? { meta: s.meta } : {}) };
    frames[frameNameOf(f)] = { page: f.page, x: f.x, y: f.y, w: s.w, h: s.h };
  }
  return { meta: { app: 'fallpoint-placeholder-art', version: '1', images, format: 'RGBA8888', scale: 1, palette: 'resurrect-64+team' }, sheets, frames };
}
