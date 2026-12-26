// Battle-royale world markers (§6.2, §13.1, §13.2, §13.6, §13.7), drawn over the fog pass in native px: these are the
// markers everyone (or you alone) is meant to see through the fog.
//
//  - Locator pings, in the target's colours. Bright for 30 s: a solid outer ring over a dotted inner one (a 2-px
//    dithered band) and a dotted sonar echo running out to the edge every 2.4 s; then a faint dotted "last ping"
//    ring in the ramp's darkest shade until that player's next ping. The centre carries the player's pattern
//    marker on an ink chip (§18.9; it stands in for a faction emblem) and Deep Scan pips under it. Superweapon
//    launch detections are red with a "!" (D-CLIENT-27).
//  - Orbital Cache beacons (§13.2): while the pod is inbound, a flickering column of light over the exact spot and
//    corner brackets closing in on it; the pod falls the last 1.2 s (the mini drop) with a streak and a growing
//    shadow. Once down, a dimmer column rises from the pod's light. Vault beacons (§13.4) the same, in gold.
//    Claim progress (where you see it) as a green ring filling clockwise from the top.
//  - The Overcharge Surge (docs/IDEAS.md #1), in violet over its Derrick: a light like a cache's, brackets and a bolt. While
//    it is announced the light blinks, the brackets close in and a spark jumps now and then; under way, lightning
//    plays about the Derrick all the time.
//  - The zones of an Afterlife Vote (docs/IDEAS.md #2): brackets round each spot the next cache may land on and a sign over
//    them, its letter and its votes; amber, the one in the lead yellow.
//  - Battle Smoke (§13.7): dithered smoke puffs rising from the fuzzed spot, thinning over the marker's last 5 s.
//  - Revealed Cores: red corner brackets on enemy Cores under Exposure (§13.1); gold brackets and a "$" bounty tag
//    on the Most Wanted player's Core, or on its last-seen ghost once the 15 s reveal ends (§13.6).
//  - Yours alone (rules in game/status.ts): while you are an Exile (§13.5), aqua brackets on every Derelict Core you
//    can still reboot at, and a dotted box round the ground your commander has to be on; the reboot, your commander's
//    salvage of a derelict (§13.4) or a Smash & Grab (§15.1), as a green frame filling clockwise from the top. What Q
//    would take from where your ship is wears yellow brackets and the key.
// Big rings use cached textures up to RING_TEX_MAX_R and clipped runs / culled points beyond, so a 48-tile ring
// costs only what is on screen.
import { DERELICT, PX_PER_TILE, SUB_PER_PX } from '@fallpoint/shared';
import { measureLine, renderText } from '@fallpoint/shared/art/font';
import { createImage, type IndexedImage } from '@fallpoint/shared/art/index';
import { BAYER4, P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import type { ViewSnapshot, VoteView } from '@fallpoint/shared/net/index';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import {
  BOLT_GLYPH,
  BOUNTY_GLYPH,
  MARKER_GLYPHS,
  MINI_DROP_H,
  THREAT_GLYPH,
  ZONE_NAMES,
  armyPips,
  cacheDropHeight,
  cacheInbound,
  coreReveal,
  echoRadius,
  markerGlyph,
  pingAgeMs,
  pingBright,
  pingIsThreat,
  smokeStage,
  surgeStage,
  zoneColor,
  type CoreReveal,
} from '../game/br';
import { signatureMark } from '../game/aim';
import { commanderPos, exileSites, nearestSite, type ExileSite } from '../game/status';
import { RING_TEX_MAX_R, boxOf, type RenderCtx } from './context';
import { annulusRunsClipped, circleOutline, dottedFrameImage, framePerimeter, frameRuns } from './shapes';
import { SpriteLayer } from './sprites';

// ------------------------------------------------------------------------------------------ pure images
export const COLUMN_W = 5;
export const COLUMN_H = 56;
/** Rows over which a light column fades out at its top (ordered dither, §19.1 rule 8). */
export const COLUMN_FADE = 24;
/** Column shades [core, sides, edges]: 0 an inbound cache, 1 a landed one, 2 a Vault, 3 a surge. */
const COLUMN_COLORS: readonly (readonly [number, number, number])[] = [
  [P.white, P.paleYellow, P.yellow],
  [P.paleYellow, P.yellow, P.amber],
  [P.yellow, P.amber, P.orange],
  [P.white, P.lavender, P.violet],
];
const COLUMN_SURGE = 3;
/** How far above a pickup's anchor its light sits (the column starts there once the pod is down). */
const LIGHT_LIFT: Readonly<Record<string, number>> = { cache: 15, vault: 20 };

/** A light column (5×56): white core, bright sides, sparkling edges, dithered out over its top rows. */
export function beaconColumnImage(variant: number, frame: number): IndexedImage {
  const [core, side, edge] = COLUMN_COLORS[variant] ?? COLUMN_COLORS[0];
  const w = COLUMN_W;
  const h = COLUMN_H;
  const px = new Uint8Array(w * h).fill(TRANSPARENT);
  for (let y = 0; y < h; y++) {
    const level = y >= COLUMN_FADE ? 16 : Math.floor((y * 16) / COLUMN_FADE);
    for (let x = 0; x < w; x++) {
      if (BAYER4[(y & 3) * 4 + ((x + frame * 2) & 3)] >= level) continue;
      const d = Math.abs(x - 2);
      if (d === 2 && ((y + frame) & 1) === 1) continue;
      px[y * w + x] = d === 0 ? core : d === 1 ? side : edge;
    }
  }
  return { w, h, px };
}

/** Lightning about a Derrick (2×2 tiles with ARC_PAD px of room round it): where its bolts run in each frame, in px from
 *  the footprint's corner. Its tip stands 3 px above the footprint. */
export const ARC_PAD = 8;
const ARC_SIZE = 32;
const TIP: readonly [number, number] = [16, -3];
const ARCS: readonly (readonly (readonly [readonly [number, number], readonly [number, number]])[])[] = [
  [[TIP, [3, 29]], [[32, 28], [33, 6]]],
  [[TIP, [31, 14]]],
  [[TIP, [28, 29]], [[-1, 28], [-2, 6]]],
  [[TIP, [0, 14]]],
  [[TIP, [31, 20]], [TIP, [3, 29]]],
  [[TIP, [28, 29]], [[4, 33], [27, 33]]],
];
export const ARC_FRAMES = ARCS.length;

/** One frame of it: jagged white bolts with violet kinks. */
export function surgeArcsImage(frame: number): IndexedImage {
  const w = ARC_SIZE + 2 * ARC_PAD;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  const put = (x: number, y: number, c: number): void => {
    x += ARC_PAD;
    y += ARC_PAD;
    if (x >= 0 && y >= 0 && x < w && y < w && px[y * w + x] !== P.white) px[y * w + x] = c;
  };
  let seed = frame * 7919 + 17;
  const jag = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) % (2 * n + 1) - n;
  ARCS[frame % ARC_FRAMES].forEach(([a, b], k) => {
    const steps = 5;
    let [x0, y0] = a;
    for (let i = 1; i <= steps; i++) {
      const last = i === steps;
      const x1 = Math.round(a[0] + ((b[0] - a[0]) * i) / steps) + (last ? 0 : jag(3));
      const y1 = Math.round(a[1] + ((b[1] - a[1]) * i) / steps) + (last ? 0 : jag(2));
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      for (let j = 0; j <= n; j++) put(Math.round(x0 + ((x1 - x0) * j) / n), Math.round(y0 + ((y1 - y0) * j) / n), P.white);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1]]) put(x1 + dx, y1 + dy, k ? P.violet : P.lavender);
      x0 = x1;
      y0 = y1;
    }
  });
  return { w, h: w, px };
}

/** A smoke puff of radius r (canvas (2r+1)²): dark core, grey body, a lit top-left; `thin` keeps half (Bayer). */
export function smokePuffImage(r: number, thin: boolean): IndexedImage {
  const w = 2 * r + 1;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  const r2 = (r + 0.5) * (r + 0.5);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - r;
      const dy = y - r;
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      if (thin && BAYER4[(y & 3) * 4 + (x & 3)] >= 8) continue;
      px[y * w + x] = d2 < r2 * 0.3 ? P.night : dx + dy < -r ? P.plumGrey : P.slate;
    }
  }
  return { w, h: w, px };
}

/** A glyph ('#' cells) in `color` on a 1-px ink chip ((w+2)×(h+2)). */
export function chipImage(glyph: readonly string[], color: number): IndexedImage {
  const gh = glyph.length;
  const gw = glyph.reduce((m, r) => Math.max(m, r.length), 0);
  const w = gw + 2;
  const h = gh + 2;
  const px = new Uint8Array(w * h).fill(P.ink);
  for (let y = 0; y < gh; y++) for (let x = 0; x < glyph[y].length; x++) if (glyph[y][x] === '#') px[(y + 1) * w + x + 1] = color;
  return { w, h, px };
}

/** The sign of a zone in an Afterlife Vote, on ink: its letter and, once it has some, its votes under it. */
export function zoneSignImage(zone: number, votes: number, color: number): IndexedImage {
  const count = votes ? String(votes) : '';
  const w = 2 + Math.max(measureLine(ZONE_NAMES[zone]), measureLine(count));
  const img = createImage(w, votes ? 17 : 9, P.ink);
  renderText(img, ZONE_NAMES[zone], w >> 1, 1, color, { align: 'center' });
  renderText(img, count, w >> 1, 9, P.white, { align: 'center' });
  return img;
}

/** A key to press, on ink. */
export function keyImage(key: string, color: number): IndexedImage {
  const img = createImage(measureLine(key) + 2, 9, P.ink);
  renderText(img, key, 1, 1, color);
  return img;
}

/** These signs as textures (the world and the Tactical View have their own). */
export class ZoneSigns {
  private readonly map = new Map<string, { tex: Texture; w: number; h: number }>();

  get(vote: VoteView, zone: number): { tex: Texture; w: number; h: number } {
    const { votes } = vote.zones[zone];
    const color = zoneColor(vote, zone);
    const k = `${zone},${votes},${color}`;
    let s = this.map.get(k);
    if (!s) {
      const img = zoneSignImage(zone, votes, color);
      this.map.set(k, (s = { tex: indexedTexture(img), w: img.w, h: img.h }));
    }
    return s;
  }

  clear(): void {
    for (const s of this.map.values()) s.tex.destroy(true);
    this.map.clear();
  }
}
/** Half the brackets round a zone, px. */
const ZONE_R = 12;

const GLYPH_THREAT = MARKER_GLYPHS.length;
const GLYPH_BOUNTY = MARKER_GLYPHS.length + 1;
const GLYPH_BOLT = MARKER_GLYPHS.length + 2;

// ------------------------------------------------------------------------------------------ layer
export class BrMarks {
  readonly layer = new SpriteLayer();
  private ctx: RenderCtx | null = null;
  private runColor = 0;
  private readonly run = (x: number, y: number, len: number): void => {
    this.layer.tex(this.ctx!.swatch.get(this.runColor), x, y, len, 1);
  };
  private readonly box = (x: number, y: number, w: number, h: number): void => this.rect(x, y, w, h, this.runColor);
  private readonly columns: Texture[] = [];
  private readonly arcs: Texture[] = [];
  private readonly puffs = new Map<number, Texture>();
  private readonly chips = new Map<number, Texture>();
  private readonly signs = new ZoneSigns();
  /** Dotted reach boxes by size (w · 4096 + h). */
  private readonly boxes = new Map<number, Texture>();
  private readonly sites: ExileSite[] = [];
  private readonly at = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private keyQ: Texture | null = null;

  get count(): number {
    return this.layer.count;
  }

  draw(ctx: RenderCtx): void {
    this.ctx = ctx;
    const layer = this.layer;
    layer.begin();
    const v = ctx.client.view;
    if (v && ctx.client.info && v.phase !== 'drop' && v.phase !== 'landing') {
      const rt = ctx.client.renderTick(ctx.now);
      this.drawSmoke(ctx, v);
      this.drawCores(ctx, v);
      this.drawChannels(ctx, v);
      this.drawBeacons(ctx, v, rt);
      this.drawSurge(ctx, v, rt);
      this.drawVote(ctx, v);
      this.drawPings(ctx, v, rt);
    }
    layer.end();
  }

  /** Match change: nothing to forget (everything is drawn from the view). */
  reset(): void {}

  // ---------------------------------------------------------------------------------------- primitives
  private rect(x: number, y: number, w: number, h: number, color: number): void {
    if (w <= 0 || h <= 0) return;
    this.layer.tex(this.ctx!.swatch.get(color), Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  /** A 1-px circle (dotted = every other outline pixel), culled; huge solid rings as clipped runs. */
  private ring(cx: number, cy: number, r: number, color: number, dotted: boolean): void {
    const ctx = this.ctx!;
    const c = ctx.cull;
    r = Math.round(r);
    if (r <= 0 || cx + r < c.x0 || cx - r > c.x1 || cy + r < c.y0 || cy - r > c.y1) return;
    if (r <= RING_TEX_MAX_R) {
      this.layer.tex(ctx.rings.get(r, color, dotted), cx - r, cy - r);
      return;
    }
    if (!dotted) {
      this.runColor = color;
      annulusRunsClipped(cx, cy, r, 1, Math.floor(c.x0), Math.floor(c.y0), Math.ceil(c.x1), Math.ceil(c.y1), this.run);
      return;
    }
    const o = circleOutline(r);
    const t = ctx.swatch.get(color);
    for (let k = 0; k < o.length; k += 4) {
      const x = cx + o[k];
      const y = cy + o[k + 1];
      if (x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) continue;
      this.layer.tex(t, x, y);
    }
  }

  /** L-shaped corners (arm L) of the box x0..x1 × y0..y1 (inclusive). */
  private corners(x0: number, y0: number, x1: number, y1: number, L: number, color: number): void {
    this.rect(x0, y0, L, 1, color);
    this.rect(x0, y0, 1, L, color);
    this.rect(x1 - L + 1, y0, L, 1, color);
    this.rect(x1, y0, 1, L, color);
    this.rect(x0, y1, L, 1, color);
    this.rect(x0, y1 - L + 1, 1, L, color);
    this.rect(x1 - L + 1, y1, L, 1, color);
    this.rect(x1, y1 - L + 1, 1, L, color);
  }

  private chip(glyph: number, color: number): Texture {
    const k = glyph * 256 + color;
    let t = this.chips.get(k);
    if (!t) {
      const rows = glyph === GLYPH_THREAT ? THREAT_GLYPH : glyph === GLYPH_BOUNTY ? BOUNTY_GLYPH : glyph === GLYPH_BOLT ? BOLT_GLYPH : markerGlyph(glyph);
      t = indexedTexture(chipImage(rows, color));
      this.chips.set(k, t);
    }
    return t;
  }

  private column(variant: number, frame: number): Texture {
    if (!this.columns.length) for (let v = 0; v < COLUMN_COLORS.length; v++) for (let f = 0; f < 2; f++) this.columns.push(indexedTexture(beaconColumnImage(v, f)));
    return this.columns[variant * 2 + frame];
  }

  private puff(r: number, thin: boolean): Texture {
    const k = r * 2 + (thin ? 1 : 0);
    let t = this.puffs.get(k);
    if (!t) {
      t = indexedTexture(smokePuffImage(r, thin));
      this.puffs.set(k, t);
    }
    return t;
  }

  // ---------------------------------------------------------------------------------------- passes
  /** Locator pings (§6.2) and superweapon detections. */
  private drawPings(ctx: RenderCtx, v: ViewSnapshot, rt: number): void {
    const c = ctx.cull;
    for (const p of v.you.pings) {
      const cx = Math.round(p.x / SUB_PER_PX);
      const cy = Math.round(p.y / SUB_PER_PX);
      const r = Math.max(4, Math.round(p.r / SUB_PER_PX));
      const threat = pingIsThreat(p);
      const ramp = ctx.ramp(p.target);
      const dark = threat ? P.bloodDark : ramp.indices[0];
      const mid = threat ? P.red : ramp.indices[2];
      const light = threat ? P.brightRed : ramp.indices[3];
      const bright = pingBright(p, v.tick);
      if (bright) {
        this.ring(cx, cy, r, light, false);
        this.ring(cx, cy, r - 1, mid, true);
        const er = echoRadius(pingAgeMs(p, rt), r - 2);
        if (er > 0) this.ring(cx, cy, er, mid, true);
      } else this.ring(cx, cy, r, dark, true);
      // Centre: who (pattern marker chip), and how big their army is (Deep Scan).
      if (cx < c.x0 - 8 || cx > c.x1 + 8 || cy < c.y0 - 8 || cy > c.y1 + 12) continue;
      const g = threat ? GLYPH_THREAT : ((ramp.marker % MARKER_GLYPHS.length) + MARKER_GLYPHS.length) % MARKER_GLYPHS.length;
      this.layer.tex(this.chip(g, bright ? light : mid), cx - 3, cy - 3);
      const pips = armyPips(p.army);
      if (pips > 0) {
        const w = pips * 3 + 1;
        const x0 = cx - (w >> 1);
        this.rect(x0, cy + 5, w, 4, P.ink);
        for (let i = 0; i < pips; i++) this.rect(x0 + 1 + i * 3, cy + 6, 2, 2, bright ? P.white : mid);
      }
    }
  }

  /** Cache and Vault beacons, the mini drop, claim rings (§13.2, §13.4). */
  private drawBeacons(ctx: RenderCtx, v: ViewSnapshot, rt: number): void {
    const c = ctx.cull;
    const now = ctx.now;
    const fr = Math.floor(now / 140) & 1;
    for (const pk of v.pickups) {
      const x = Math.round(pk.x / SUB_PER_PX);
      const y = Math.round(pk.y / SUB_PER_PX);
      if (x < c.x0 - 16 || x > c.x1 + 16 || y < c.y0 - 16 || y - COLUMN_H - MINI_DROP_H > c.y1) continue;
      if (pk.claim > 0) this.claimRing(ctx, x, y - 6, pk.claim);
      if (!pk.beacon) continue;
      const inbound = cacheInbound(pk, rt);
      const bottom = inbound ? y : y - (LIGHT_LIFT[pk.kind] ?? 12);
      this.layer.tex(this.column(pk.kind === 'vault' ? 2 : inbound ? 0 : 1, fr), x - (COLUMN_W >> 1), bottom - COLUMN_H + 1);
      if (!inbound) continue;
      // The exact landing spot: corner brackets closing in, a blinking centre.
      const s = 9 - (Math.floor(now / 160) & 3);
      this.corners(x - s, y - s, x + s, y + s, 3, P.yellow);
      if ((Math.floor(now / 300) & 1) === 0) this.rect(x, y, 1, 1, P.white);
      const h = cacheDropHeight(pk.landTick, rt);
      if (h < 0) continue;
      // Mini drop: a shadow growing under the falling pod, the pod, a white streak above it.
      const sw = 4 + Math.round((1 - h / MINI_DROP_H) * 8);
      this.rect(x - (sw >> 1), y - 1, sw, 2, P.ink);
      const f = ctx.frames.get('pickup/cache_pod', 'idle', 0, 0, ctx.ramp(-1));
      if (f) this.layer.frame(f, x, y - h);
      const streak = Math.min(24, (h >> 1) + 4);
      this.rect(x, y - h - 17 - streak, 1, streak, P.white);
    }
  }

  /** The Overcharge Surge over its Derrick (docs/IDEAS.md #1). */
  private drawSurge(ctx: RenderCtx, v: ViewSnapshot, rt: number): void {
    const g = v.you.surge;
    const stage = surgeStage(g, rt);
    if (!g || !stage) return;
    const x = g.tx * PX_PER_TILE;
    const y = g.ty * PX_PER_TILE;
    const w = g.w * PX_PER_TILE;
    const h = g.h * PX_PER_TILE;
    if (!this.boxOnScreen(ctx, x - 16, y - COLUMN_H - 24, w + 32, h + COLUMN_H + 40)) return;
    const { now } = ctx;
    const calm = ctx.st.settings.reduceFlashing;
    const on = stage === 'on';
    const s = on || calm ? 4 : 3 + 2 * (3 - (Math.floor(now / 160) & 3));
    this.corners(x - s, y - s, x + w + s - 1, y + h + s - 1, 7, P.lavender);
    const cx = x + (w >> 1);
    const foot = y + TIP[1] - 1;
    if (on || calm || (now % 1000) < 500) this.layer.tex(this.column(COLUMN_SURGE, calm ? 0 : Math.floor(now / 140) & 1), cx - (COLUMN_W >> 1), foot - COLUMN_H + 1);
    this.layer.tex(this.chip(GLYPH_BOLT, P.white), cx - 3, foot - COLUMN_H - 9);
    if (!on && (calm || now % 1200 >= 200)) return;
    const f = Math.floor(now / (calm ? 500 : 90)) % ARC_FRAMES;
    this.layer.tex((this.arcs[f] ??= indexedTexture(surgeArcsImage(f))), x + ((w - ARC_SIZE) >> 1) - ARC_PAD, y + ((h - ARC_SIZE) >> 1) - ARC_PAD);
  }

  /** Where the next cache may land, while whoever is out votes on it (docs/IDEAS.md #2). */
  private drawVote(ctx: RenderCtx, v: ViewSnapshot): void {
    const { vote } = v.you;
    if (!vote) return;
    for (let i = 0; i < vote.zones.length; i++) {
      const x = Math.round(vote.zones[i].x / SUB_PER_PX);
      const y = Math.round(vote.zones[i].y / SUB_PER_PX);
      const sign = this.signs.get(vote, i);
      const top = y - ZONE_R - 2 - sign.h;
      if (!this.boxOnScreen(ctx, x - ZONE_R, top, 2 * ZONE_R, y + ZONE_R - top)) continue;
      this.corners(x - ZONE_R, y - ZONE_R, x + ZONE_R, y + ZONE_R, 5, zoneColor(vote, i));
      this.layer.tex(sign.tex, x - (sign.w >> 1), top);
    }
  }

  /** Claim progress 0..1000 as a green ring filling clockwise from the top over a dotted slate one. */
  private claimRing(ctx: RenderCtx, x: number, y: number, claim: number): void {
    const R = 11;
    this.layer.tex(ctx.rings.get(R, P.slate, true), x - R, y - R);
    const o = circleOutline(R);
    const n = o.length >> 1;
    const k = Math.min(n, Math.round((n * claim) / 1000));
    const t = ctx.swatch.get(P.brightGreen);
    const start = (3 * n) >> 2; // the outline runs clockwise from east: north is three quarters round
    for (let i = 0; i < k; i++) {
      const j = ((start + i) % n) * 2;
      this.layer.tex(t, x + o[j], y + o[j + 1]);
    }
  }

  /** Battle Smoke markers (§13.7): puffs rising and drifting with the wind, embers at the base. */
  private drawSmoke(ctx: RenderCtx, v: ViewSnapshot): void {
    const c = ctx.cull;
    const now = ctx.now;
    for (const sm of v.you.smoke) {
      const stage = smokeStage(sm.untilTick, v.tick);
      if (stage === 2) continue;
      const x = Math.round(sm.x / SUB_PER_PX);
      const y = Math.round(sm.y / SUB_PER_PX);
      if (x + 16 < c.x0 || x - 16 > c.x1 || y + 8 < c.y0 || y - 44 > c.y1) continue;
      for (let k = 0; k < 4; k++) {
        const t = (now / 1800 + k / 4) % 1;
        const r = 3 + Math.round(t * 4);
        const ox = Math.round(Math.sin((t + k) * 2.4) * 2 + t * 6);
        const oy = -Math.round(t * 32);
        this.layer.tex(this.puff(r, stage === 1 || t > 0.7), x + ox - r, y + oy - r);
      }
      const e = Math.floor(now / 200) & 1;
      this.rect(x - 1 + 2 * e, y - e, 1, 1, e ? P.amber : P.orange);
    }
  }

  /** Cores revealed by Exposure or a Most Wanted bounty (§13.1, §13.6). */
  private drawCores(ctx: RenderCtx, v: ViewSnapshot): void {
    const client = ctx.client;
    const b = Math.floor(ctx.now / 400) & 1;
    for (const s of v.structures) {
      if (s.def !== 'core' || s.state === 'packed') continue;
      const why = coreReveal(v, s.owner, client.relation(s.owner) === 'enemy');
      if (why) this.coreMark(ctx, s.tx, s.ty, s.w, s.h, why, b);
    }
    for (const g of v.ghosts) {
      if (g.def !== 'core' || client.structures.has(g.id)) continue;
      if (coreReveal(v, g.owner, false) === 'wanted') this.coreMark(ctx, g.tx, g.ty, g.w, g.h, 'wanted', b);
    }
  }

  private coreMark(ctx: RenderCtx, tx: number, ty: number, w: number, h: number, why: CoreReveal, b: number): void {
    const c = ctx.cull;
    const x0 = tx * PX_PER_TILE - 3 - b;
    const y0 = ty * PX_PER_TILE - 3 - b;
    const x1 = (tx + w) * PX_PER_TILE + 2 + b;
    const y1 = (ty + h) * PX_PER_TILE + 2 + b;
    if (x1 < c.x0 || x0 > c.x1 || y1 < c.y0 || y0 - 24 > c.y1) return;
    const color = why === 'wanted' ? P.yellow : P.brightRed;
    this.corners(x0, y0, x1, y1, 7, color);
    if (why === 'wanted') this.layer.tex(this.chip(GLYPH_BOUNTY, P.yellow), ((x0 + x1) >> 1) - 3, y0 - 8 - 9);
  }

  /** Your Exile's Derelict Core sites and reboot (§13.5), your commander's salvage (§13.4) and signature (§15.1). */
  private drawChannels(ctx: RenderCtx, v: ViewSnapshot): void {
    const you = v.you;
    if (you.exile && ctx.client.info) {
      const sites = exileSites(v, ctx.client.info, this.sites);
      const at = you.exile.channel >= 0 ? commanderPos(ctx.client) : null;
      const channeling = at ? nearestSite(sites, at.x, at.y) : null;
      const b = Math.floor(ctx.now / 400) & 1;
      for (const s of sites) {
        const x = s.tx * PX_PER_TILE;
        const y = s.ty * PX_PER_TILE;
        const w = s.w * PX_PER_TILE;
        const h = s.h * PX_PER_TILE;
        const reach = DERELICT.rangeTiles * PX_PER_TILE;
        if (!this.boxOnScreen(ctx, x - reach, y - reach, w + 2 * reach, h + 2 * reach)) continue;
        this.layer.tex(this.reachBox(w + 2 * reach, h + 2 * reach), x - reach, y - reach);
        if (s === channeling) this.progressFrame(x, y, w, h, you.exile.channel);
        else this.corners(x - 3 - b, y - 3 - b, x + w + 2 + b, y + h + 2 + b, 7, P.aquaLight);
      }
    }
    for (const c of [you.salvage, you.channel]) {
      const b = c && boxOf(ctx, c.id, this.at);
      if (b && this.boxOnScreen(ctx, b.x0 - 8, b.y0 - 8, b.x1 - b.x0 + 16, b.y1 - b.y0 + 16)) this.progressFrame(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, c.progress);
    }
    const q = signatureMark(ctx.client);
    const b = q ? boxOf(ctx, q, this.at) : null;
    if (b && this.boxOnScreen(ctx, b.x0 - 8, b.y0 - 24, b.x1 - b.x0 + 16, b.y1 - b.y0 + 32)) {
      const o = 3 + (Math.floor(ctx.now / 400) & 1);
      this.corners(b.x0 - o, b.y0 - o, b.x1 - 1 + o, b.y1 - 1 + o, Math.min(7, (b.x1 - b.x0) >> 1), P.yellow);
      this.layer.tex((this.keyQ ??= indexedTexture(keyImage('Q', P.yellow))), ((b.x0 + b.x1) >> 1) - 3, b.y0 - 17);
    }
  }

  private boxOnScreen(ctx: RenderCtx, x: number, y: number, w: number, h: number): boolean {
    const c = ctx.cull;
    return x + w >= c.x0 && x <= c.x1 && y + h >= c.y0 && y <= c.y1;
  }

  private reachBox(w: number, h: number): Texture {
    const k = w * 4096 + h;
    let t = this.boxes.get(k);
    if (!t) {
      t = indexedTexture(dottedFrameImage(w, h, P.aqua));
      this.boxes.set(k, t);
    }
    return t;
  }

  /** Progress 0..1000 as a 2-px green frame round a footprint, filling clockwise from the top over a slate one. */
  private progressFrame(x: number, y: number, w: number, h: number, progress: number): void {
    const share = Math.max(0, Math.min(1, progress / 1000));
    for (let out = 4; out >= 3; out--) {
      const W = w + 2 * out;
      const H = h + 2 * out;
      const n = framePerimeter(W, H);
      this.runColor = P.slate;
      frameRuns(x - out, y - out, W, H, n, this.box);
      this.runColor = P.brightGreen;
      frameRuns(x - out, y - out, W, H, n * share, this.box);
    }
  }

  destroy(): void {
    this.layer.destroy();
    for (const t of this.boxes.values()) t.destroy(true);
    this.boxes.clear();
    for (const t of this.columns) t.destroy(true);
    for (const t of this.arcs) t?.destroy(true);
    for (const t of this.puffs.values()) t.destroy(true);
    for (const t of this.chips.values()) t.destroy(true);
    this.columns.length = 0;
    this.arcs.length = 0;
    this.puffs.clear();
    this.chips.clear();
    this.signs.clear();
    this.keyQ?.destroy(true);
    this.keyQ = null;
    this.ctx = null;
  }
}
