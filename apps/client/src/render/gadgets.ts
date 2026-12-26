// What abilities and contraband leave in the world for a while (§15.1, D-CLIENT-54). The moment they go off belongs to
// effects.ts; this pass draws what lasts:
//  - Smoke clouds (you.clouds), over the fog, so that one looks the same whether you see into it or not: boiling white
//    puffs over the tiles that block sight, dense at the rim and dithered thinner inside, where your own units have to
//    be found. A cloud billows out from where the bomb went off and thins out over its last two seconds.
//  - Ropes (the `hook` event of a Harpoon or a Grapple): a chain from who pulls to whom they pull, for as long as that
//    one comes closer. An end out in the fog stays where your sight ends.
//  - Sticky Mines (UF.MINED) on the vehicle they stick to, blinking faster and faster until they go off.
import { PX_PER_TILE, SUB_PER_PX, SUB_PER_TILE, TICK_MS, contrabandDef } from '@fallpoint/shared';
import type { IndexedImage } from '@fallpoint/shared/art/index';
import { BAYER4, P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { UF, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import type { RenderCtx } from './context';
import { lineRuns, stringImage } from './shapes';
import { SpriteLayer } from './sprites';
import { tileHash } from './tiles';

// ------------------------------------------------------------------------------------------ smoke clouds
/** A cloud boils in so many frames, each shown this long. */
export const CLOUD_FRAMES = 6;
const BOIL_MS = 190;
/** It billows out over this long, from this part of its radius, in steps of so many px. */
const GROW_MS = 400;
const GROW_FROM = 0.4;
const GROW_STEP = 8;
/** How dense it is (0..16, at its rim) while at least so many ms are left. */
const THINNING: readonly (readonly [number, number])[] = [
  [2000, 13],
  [1500, 10],
  [1000, 7],
  [500, 4],
  [0, 2],
];
/** Lit side to shaded side. Lighter than Battle Smoke, which only says that there is a fight. */
const SMOKE: readonly number[] = [P.white, P.mist, P.steel, P.lavGrey];
/** Px between two puffs, how small and by how much bigger they are, and how far they drift. */
const PITCH = 15;
const PUFF_MIN = 10;
const PUFF_MORE = 8;
const DRIFT = 2.5;

/** Where a cloud blocks sight, world px: the tiles round the one it went off on. */
export function cloudDisc(c: { x: number; y: number; r: number }): { x: number; y: number; r: number } {
  const mid = (v: number) => Math.floor(v / SUB_PER_TILE) * PX_PER_TILE + PX_PER_TILE / 2;
  return { x: mid(c.x), y: mid(c.y), r: (c.r + 0.5) * PX_PER_TILE };
}

/** The puffs of a cloud of radius R px in one of its frames, back to front. */
function puffs(R: number, frame: number): { x: number; y: number; r: number; z: number }[] {
  const out: { x: number; y: number; r: number; z: number }[] = [];
  const n = Math.ceil(R / PITCH) + 1;
  for (let j = -n; j <= n; j++) {
    for (let i = -n; i <= n; i++) {
      const h = tileHash(i, j, 15);
      const r = PUFF_MIN + (h % PUFF_MORE);
      const x = (i + (j & 1) / 2) * PITCH + ((h >>> 8) % 9) - 4;
      const y = j * PITCH * 0.87 + ((h >>> 12) % 9) - 4;
      const d = Math.hypot(x, y);
      if (d > R) continue;
      // One that would stick out sits at the rim, which is a little ragged.
      const k = Math.min(1, Math.max(0, R - r - ((h >>> 20) % 5)) / (d || 1));
      const turn = (frame / CLOUD_FRAMES + ((h >>> 4) & 15) / 16) * 2 * Math.PI;
      out.push({ x: Math.round(x * k + Math.cos(turn) * DRIFT), y: Math.round(y * k + Math.sin(turn) * DRIFT), r, z: h >>> 3 });
    }
  }
  return out.sort((a, b) => a.z - b.z);
}

/** Frame of a cloud of radius R px (canvas (2R+1)²), `level` of 16 dense at its rim. */
export function cloudImage(R: number, frame: number, level: number): IndexedImage {
  const w = 2 * R + 1;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  for (const b of puffs(R, frame)) {
    for (let y = -b.r; y <= b.r; y++) {
      for (let x = -b.r; x <= b.r; x++) {
        const cx = b.x + x;
        const cy = b.y + y;
        if (x * x + y * y > b.r * b.r + b.r || cx * cx + cy * cy > R * R + R) continue;
        const X = cx + R;
        const Y = cy + R;
        const d = Math.hypot(cx, cy) / R;
        if (BAYER4[(Y & 3) * 4 + (X & 3)] >= level * (d > 0.8 ? 1 : d > 0.6 ? 0.85 : 0.7)) continue;
        // Light from the top left; the steps between the greys are dithered by another part of the pattern.
        const l = (-0.5 * x - 0.85 * y) / b.r + (BAYER4[((Y + 2) & 3) * 4 + ((X + 1) & 3)] / 16 - 0.5) * 0.3;
        px[Y * w + X] = SMOKE[l > 0.62 ? 0 : l > 0.05 ? 1 : l > -0.5 ? 2 : 3];
      }
    }
  }
  return { w, h: w, px };
}

// ------------------------------------------------------------------------------------------ ropes
/** A rope shoots out in about this long, stays at least so long, and goes slack when nobody has come closer for a while. */
const SHOOT_MS = 90;
const ROPE_MIN_MS = 250;
const ROPE_SLACK_MS = 150;
const ROPE_MAX_MS = 1200;
const HOOK: readonly string[] = ['.kkk.', 'kwkwk', 'kwwwk', 'kkwkk', '.kkk.'];

interface Rope {
  /** Unit ids of who pulls and who is pulled; 0 = not seen, that end stays where it is. */
  by: number;
  to: number;
  /** Its ends, world px. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  t0: number;
  /** The shortest it has been (px), and when it became that short. */
  short: number;
  since: number;
}

type FxEvent = Extract<ViewEvent, { t: 'fx' }>;

// ------------------------------------------------------------------------------------------ mines
const MINE: readonly string[] = ['.kkk.', 'ksLsk', 'kLLLk', 'ksLsk', '.kkk.'];
/** Until so many ms after it was stuck on, the light goes on and off in this time. */
const BLINKS: readonly (readonly [number, number])[] = [
  [2500, 500],
  [3800, 250],
  [Infinity, 125],
];

/** Is a mine's light on, so long after it was stuck on? */
function lit(age: number): boolean {
  let from = 0;
  for (const [until, period] of BLINKS) {
    if (age < until) return (age - from) % period < period / 2;
    from = until;
  }
  return false;
}

export class Gadgets {
  /** The clouds: drawn over the fog. */
  readonly clouds = new SpriteLayer();
  /** Ropes and mines: in the world, over the units. */
  readonly layer = new SpriteLayer();
  /** Cloud frames by radius, frame and coverage. */
  private readonly images = new Map<number, Texture>();
  /** When the bomb of a cloud went off, by its place, if you were there. */
  private readonly born = new Map<string, number>();
  private readonly ropes: Rope[] = [];
  /** When a mine was first seen on a unit. */
  private readonly mines = new Map<number, number>();
  private hookTex: Texture | null = null;
  private readonly mineTex: (Texture | null)[] = [null, null];
  private readonly pos = { x: 0, y: 0 };
  private ctx: RenderCtx | null = null;
  private color = 0;
  private readonly run = (x: number, y: number, len: number): void => {
    this.layer.tex(this.ctx!.swatch.get(this.color), x, y, len, 1);
  };

  get count(): number {
    return this.clouds.count + this.layer.count;
  }

  draw(ctx: RenderCtx): void {
    this.ctx = ctx;
    this.clouds.begin();
    this.layer.begin();
    const v = ctx.client.view;
    if (v) {
      for (const ev of ctx.client.frameEvents) {
        if (ev.t !== 'fx') continue;
        if (ev.id === 'hook') this.hook(ctx, v, ev);
        else if (ev.id === 'smoke_bomb') this.born.set(`${ev.x},${ev.y}`, ctx.fx.now);
      }
      this.drawClouds(ctx, v);
      this.drawRopes(ctx);
      this.drawMines(ctx, v);
    }
    this.clouds.end();
    this.layer.end();
  }

  // ---------------------------------------------------------------------------------------- clouds
  private drawClouds(ctx: RenderCtx, v: ViewSnapshot): void {
    const { cull: c, fx } = ctx;
    for (const [k, t] of this.born) if (fx.now - t >= GROW_MS) this.born.delete(k);
    for (const cl of v.you.clouds) {
      const { x, y, r: full } = cloudDisc(cl);
      const born = this.born.get(`${cl.x},${cl.y}`);
      const t = born === undefined ? 1 : (fx.now - born) / GROW_MS;
      const R = Math.min(full, Math.ceil((full * (1 - (1 - GROW_FROM) * (1 - t) ** 2)) / GROW_STEP) * GROW_STEP);
      if (x + R < c.x0 || x - R > c.x1 || y + R < c.y0 || y - R > c.y1) continue;
      const left = (cl.until - ctx.client.renderTick(ctx.now)) * TICK_MS;
      const level = THINNING.find(([ms]) => left >= ms)?.[1] ?? 0;
      if (level) this.clouds.tex(this.image(R, Math.floor(fx.now / BOIL_MS) % CLOUD_FRAMES, level), x - R, y - R);
    }
  }

  private image(R: number, frame: number, level: number): Texture {
    const k = (R * CLOUD_FRAMES + frame) * 17 + level;
    let t = this.images.get(k);
    if (!t) this.images.set(k, (t = indexedTexture(cloudImage(R, frame, level))));
    return t;
  }

  // ---------------------------------------------------------------------------------------- ropes
  private hook(ctx: RenderCtx, v: ViewSnapshot, ev: FxEvent): void {
    /** The unit within a tile of this spot: one of the puller's owner, or of somebody else. */
    const at = (x: number, y: number, own: boolean): number => {
      let id = 0;
      let best = SUB_PER_TILE * SUB_PER_TILE;
      for (const u of v.units) {
        const d = (u.x - x) ** 2 + (u.y - y) ** 2;
        if (d >= best || (u.owner === ev.owner) !== own || u.flags & UF.INSIDE) continue;
        best = d;
        id = u.id;
      }
      return id;
    };
    const x2 = ev.x2 ?? ev.x;
    const y2 = ev.y2 ?? ev.y;
    this.ropes.push({
      by: ev.cut === 'from' ? 0 : at(ev.x, ev.y, true),
      to: ev.cut === 'to' ? 0 : at(x2, y2, false),
      x0: ev.x / SUB_PER_PX,
      y0: ev.y / SUB_PER_PX,
      x1: x2 / SUB_PER_PX,
      y1: y2 / SUB_PER_PX,
      t0: ctx.fx.now,
      short: Infinity,
      since: ctx.fx.now,
    });
  }

  private drawRopes(ctx: RenderCtx): void {
    const { cull: c, fx } = ctx;
    const p = this.pos;
    let n = 0;
    for (const r of this.ropes) {
      if (r.by) {
        if (!this.middle(ctx, r.by, p)) continue;
        r.x0 = p.x;
        r.y0 = p.y;
      }
      if (r.to) {
        if (!this.middle(ctx, r.to, p)) continue;
        r.x1 = p.x;
        r.y1 = p.y;
      }
      const dx = r.x1 - r.x0;
      const dy = r.y1 - r.y0;
      const len = Math.hypot(dx, dy);
      if (len <= r.short - 1) {
        r.short = len;
        r.since = fx.now;
      }
      const age = fx.now - r.t0;
      if (age >= ROPE_MAX_MS || (age >= ROPE_MIN_MS && fx.now - r.since >= ROPE_SLACK_MS)) continue;
      this.ropes[n++] = r;
      if (len < 12 || Math.max(r.x0, r.x1) < c.x0 || Math.min(r.x0, r.x1) > c.x1 || Math.max(r.y0, r.y1) < c.y0 || Math.min(r.y0, r.y1) > c.y1) continue;
      const out = 6 + (len - 9) * Math.min(1, 0.25 + age / SHOOT_MS);
      const [ax, ay, bx, by] = [r.x0 + (dx * 6) / len, r.y0 + (dy * 6) / len, r.x0 + (dx * out) / len, r.y0 + (dy * out) / len];
      this.line(ax, ay + 1, bx, by + 1, P.ink);
      this.line(ax, ay, bx, by, P.steel);
      this.line(ax, ay, bx, by, P.mist, 1, Math.floor(fx.now / 50)); // its links, running in
      this.layer.tex((this.hookTex ??= indexedTexture(stringImage(HOOK, { k: P.ink, w: P.mist }))), Math.round(bx) - 2, Math.round(by) - 2);
    }
    this.ropes.length = n;
  }

  private line(x0: number, y0: number, x1: number, y1: number, color: number, dash = 0, phase = 0): void {
    this.color = color;
    lineRuns(x0, y0, x1, y1, this.run, dash, phase);
  }

  // ---------------------------------------------------------------------------------------- mines
  private drawMines(ctx: RenderCtx, v: ViewSnapshot): void {
    const { cull: c, fx } = ctx;
    const p = this.pos;
    // One that is out of sight ticks on.
    const fuse = (contrabandDef('sticky_mine')!.params.fuseSec as number) * 1000;
    for (const [id, t] of this.mines) if (fx.now - t > fuse + 1000) this.mines.delete(id);
    for (const u of v.units) {
      if ((u.flags & UF.MINED) === 0) {
        this.mines.delete(u.id);
        continue;
      }
      let t = this.mines.get(u.id);
      if (t === undefined) this.mines.set(u.id, (t = fx.now));
      if (u.flags & UF.INSIDE || !this.middle(ctx, u.id, p)) continue;
      if (p.x < c.x0 || p.x > c.x1 || p.y < c.y0 || p.y > c.y1) continue;
      const on = lit(fx.now - t) ? 1 : 0;
      const tex = (this.mineTex[on] ??= indexedTexture(stringImage(MINE, { k: P.ink, s: P.slate, L: on ? P.brightRed : P.bloodDark })));
      this.layer.tex(tex, p.x - 2, p.y - 2);
    }
  }

  /** The middle of a unit as it is drawn, or false if nobody knows where it is. */
  private middle(ctx: RenderCtx, id: number, out: { x: number; y: number }): boolean {
    const u = ctx.client.units.get(id);
    if (!u || !ctx.client.interpolatedPos(id, ctx.now, out)) return false;
    const a = ctx.art.unit(u.def);
    if (a) out.y += ((a.box.y0 + a.box.y1) >> 1) - (a.air ? a.altitude : 0);
    return true;
  }

  /** New match: whatever was going on is over. */
  reset(): void {
    this.born.clear();
    this.ropes.length = 0;
    this.mines.clear();
  }

  destroy(): void {
    this.reset();
    this.clouds.destroy();
    this.layer.destroy();
    for (const t of this.images.values()) t.destroy(true);
    this.images.clear();
    this.hookTex?.destroy(true);
    this.hookTex = null;
    for (const t of this.mineTex) t?.destroy(true);
    this.mineTex.fill(null);
    this.ctx = null;
  }
}
