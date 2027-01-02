// Helpers to assemble SpriteSheets from per-frame render callbacks, plus shared crop/centering logic.

import { CLEAR, createImage, outline, blit, type IndexedImage } from './image';
import { isTeamIndex } from '../data/palette';
import { storedDirs, type SpriteFrame, type SpriteKind, type SpriteSheet } from './types';

export type FrameRenderer = (anim: string, dir: number, frame: number) => IndexedImage;

export interface SheetSpec {
  key: string;
  kind: SpriteKind;
  w: number;
  h: number;
  dirs: 1 | 8 | 16;
  mirror: boolean;
  anims: Record<string, number>;
  anchor: { x: number; y: number };
  fps?: number;
  meta?: SpriteSheet['meta'];
}

/** Build a sheet by calling `render` for every stored (anim, dir, frame). */
export function buildSheet(spec: SheetSpec, render: FrameRenderer): SpriteSheet {
  const frames: SpriteFrame[] = [];
  const dirs = storedDirs(spec.dirs, spec.mirror);
  for (const anim of Object.keys(spec.anims)) {
    for (const dir of dirs) {
      for (let f = 0; f < spec.anims[anim]; f++) frames.push({ anim, dir, frame: f, img: render(anim, dir, f) });
    }
  }
  return {
    key: spec.key,
    kind: spec.kind,
    w: spec.w,
    h: spec.h,
    dirs: spec.dirs,
    mirror: spec.mirror,
    anims: { ...spec.anims },
    anchor: { ...spec.anchor },
    team: frames.some((f) => hasTeam(f.img)),
    fps: spec.fps ?? 10,
    frames,
    meta: spec.meta,
  };
}

export function hasTeam(img: IndexedImage): boolean {
  for (let i = 0; i < img.px.length; i++) if (isTeamIndex(img.px[i])) return true;
  return false;
}

/** Bounding box of opaque pixels (inclusive-exclusive), or null when empty. */
export function opaqueBounds(img: IndexedImage): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = img.w;
  let y0 = img.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (img.px[y * img.w + x] === CLEAR) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

export function cropImage(img: IndexedImage, x: number, y: number, w: number, h: number): IndexedImage {
  const out = createImage(w, h);
  blit(out, img, -x, -y);
  return out;
}

/**
 * Returns true (and marks `meta.clipped`) when the content did not fit.
 * Sheets rendered on an oversized scratch canvas (all with the same anchor) are cropped to `w × h` so the union
 * of their content is centred. Keeps big/rotated models inside the §19.2 canvas without hand-tuned anchors.
 * Content larger than the canvas is clipped (tests check that this never happens for generated units).
 */
export function centerCrop(sheets: SpriteSheet[], w: number, h: number): boolean {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of sheets) {
    for (const f of s.frames) {
      const b = opaqueBounds(f.img);
      if (!b) continue;
      x0 = Math.min(x0, b.x0);
      y0 = Math.min(y0, b.y0);
      x1 = Math.max(x1, b.x1);
      y1 = Math.max(y1, b.y1);
    }
  }
  if (!Number.isFinite(x0)) return false;
  const cx = Math.floor((x0 + x1 - w) / 2);
  const cy = Math.floor((y0 + y1 - h) / 2);
  for (const s of sheets) {
    for (const f of s.frames) f.img = cropImage(f.img, cx, cy, w, h);
    s.w = w;
    s.h = h;
    s.anchor = { x: s.anchor.x - cx, y: s.anchor.y - cy };
  }
  const clipped = x1 - x0 > w || y1 - y0 > h;
  if (clipped) for (const s of sheets) s.meta = { ...s.meta, clipped: true };
  return clipped;
}

/** Outline every frame of a sheet with the ink color (§19.1 rule 11, §19.3 readability). */
export function outlineSheet(sheet: SpriteSheet, color = 0): void {
  for (const f of sheet.frames) f.img = outline(f.img, color);
}
