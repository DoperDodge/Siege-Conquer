// Grace Veils (§5.1): "the veil edge is visible to everyone as shimmering pixel static". A 7-px band of noise in its
// owner's colours with white sparks, just inside the radius nobody else may cross, re-rolled eight times a second.
// Over the last 30 s of the grace period it cuts out more and more often; at weapons free it breaks into shards that
// fly outward and fall. Settings.reduceFlashing: a slow shimmer without cut-outs, thinner over the last 30 s.
//
// Drawn over the fog pass, since a veil hides what is inside it and not itself. Which ones: `you.veils`, your team's
// and those whose edge your side has seen.
//
// The ring is cut into 32-px cells, and only those on screen are drawn. All cells come from one texture (every veil on
// a map has the same radius) holding white masks, which are tinted with the owner's palette colours, so every pixel
// stays on the palette.
import { GRACE_WARN_BEFORE_SEC, PX_PER_TILE, SUB_PER_PX, TICK_MS, TICK_RATE } from '@fallpoint/shared';
import type { IndexedImage } from '@fallpoint/shared/art/index';
import { MASTER_PALETTE, P, TRANSPARENT, type RampDef } from '@fallpoint/shared/data/palette';
import type { ViewSnapshot } from '@fallpoint/shared/net/index';
import { Rectangle, Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import type { RenderCtx } from './context';
import { circleOutline } from './shapes';
import { SpriteLayer } from './sprites';
import { tileHash } from './tiles';

export const VEIL_CELL = 32;
/** The band's thickness (px). */
export const VEIL_BAND = 7;
/** Noise frames per cell, and how long each shows (ms). */
export const VEIL_FRAMES = 4;
export const VEIL_FRAME_MS = 125;
/** Three masks per frame: the band's dim inner half, its bright outer half, and sparks. */
export const VEIL_MASKS = 3;
/** Share of pixels lit (of 16) by depth into the band, from the outside in. */
const DIM = [2, 4, 5, 6, 5, 3, 2];
const BRIGHT = [13, 7, 6, 3, 1, 0, 0];
const SPARK = [2, 1, 1, 1, 0, 0, 0];
const ATLAS_COLS = 16;

/** The shards of a veil that has just gone, `SHARDS` for each second pixel of its outline; none is left after `SHATTER_MS`. */
export const SHATTER_MS = 1100;
const SHARDS = 2;

/** Cells (in cell units from the centre, x then y) that a ring of radius `r` px has pixels in. */
export function veilCells(r: number): Int16Array {
  const out: number[] = [];
  const n = Math.ceil((r + 1) / VEIL_CELL);
  const inner = r - VEIL_BAND;
  for (let cy = -n; cy < n; cy++) {
    for (let cx = -n; cx < n; cx++) {
      const x0 = cx * VEIL_CELL;
      const y0 = cy * VEIL_CELL;
      // Nearest and farthest pixel of the cell (cells never straddle an axis).
      const nx = cx < 0 ? -(x0 + VEIL_CELL - 1) : x0;
      const ny = cy < 0 ? -(y0 + VEIL_CELL - 1) : y0;
      const fx = nx + VEIL_CELL - 1;
      const fy = ny + VEIL_CELL - 1;
      if (Math.hypot(nx, ny) <= r + 0.5 && Math.hypot(fx, fy) > inner + 0.5) out.push(cx, cy);
    }
  }
  return Int16Array.from(out);
}

/** Is pixel (x, y) from the centre lit in noise frame `frame` of mask `mask`? */
export function veilPixel(x: number, y: number, r: number, mask: number, frame: number): boolean {
  const depth = Math.floor(r + 0.5 - Math.hypot(x, y));
  if (depth < 0 || depth >= VEIL_BAND) return false;
  const level = (mask === 0 ? DIM : mask === 1 ? BRIGHT : SPARK)[depth];
  return (tileHash(x, y, 31 * frame + mask) & 15) < level;
}

/** Every cell's masks side by side, white on nothing: cell · frames · masks, `ATLAS_COLS` to a row. */
export function veilAtlas(r: number, cells: Int16Array): IndexedImage {
  const n = (cells.length >> 1) * VEIL_FRAMES * VEIL_MASKS;
  const w = ATLAS_COLS * VEIL_CELL;
  const h = Math.ceil(n / ATLAS_COLS) * VEIL_CELL;
  const px = new Uint8Array(w * h).fill(TRANSPARENT);
  for (let i = 0; i < n; i++) {
    const c = Math.floor(i / (VEIL_FRAMES * VEIL_MASKS)) * 2;
    const frame = Math.floor(i / VEIL_MASKS) % VEIL_FRAMES;
    const mask = i % VEIL_MASKS;
    const ox = (i % ATLAS_COLS) * VEIL_CELL;
    const oy = Math.floor(i / ATLAS_COLS) * VEIL_CELL;
    for (let y = 0; y < VEIL_CELL; y++) {
      for (let x = 0; x < VEIL_CELL; x++) {
        if (veilPixel(cells[c] * VEIL_CELL + x, cells[c + 1] * VEIL_CELL + y, r, mask, frame)) px[(oy + y) * w + ox + x] = P.white;
      }
    }
  }
  return { w, h, px };
}

export type VeilLook = 'full' | 'thin' | 'off';

/** How a veil looks now: over the grace period's last 30 s (§3.1) it cuts out, from 1 slot in 8 to 1 in 2. */
export function veilLook(ticksLeft: number, now: number, seed: number, calm: boolean): VeilLook {
  const warn = GRACE_WARN_BEFORE_SEC * TICK_RATE;
  if (ticksLeft > warn) return 'full';
  if (calm) return 'thin';
  const off = 2 + Math.round((6 * (warn - Math.max(0, ticksLeft))) / warn);
  return (tileHash(Math.floor(now / 90), seed, 77) & 15) < off ? 'off' : 'full';
}

/** The same static for a ring on a map (Tactical View, radar): the shade of its dot `i`, 0..3 on the owner's ramp, 4 for white, −1 for a gap. */
export function veilDot(i: number, now: number, seed: number, calm: boolean): number {
  const h = tileHash(i, Math.floor(now / (calm ? 6 * VEIL_FRAME_MS : 2 * VEIL_FRAME_MS)), 41 + seed) & 15;
  return h < 5 ? -1 : h < 9 ? 1 : h < 13 ? 2 : h < 15 ? 3 : 4;
}

/** Calls `dot` with every lit dot of a veil's ring of radius `r` on a map, as offsets from its centre. */
export function veilRing(r: number, owner: number, ticksLeft: number, now: number, calm: boolean, ramp: RampDef, dot: (dx: number, dy: number, color: number) => void): void {
  if (veilLook(ticksLeft, now, owner, calm) === 'off') return;
  const o = circleOutline(r);
  for (let i = 0; i < o.length; i += 2) {
    const s = veilDot(i, now, owner, calm);
    if (s >= 0) dot(o[i], o[i + 1], s === 4 ? P.white : ramp.indices[s]);
  }
}

export interface Shard {
  dx: number;
  dy: number;
  /** Master palette index; −1 once it is gone. */
  color: number;
  size: number;
}

/** Shard `i` of a veil (or a shield, shield.ts) `ms` after it broke: its offset from the outline point (ox, oy) it broke off. */
export function shardAt(i: number, ox: number, oy: number, ms: number, ramp: Pick<RampDef, 'indices'>, out: Shard): Shard {
  const h = tileHash(i, 9, 5);
  const life = 350 + (h & 511) + ((h >>> 9) & 127);
  if (ms < 0 || ms >= Math.min(life, SHATTER_MS)) {
    out.color = -1;
    return out;
  }
  const t = ms / 1000;
  const d = Math.max(1, Math.hypot(ox, oy));
  const v = 10 + ((h >>> 14) & 63);
  const side = (((h >>> 20) & 31) - 16) * 1.5;
  // They start anywhere in the band and slow down as they go.
  const out0 = v * t * (1 - 0.35 * t) - ((h >>> 5) % VEIL_BAND);
  out.dx = (ox * out0 - oy * side * t) / d;
  out.dy = (oy * out0 + ox * side * t) / d - 14 * t + 80 * t * t;
  const age = ms / life;
  out.color = age < 0.15 ? P.white : ramp.indices[age < 0.45 ? 3 : age < 0.75 ? 2 : 1];
  out.size = age < 0.6 && (h >>> 26) % 3 === 0 ? 2 : 1;
  return out;
}

interface Shown {
  x: number;
  y: number;
  owner: number;
}

export class VeilLayer {
  readonly layer = new SpriteLayer();
  private r = 0;
  private cells: Int16Array = new Int16Array(0);
  private atlas: Texture | null = null;
  private frames: Texture[] = [];
  /** The veils on show in the last grace frame: they shatter when the match clock on screen reaches weapons free. */
  private shown: Shown[] = [];
  private readonly shard: Shard = { dx: 0, dy: 0, color: -1, size: 1 };

  get count(): number {
    return this.layer.count;
  }

  draw(ctx: RenderCtx): void {
    this.layer.begin();
    const v = ctx.client.view;
    const info = ctx.client.info;
    if (v && info) {
      const r = info.coreRadius * PX_PER_TILE;
      if (v.phase === 'grace') this.remember(v);
      // What is on screen is a little behind the newest view (interpolation).
      const left = v.graceEndTick - ctx.client.renderTick(ctx.now);
      if (v.phase === 'grace' || (v.phase === 'live' && left > 0)) this.drawRings(ctx, left, r);
      else if (v.phase === 'live' && this.shown.length) this.drawShards(ctx, -left * TICK_MS, r);
    }
    this.layer.end();
  }

  private remember(v: ViewSnapshot): void {
    this.shown.length = 0;
    for (const g of v.you.veils) this.shown.push({ x: Math.round(g.x / SUB_PER_PX), y: Math.round(g.y / SUB_PER_PX), owner: g.owner });
  }

  private drawRings(ctx: RenderCtx, left: number, r: number): void {
    const calm = ctx.st.settings.reduceFlashing;
    const slot = Math.floor(ctx.now / (calm ? 6 * VEIL_FRAME_MS : VEIL_FRAME_MS));
    const c = ctx.cull;
    for (const g of this.shown) {
      const { x, y } = g;
      if (x + r < c.x0 || x - r > c.x1 || y + r < c.y0 || y - r > c.y1) continue;
      const look = veilLook(left, ctx.now, g.owner, calm);
      if (look === 'off') continue;
      this.bake(r);
      const ramp = ctx.ramp(g.owner);
      const dim = MASTER_PALETTE[ramp.indices[1]];
      const bright = MASTER_PALETTE[ramp.indices[look === 'thin' ? 2 : 3]];
      for (let i = 0; i < this.cells.length; i += 2) {
        const sx = x + this.cells[i] * VEIL_CELL;
        const sy = y + this.cells[i + 1] * VEIL_CELL;
        if (sx + VEIL_CELL < c.x0 || sx > c.x1 || sy + VEIL_CELL < c.y0 || sy > c.y1) continue;
        const k = ((i >> 1) * VEIL_FRAMES + ((slot + tileHash(i, g.owner, 3)) % VEIL_FRAMES)) * VEIL_MASKS;
        this.layer.tex(this.frames[k], sx, sy).tint = dim;
        this.layer.tex(this.frames[k + 1], sx, sy).tint = bright;
        if (look === 'full') this.layer.tex(this.frames[k + 2], sx, sy).tint = MASTER_PALETTE[P.white];
      }
    }
  }

  private drawShards(ctx: RenderCtx, ms: number, r: number): void {
    if (ms >= SHATTER_MS) {
      this.shown.length = 0;
      return;
    }
    const c = ctx.cull;
    const o = circleOutline(r);
    for (const g of this.shown) {
      const ramp = ctx.ramp(g.owner);
      for (let i = 0; i < o.length; i += 4) {
        const x = g.x + o[i];
        const y = g.y + o[i + 1];
        if (x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) continue;
        for (let k = 0; k < SHARDS; k++) {
          const s = shardAt(i + k, o[i], o[i + 1], ms, ramp, this.shard);
          if (s.color >= 0) this.layer.tex(ctx.swatch.get(s.color), Math.round(x + s.dx), Math.round(y + s.dy), s.size, s.size).tint = 0xffffff;
        }
      }
    }
  }

  private bake(r: number): void {
    if (this.r === r) return;
    this.free();
    this.r = r;
    this.cells = veilCells(r);
    this.atlas = indexedTexture(veilAtlas(r, this.cells));
    const n = (this.cells.length >> 1) * VEIL_FRAMES * VEIL_MASKS;
    for (let i = 0; i < n; i++) {
      this.frames.push(new Texture({ source: this.atlas.source, frame: new Rectangle((i % ATLAS_COLS) * VEIL_CELL, Math.floor(i / ATLAS_COLS) * VEIL_CELL, VEIL_CELL, VEIL_CELL) }));
    }
  }

  private free(): void {
    for (const t of this.frames) t.destroy(false);
    this.frames.length = 0;
    this.atlas?.destroy(true);
    this.atlas = null;
    this.r = 0;
  }

  /** New match: a veil of the last one doesn't shatter in this one. */
  reset(): void {
    this.shown.length = 0;
  }

  destroy(): void {
    this.layer.destroy();
    this.free();
  }
}
