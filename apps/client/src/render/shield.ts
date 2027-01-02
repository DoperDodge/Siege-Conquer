// Shield bubbles (§10.2 Shield Projector, §10.3 Aegis Drone; D-CLIENT-61): a dome of glass over everything the shield takes
// the enemy's fire for. Its edge glows inwards and light runs round it; the inside stays clear, so that what is under it is
// in plain view. Round it a line in its owner's colour. The more it has taken, the thinner it gets; under fire with its last
// quarter it flickers. A shot that ends at it lights it up there (what bursts or was fired inside makes a ripple), and when
// it breaks it flies apart in shards. It comes up from the middle and falls back into it when it goes off.
//
// Settings.reduceFlashing: no flicker, slow light, and shots light it up in its own colours.
//
// Which bubbles are up, and how strong: `you.shields` (D-NET-36). In the world, over the units and under the fog.
import { PX_PER_TILE, SUB_PER_PX } from '@fallpoint/shared';
import type { IndexedImage } from '@fallpoint/shared/art/index';
import { BAYER4, P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import type { ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { drawRing, type RenderCtx } from './context';
import { circleOutline } from './shapes';
import { SpriteLayer } from './sprites';
import { tileHash } from './tiles';
import { SHATTER_MS, shardAt, type Shard } from './veil';

/** Light runs round the edge in so many pictures, each shown this long. */
export const SHIELD_FRAMES = 8;
const FRAME_MS = 140;
/** How far in the edge glows (px, on a bubble of radius `GLOW_AT`), by strength. */
const GLOW = [4, 8, 12, 16];
const GLOW_AT = 112;
/** The light the glass catches: in the direction `a` ± `span` from the middle, `at` ± `thick` of the radius out; colour and coverage (of 16). */
const GLINTS = [
  { a: -2.3, span: 0.42, at: 0.865, thick: 0.03, color: P.white, level: 11 },
  { a: -1.62, span: 0.07, at: 0.875, thick: 0.022, color: P.white, level: 9 },
  { a: 0.84, span: 0.3, at: 0.9, thick: 0.016, color: P.skyLight, level: 8 },
];
/** It comes up and falls in over this long, in steps of so many px. */
const GROW_MS = 400;
const FALL_MS = 250;
const STEP = 8;
/** It flickers for so long after it last got weaker, off in 5 of 16 slots of this length. */
const HURT_MS = 2500;
const FLICKER_MS = 90;
/** Where it is struck it lights up this long, `HIT_DEEP` px deep; a point this near to its edge (px) counts as on it. */
const HIT_MS = 250;
const HIT_DEEP = 3;
const HIT_SLOP = 5;
/** Not drawn for so long (the Tactical View was open): what is up now is simply there. */
const STALE_MS = 400;
/** Colours of its shards; every eighth has its owner's. */
const SHARDS = { indices: [P.blue, P.sky, P.skyLight, P.white] as const };

/** 0 (its last quarter) to 3, from the percent that are left. */
export function shieldStrength(left: number): number {
  return Math.min(3, Math.ceil(left / 25) - 1);
}

/** Frame of the glass of a bubble of radius R px (canvas (2R+1)²), without its owner's line, which runs round it at R. */
export function glassImage(R: number, strength: number, frame: number): IndexedImage {
  const w = 2 * R + 1;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  const glow = GLOW[strength] * Math.sqrt(R / GLOW_AT);
  const inner = Math.min(0.8 * R, R - glow - 1); // nothing nearer to the middle
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      const d = Math.hypot(x, y);
      if (d < inner) {
        x = Math.max(x, -x - 1); // across to the other side
        continue;
      }
      if (d > R - 0.5) continue;
      const deep = R - 0.5 - d;
      const a = Math.atan2(y, x);
      const b = BAYER4[((y + R) & 3) * 4 + ((x + R) & 3)];
      // Three swells of light on their way round.
      const reach = glow * (0.78 + 0.22 * Math.sin(3 * a - (2 * Math.PI * frame) / SHIELD_FRAMES));
      let c = TRANSPARENT;
      if (deep < 1) c = P.skyLight;
      else if (deep < reach && b < 10 * (1 - deep / reach) ** 1.3) c = deep < 3 ? P.skyLight : P.sky;
      if (strength > 0) {
        for (const g of GLINTS) {
          const off = Math.abs(a - g.a) / g.span;
          if (off < 1 && Math.abs(d / R - g.at) < g.thick * Math.sqrt(1 - off * off) && b < g.level * (0.5 + strength / 6)) c = g.color;
        }
      }
      px[(y + R) * w + x + R] = c;
    }
  }
  return { w, h: w, px };
}

type FxEvent = Extract<ViewEvent, { t: 'fx' }>;

interface Dome {
  owner: number;
  /** Its middle and radius, world px. */
  x: number;
  y: number;
  R: number;
  left: number;
  /** When it came up (long ago: it was there before you looked), and when it went off (−1: it is up). */
  up: number;
  down: number;
  /** When it last got weaker. */
  hurt: number;
}

/** Where a dome is struck, from its middle: on its edge, or in it. */
interface Hit {
  id: number;
  dx: number;
  dy: number;
  edge: boolean;
  t0: number;
}

interface Break {
  owner: number;
  x: number;
  y: number;
  R: number;
  t0: number;
}

export class Shields {
  readonly layer = new SpriteLayer();
  /** The glass by radius, strength and frame. */
  private readonly images = new Map<number, Texture>();
  /** By the id of what makes it. */
  private readonly domes = new Map<number, Dome>();
  private hits: Hit[] = [];
  private breaks: Break[] = [];
  private last = -Infinity;
  private readonly pos = { x: 0, y: 0 };
  private readonly shard: Shard = { dx: 0, dy: 0, color: -1, size: 1 };

  get count(): number {
    return this.layer.count;
  }

  draw(ctx: RenderCtx): void {
    this.layer.begin();
    const v = ctx.client.view;
    if (v) {
      const now = ctx.fx.now;
      const fresh = ctx.now - this.last > STALE_MS;
      if (fresh) this.clear();
      this.last = ctx.now;
      for (const ev of ctx.client.frameEvents) if (ev.t === 'fx' && ev.id === 'shield_break') this.shatter(ev, now);
      this.track(ctx, v, now, fresh);
      for (const ev of ctx.client.frameEvents) if (ev.t === 'fx' && ev.id === 'shield_hit') this.struck(ev, now);
      for (const [id, d] of this.domes) this.drawDome(ctx, id, d, now);
      this.hits = this.hits.filter((h) => now - h.t0 < HIT_MS && this.domes.has(h.id));
      for (const h of this.hits) this.drawHit(ctx, h, this.domes.get(h.id)!, (now - h.t0) / HIT_MS);
      this.breaks = this.breaks.filter((b) => now - b.t0 < SHATTER_MS);
      for (const b of this.breaks) this.drawShards(ctx, b, now - b.t0);
    }
    this.layer.end();
  }

  /** What is up, what has just come up, and what has gone off. */
  private track(ctx: RenderCtx, v: ViewSnapshot, now: number, fresh: boolean): void {
    const { client } = ctx;
    const was = client.prevView;
    for (const s of v.you.shields) {
      let d = this.domes.get(s.id);
      if (!d || d.down >= 0) {
        // It comes up before your eyes if you saw what makes it without one.
        const seen = !fresh && !!was && (was.structures.some((x) => x.id === s.id) || was.units.some((x) => x.id === s.id));
        d = { owner: s.owner, x: 0, y: 0, R: s.r * PX_PER_TILE, left: s.left, up: seen ? now : -Infinity, down: -1, hurt: -Infinity };
        this.domes.set(s.id, d);
      }
      if (s.left < d.left) d.hurt = now;
      d.left = s.left;
      d.owner = s.owner;
      // A drone's goes with it.
      const p = client.units.has(s.id) ? client.interpolatedPos(s.id, ctx.now, this.pos) : null;
      d.x = Math.round(p ? p.x : s.x / SUB_PER_PX);
      d.y = Math.round(p ? p.y : s.y / SUB_PER_PX);
    }
    for (const [id, d] of this.domes) {
      if (v.you.shields.some((s) => s.id === id)) continue;
      if (d.down < 0) d.down = now;
      if (now - d.down >= FALL_MS || !(client.structures.has(id) || client.units.has(id))) this.domes.delete(id);
    }
  }

  private shatter(ev: FxEvent, now: number): void {
    const b = { owner: ev.owner ?? -1, x: Math.round(ev.x / SUB_PER_PX), y: Math.round(ev.y / SUB_PER_PX), R: Math.round((ev.r ?? 0) / SUB_PER_PX), t0: now };
    this.breaks.push(b);
    for (const [id, d] of this.domes) if (d.R === b.R && Math.hypot(d.x - b.x, d.y - b.y) <= 8) this.domes.delete(id);
  }

  private struck(ev: FxEvent, now: number): void {
    let best: Hit | null = null;
    for (const [id, d] of this.domes) {
      if (d.owner !== ev.owner) continue;
      const dx = Math.round(ev.x / SUB_PER_PX) - d.x;
      const dy = Math.round(ev.y / SUB_PER_PX) - d.y;
      const far = Math.hypot(dx, dy) - d.R;
      const edge = Math.abs(far) <= HIT_SLOP;
      if (edge || (far < 0 && !best)) best = { id, dx, dy, edge, t0: now };
      if (edge) break;
    }
    if (best) this.hits.push(best);
  }

  private drawDome(ctx: RenderCtx, id: number, d: Dome, now: number): void {
    const t = d.down < 0 ? 1 - Math.max(0, 1 - (now - d.up) / GROW_MS) ** 2 : 1 - ((now - d.down) / FALL_MS) ** 2;
    const R = t < 1 ? Math.max(STEP, Math.floor((d.R * t) / STEP) * STEP) : d.R;
    const { x, y } = d;
    const c = ctx.cull;
    if (x + R < c.x0 || x - R > c.x1 || y + R < c.y0 || y - R > c.y1) return;
    const calm = ctx.st.settings.reduceFlashing;
    const strength = shieldStrength(d.left);
    const flicker = !strength && !calm && now - d.hurt < HURT_MS && (tileHash(Math.floor(now / FLICKER_MS), id, 77) & 15) < 5;
    if (!flicker) this.layer.tex(this.glass(R, strength, t < 1 ? 0 : Math.floor(now / (calm ? 4 * FRAME_MS : FRAME_MS)) % SHIELD_FRAMES), x - R, y - R);
    drawRing(ctx, this.layer, x, y, R, ctx.ramp(d.owner).indices[2], !strength, c);
  }

  private glass(R: number, strength: number, frame: number): Texture {
    const k = (R * 4 + strength) * SHIELD_FRAMES + frame;
    let t = this.images.get(k);
    if (!t) this.images.set(k, (t = indexedTexture(glassImage(R, strength, frame))));
    return t;
  }

  /** `t`: 0 as it is struck to 1 when it has faded. */
  private drawHit(ctx: RenderCtx, h: Hit, d: Dome, t: number): void {
    const color = t > 0.6 || ctx.st.settings.reduceFlashing ? P.skyLight : P.white;
    if (!h.edge) {
      drawRing(ctx, this.layer, d.x + h.dx, d.y + h.dy, 3 + 6 * t, color, t > 0.5, ctx.cull);
      return;
    }
    const c = ctx.cull;
    const tex = ctx.swatch.get(color);
    const wide = 4 + 20 * Math.sqrt(t);
    const n = Math.hypot(h.dx, h.dy);
    for (let r = d.R; r > d.R - HIT_DEEP; r--) {
      const o = circleOutline(r);
      const cx = (h.dx * r) / n;
      const cy = (h.dy * r) / n;
      for (let i = 0; i < o.length; i += 2) {
        if ((o[i] - cx) ** 2 + (o[i + 1] - cy) ** 2 > wide * wide) continue;
        const x = d.x + o[i];
        const y = d.y + o[i + 1];
        if (BAYER4[(y & 3) * 4 + (x & 3)] < 16 * (1 - t) && x >= c.x0 && x < c.x1 && y >= c.y0 && y < c.y1) this.layer.tex(tex, x, y);
      }
    }
  }

  private drawShards(ctx: RenderCtx, b: Break, ms: number): void {
    const c = ctx.cull;
    const own = ctx.ramp(b.owner);
    const o = circleOutline(b.R);
    for (let i = 0; i < o.length >> 1; i += 2) {
      const s = shardAt(i, o[2 * i], o[2 * i + 1], ms, i % 16 ? SHARDS : own, this.shard);
      if (s.color < 0) continue;
      const x = Math.round(b.x + o[2 * i] + s.dx);
      const y = Math.round(b.y + o[2 * i + 1] + s.dy);
      if (x >= c.x0 && x < c.x1 && y >= c.y0 && y < c.y1) this.layer.tex(ctx.swatch.get(s.color), x, y, s.size, s.size);
    }
  }

  private clear(): void {
    this.domes.clear();
    this.hits = [];
    this.breaks = [];
  }

  /** New match: the next picture starts from nothing. */
  reset(): void {
    this.last = -Infinity;
  }

  destroy(): void {
    for (const t of this.images.values()) t.destroy(true);
    this.images.clear();
    this.layer.destroy();
  }
}
