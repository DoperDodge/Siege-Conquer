// Pooled, immediate-mode sprite drawing for the native render target (§21.7, perf §21.8).
//
//  - SpriteLayer: a Container with a grow-only pool of Sprites. Each frame: begin(), then next()/frame()/rect()
//    hand out pooled sprites in draw order, end() hides the unused tail. No per-frame allocation once warm.
//  - SortedDraw: collects sprite commands with a sort key (ground y for the y-sorted layers, §21.7 step 3), sorts
//    them with one numeric TypedArray sort (key = y·2¹⁶ + command index, so equal-y commands keep their order,
//    e.g. a turret right after its hull) and flushes them into a SpriteLayer.
//  - Swatches: the 64 master colors as 1×1 sub-textures of one 64×1 texture; a solid w×h rectangle is a swatch
//    sprite scaled by integers (exact, on-palette, and batched with everything else).
//  - DitherCache: frames with a 4×4 Bayer mask baked in (ghosts, plans, stealthed units, thin ore) — transparency by
//    ordered dithering, never alpha (§19.1 rule 8).
import { findFrame, resolveDir, type IndexedImage } from '@fallpoint/shared/art/index';
import { BAYER4, MASTER_COUNT, MASTER_PALETTE, TRANSPARENT, type RampDef } from '@fallpoint/shared/data/palette';
import { BufferImageSource, Container, Rectangle, Sprite, Texture } from 'pixi.js';
import { indexedTexture, placeSprite, type ArtLibrary, type FrameRef } from '../assets/art';

export class SpriteLayer {
  readonly container = new Container();
  private readonly pool: Sprite[] = [];
  private n = 0;

  /** Sprites handed out since begin(). */
  get count(): number {
    return this.n;
  }

  begin(): void {
    this.n = 0;
  }

  /** Next pooled sprite (visible, scale reset to 1). */
  next(): Sprite {
    let s = this.pool[this.n];
    if (!s) {
      s = new Sprite();
      s.visible = false;
      this.pool.push(s);
      this.container.addChild(s);
    }
    this.n++;
    s.visible = true;
    return s;
  }

  /** A sheet frame with its anchor on world px (x, y) (art.placeSprite: whole pixels, mirroring by scale.x = −1). */
  frame(f: FrameRef, x: number, y: number): Sprite {
    const s = this.next();
    placeSprite(s, f, x, y);
    s.scale.y = 1;
    return s;
  }

  /** A texture at (x, y) with integer scales (rectangles from swatches, rings, blips). */
  tex(t: Texture, x: number, y: number, sx = 1, sy = 1): Sprite {
    const s = this.next();
    s.texture = t;
    s.position.set(x, y);
    s.scale.set(sx, sy);
    return s;
  }

  /** Hide the pooled sprites not used this frame. */
  end(): void {
    for (let i = this.n; i < this.pool.length; i++) {
      const s = this.pool[i];
      if (!s.visible) break; // invariant: everything after the first hidden sprite is hidden too
      s.visible = false;
    }
  }

  destroy(): void {
    // Textures belong to the art library / caches; only the display objects are ours.
    this.container.destroy({ children: true });
    this.pool.length = 0;
  }
}

const MAX_CMDS = 65536;
/** Added to sort-y so slightly negative world y (sprites above the map edge) still sort numerically. */
const Y_BIAS = 4096;

export class SortedDraw {
  private tex: Texture[] = [];
  private x = new Float64Array(1024);
  private y = new Float64Array(1024);
  private sx = new Float32Array(1024);
  private sy = new Float32Array(1024);
  private keys = new Float64Array(1024);
  private n = 0;

  get count(): number {
    return this.n;
  }

  begin(): void {
    this.n = 0;
  }

  private grow(): void {
    const cap = this.x.length * 2;
    const g = <A extends Float64Array | Float32Array>(a: A, ctor: new (n: number) => A): A => {
      const b = new ctor(cap);
      b.set(a);
      return b;
    };
    this.x = g(this.x, Float64Array);
    this.y = g(this.y, Float64Array);
    this.sx = g(this.sx, Float32Array);
    this.sy = g(this.sy, Float32Array);
    this.keys = g(this.keys, Float64Array);
  }

  /** Queue a sheet frame with its anchor on (x, y) (rounded to whole px), sorted by `sortY` (world px). */
  frame(f: FrameRef, x: number, y: number, sortY: number): void {
    const px = Math.round(x);
    const py = Math.round(y);
    this.add(f.texture, f.flip ? px - f.ax + f.w : px - f.ax, py - f.ay, f.flip ? -1 : 1, 1, sortY);
  }

  /**
   * Queue a texture with its top-left at (x, y) and integer scales (sx, sy); sx = −1 mirrors a frame (x is then its
   * right edge). Commands with equal sort keys keep their queue order (a turret right after its hull).
   */
  add(t: Texture, x: number, y: number, sx: number, sy: number, sortY: number): void {
    if (this.n >= MAX_CMDS) return;
    if (this.n >= this.x.length) this.grow();
    const i = this.n++;
    this.tex[i] = t;
    this.x[i] = x;
    this.y[i] = y;
    this.sx[i] = sx;
    this.sy[i] = sy;
    this.keys[i] = Math.max(0, Math.round(sortY) + Y_BIAS) * MAX_CMDS + i;
  }

  /** Sort by key and emit into `layer` (between its begin() and end()). */
  flush(layer: SpriteLayer): void {
    const n = this.n;
    const keys = this.keys.subarray(0, n);
    keys.sort();
    for (let k = 0; k < n; k++) {
      const key = keys[k];
      const i = key - Math.floor(key / MAX_CMDS) * MAX_CMDS;
      const s = layer.next();
      s.texture = this.tex[i];
      s.position.set(this.x[i], this.y[i]);
      s.scale.set(this.sx[i], this.sy[i]);
    }
    // Drop texture references so evicted textures can be collected.
    for (let k = 0; k < n; k++) this.tex[k] = Texture.EMPTY;
    this.n = 0;
  }
}

interface SheetFrames {
  /** ramp id (−1 = none) → anim → FrameRef per (dir · frames + frame). */
  byRamp: Map<number, Map<string, (FrameRef | null | undefined)[]>>;
  dirs: number;
  team: boolean;
  anims: Readonly<Record<string, number>>;
  firstAnim: string;
}

/**
 * Allocation-free front for ArtLibrary.frame(): resolved FrameRefs are memoized per sheet / ramp / anim in arrays
 * indexed by direction and frame, so the per-sprite cost in a frame is a few Map lookups with existing strings.
 */
export class FrameCache {
  private readonly sheets = new Map<string, SheetFrames | null>();

  constructor(readonly lib: ArtLibrary) {}

  has(key: string): boolean {
    return this.sheetFrames(key) !== null;
  }

  private sheetFrames(key: string): SheetFrames | null {
    let sf = this.sheets.get(key);
    if (sf === undefined) {
      const sheet = this.lib.sheet(key);
      sf = sheet ? { byRamp: new Map(), dirs: sheet.dirs, team: sheet.team, anims: sheet.anims, firstAnim: Object.keys(sheet.anims)[0] ?? '' } : null;
      this.sheets.set(key, sf);
    }
    return sf;
  }

  /** Frame of `anim` (falls back to the sheet's first anim), logical direction `dir`, frame index wrapped. */
  get(key: string, anim: string, dir: number, frame: number, ramp: RampDef | null): FrameRef | null {
    const sf = this.sheetFrames(key);
    if (!sf) return null;
    const rid = sf.team && ramp ? ramp.id : -1;
    let byAnim = sf.byRamp.get(rid);
    if (!byAnim) {
      byAnim = new Map();
      sf.byRamp.set(rid, byAnim);
    }
    const a = sf.anims[anim] !== undefined ? anim : sf.firstAnim;
    const n = sf.anims[a] ?? 1;
    let arr = byAnim.get(a);
    if (!arr) {
      arr = new Array(Math.max(1, sf.dirs) * n);
      byAnim.set(a, arr);
    }
    const dirs = Math.max(1, sf.dirs);
    const d = ((dir % dirs) + dirs) % dirs;
    const fi = ((frame % n) + n) % n;
    const idx = d * n + fi;
    let r = arr[idx];
    if (r === undefined) {
      r = this.lib.frame(key, a, d, fi, ramp);
      arr[idx] = r;
    }
    return r;
  }

  /** Frame count of an animation (0 if the sheet or anim is missing). */
  frames(key: string, anim: string): number {
    const sf = this.sheetFrames(key);
    return sf ? (sf.anims[anim] ?? 0) : 0;
  }
}

/** The 64 master palette colors as 1×1 textures (index = master palette index). */
export class Swatches {
  readonly base: Texture;
  private readonly cells: Texture[] = [];

  constructor() {
    const data = new Uint8Array(MASTER_COUNT * 4);
    for (let i = 0; i < MASTER_COUNT; i++) {
      const c = MASTER_PALETTE[i];
      data[i * 4] = (c >> 16) & 255;
      data[i * 4 + 1] = (c >> 8) & 255;
      data[i * 4 + 2] = c & 255;
      data[i * 4 + 3] = 255;
    }
    const source = new BufferImageSource({ resource: data, width: MASTER_COUNT, height: 1, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' });
    this.base = new Texture({ source });
    for (let i = 0; i < MASTER_COUNT; i++) this.cells.push(new Texture({ source, frame: new Rectangle(i, 0, 1, 1) }));
  }

  /** 1×1 texture of master palette index `i`. */
  get(i: number): Texture {
    return this.cells[i] ?? this.cells[0];
  }

  destroy(): void {
    for (const t of this.cells) t.destroy(false);
    this.base.destroy(true);
    this.cells.length = 0;
  }
}

/** Copy of an indexed image keeping only pixels where the Bayer threshold is below `level` (0..16). */
export function ditherMask(img: IndexedImage, level: number): IndexedImage {
  const px = new Uint8Array(img.px.length);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const i = y * img.w + x;
      px[i] = BAYER4[(y & 3) * 4 + (x & 3)] < level ? img.px[i] : TRANSPARENT;
    }
  }
  return { w: img.w, h: img.h, px };
}

/**
 * Sheet frames with a Bayer mask baked in (renderer-owned textures, destroyed with the renderer). The mask is
 * applied in sprite-canvas space, so a mirrored frame mirrors its dither pattern too.
 */
export class DitherCache {
  /** Masked texture per stored frame (`key|anim|storedDir|frame|ramp|level`). */
  private readonly textures = new Map<string, Texture | null>();
  /** Frame refs per logical direction (mirrored directions share the stored texture). */
  private readonly refs = new Map<string, FrameRef | null>();

  constructor(private readonly lib: ArtLibrary) {}

  get size(): number {
    return this.textures.size;
  }

  frame(key: string, anim: string, dir: number, frame: number, ramp: RampDef | null, level: number): FrameRef | null {
    if (level >= 16) return this.lib.frame(key, anim, dir, frame, ramp);
    const base = this.lib.frame(key, anim, dir, frame, ramp);
    if (!base) return null;
    const sheet = base.sheet;
    const rampId = sheet.team && ramp ? ramp.id : -1;
    const rk = `${key}|${anim}|${dir}|${frame}|${rampId}|${level}`;
    const hit = this.refs.get(rk);
    if (hit !== undefined) return hit;
    const a = sheet.anims[anim] !== undefined ? anim : Object.keys(sheet.anims)[0];
    const n = sheet.anims[a] ?? 1;
    const fi = ((frame % n) + n) % n;
    const r = resolveDir(sheet.dirs, sheet.mirror, dir);
    const tk = `${key}|${a}|${r.dir}|${fi}|${rampId}|${level}`;
    let texture = this.textures.get(tk);
    if (texture === undefined) {
      const src = findFrame(sheet, a, r.dir, fi);
      texture = src ? indexedTexture(ditherMask(src.img, level), sheet.team ? ramp : null) : null;
      this.textures.set(tk, texture);
    }
    const ref: FrameRef | null = texture ? { texture, flip: base.flip, ax: base.ax, ay: base.ay, w: base.w, h: base.h, sheet } : null;
    this.refs.set(rk, ref);
    return ref;
  }

  destroy(): void {
    for (const t of this.textures.values()) t?.destroy(true);
    this.textures.clear();
    this.refs.clear();
  }
}
