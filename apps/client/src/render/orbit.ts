// Orbital View (§4.1): the drop phase's whole-map picker, a Tactical View (§18.6) variant drawn straight on screen.
//
//  - The map is baked into one texture at k screen px per tile (k = camera.tacticalPx: the largest integer that fits
//    the map between the HUD panels, hud/layout.ts orbitFit), so every pattern sits on whole screen px:
//      · flat terrain colors (TERRAIN[t].color) with a shadow under tiles that drop to the south (cliff edges);
//      · ore fields shown approximately (§4.1: ore is randomized per match within its zones): each tile's share of
//        ore in the 5×5 tiles around it, interpolated between tile centres and dithered against the 4×4 Bayer matrix,
//        in the main ore's color, so fields read as fuzzy blobs, not exact tiles;
//      · the landing overlay: tiles where the Core's centre may go in a subtle blue checker (a sparse staggered
//        checker, one pixel in four, in the palette blue nearest the ground's brightness), the rest darkened under a
//        red hatch (palette LUTs and patterns, never alpha: §19.1 rule 8).
//    Pattern pixels are round(dpr) screen px, so they keep their CSS size on phones.
//  - A starfield behind the map; no fog and no players (§4.1); neutral sites as outlines in their type's color.
//  - Per frame: the Core footprint (4×4) and the starting Build Area ring follow the pointer (white where the Core
//    may land, red where it may not); your pin (filled once locked in) with its Build Area, teammates' pins in their
//    colors, anonymous Drop Intel flares as red diamonds; and ambient pod streaks crossing the sky (pure flavor, no
//    location info).
import { CORE_SIZE, ORE_COLOR } from '@fallpoint/shared';
import { BAYER4, MASTER_COUNT, MASTER_PALETTE, P, SHADOW_LUT, TRANSPARENT, luma, type RampDef } from '@fallpoint/shared/data/palette';
import type { IndexedImage } from '@fallpoint/shared/art/index';
import { BufferImageSource, Container, Sprite, Texture, TilingSprite } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { centreTileAt, dropMask, orbitPhase, pickValid, shownPick, type ShownPick } from '../game/drop';
import type { RenderCtx } from './context';
import { circleOutline, lineRuns, stringImage } from './shapes';
import { SpriteLayer } from './sprites';
import { BLIP_ART, tacticalTileColor } from './tactical';

/** Tile layers the bake reads (MatchInfo has them all). */
export interface OrbitSource {
  mapW: number;
  mapH: number;
  terrain: ArrayLike<number>;
  elevation: ArrayLike<number>;
  ore: ArrayLike<number>;
  oreAmount: ArrayLike<number>;
}

/** Ore density box: (2·R+1)² tiles. */
const ORE_R = 2;
/** Fuzzy-ore threshold ramp: a pixel shows ore when density > ORE_T0 + ORE_TS × its Bayer level. */
const ORE_T0 = 0.12;
const ORE_TS = 0.76;
/** The blue ramp of the valid-landing checker, dark → light. */
const OK_BLUES: readonly number[] = [P.navy, P.indigo, P.blue, P.sky, P.skyLight];
let lutOk: Uint8Array | null = null;
/**
 * Valid-landing checker color per master index (§4.1 "subtle blue checker"): the blue of OK_BLUES nearest in
 * brightness, so the checker reads blue on any ground and keeps its light / dark structure (a mixed tint snaps back
 * to the ground's own hue in a 64-color palette). Blue ground steps one shade so its checker still shows.
 */
export function okLut(): Uint8Array {
  if (lutOk) return lutOk;
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = i;
  const bl = OK_BLUES.map((b) => luma(MASTER_PALETTE[b]));
  for (let i = 0; i < MASTER_COUNT; i++) {
    const l = luma(MASTER_PALETTE[i]);
    let best = 0;
    for (let b = 1; b < OK_BLUES.length; b++) if (Math.abs(bl[b] - l) < Math.abs(bl[best] - l)) best = b;
    if (OK_BLUES[best] === i) best = best < OK_BLUES.length - 1 ? best + 1 : best - 1;
    lut[i] = OK_BLUES[best];
  }
  return (lutOk = lut);
}

/** Per-tile ore share of the 5×5 box around it (0..1) and the main ore type of the 7×7 box (0 = none). */
export function oreField(src: OrbitSource): { dens: Float32Array; type: Uint8Array } {
  const W = src.mapW;
  const H = src.mapH;
  const has = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) has[i] = src.ore[i] > 0 && src.oreAmount[i] > 0 ? 1 : 0;
  const S = new Int32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += has[y * W + x];
      S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row;
    }
  }
  const box = (x0: number, y0: number, x1: number, y1: number) => {
    const ax = Math.max(0, x0);
    const ay = Math.max(0, y0);
    const bx = Math.min(W, x1);
    const by = Math.min(H, y1);
    if (bx <= ax || by <= ay) return 0;
    return S[by * (W + 1) + bx] - S[ay * (W + 1) + bx] - S[by * (W + 1) + ax] + S[ay * (W + 1) + ax];
  };
  const dens = new Float32Array(W * H);
  const type = new Uint8Array(W * H);
  const area = (2 * ORE_R + 1) * (2 * ORE_R + 1);
  const hist = new Int32Array(ORE_COLOR.length);
  const R2 = ORE_R + 1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      dens[y * W + x] = box(x - ORE_R, y - ORE_R, x + ORE_R + 1, y + ORE_R + 1) / area;
      if (!box(x - R2, y - R2, x + R2 + 1, y + R2 + 1)) continue;
      hist.fill(0);
      for (let yy = Math.max(0, y - R2); yy <= Math.min(H - 1, y + R2); yy++) {
        for (let xx = Math.max(0, x - R2); xx <= Math.min(W - 1, x + R2); xx++) {
          const j = yy * W + xx;
          if (has[j]) hist[src.ore[j]]++;
        }
      }
      let best = 0;
      for (let t = 1; t < hist.length; t++) if (hist[t] > hist[best]) best = t;
      type[y * W + x] = hist[best] > 0 ? best : 0;
    }
  }
  return { dens, type };
}

/** Color of an ore type on the Orbital View (coal has no ore color of its own). */
function oreColor(t: number): number {
  return ORE_COLOR[t] || P.charcoal;
}

/** RGBA (little-endian Uint32) of a master palette index. */
function rgba(i: number): number {
  const c = MASTER_PALETTE[i] ?? MASTER_PALETTE[0];
  return ((255 << 24) | ((c & 255) << 16) | (c & 0xff00) | ((c >> 16) & 255)) >>> 0;
}

/**
 * Master palette index of every texel of the baked Orbital View (row-major, mapW·k × mapH·k): terrain, cliff
 * shadows, fuzzy ore and the landing overlay. `mask` is dropMask (by the Core's top-left tile); null = all invalid.
 * `u` is the pattern pixel in screen px.
 */
export function bakeOrbitIndices(src: OrbitSource, mask: Uint8Array | null, k: number, u: number, out: Uint8Array): void {
  const W = src.mapW;
  const H = src.mapH;
  const TW = W * k;
  const { dens, type } = oreField(src);
  const ok = okLut();
  const shadowRows = Math.max(1, Math.floor(k / 4));
  const half = CORE_SIZE / 2;
  const d = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : dens[y * W + x]);
  for (let ty = 0; ty < H; ty++) {
    for (let tx = 0; tx < W; tx++) {
      const i = ty * W + tx;
      const base = tacticalTileColor(src.terrain[i], 0, 0);
      const shade = ty + 1 < H && src.elevation[i] > src.elevation[i + W];
      const mx = tx - half;
      const my = ty - half;
      const valid = !!mask && mx >= 0 && my >= 0 && mask[my * W + mx] === 1;
      // Any ore within reach of this tile's texels (bilinear neighbours)? Most tiles skip the per-texel ore math.
      let near = false;
      for (let yy = ty - 1; yy <= ty + 1 && !near; yy++) for (let xx = tx - 1; xx <= tx + 1; xx++) if (d(xx, yy) > 0) near = true;
      const ot = type[i];
      for (let y = 0; y < k; y++) {
        const gy = ty * k + y;
        const py = (gy / u) | 0;
        const rowBase = shade && y >= k - shadowRows ? SHADOW_LUT[base] : base;
        const fy = (gy + 0.5) / k - 0.5;
        const ty0 = Math.floor(fy);
        const ay = fy - ty0;
        let o = gy * TW + tx * k;
        for (let x = 0; x < k; x++, o++) {
          const gx = tx * k + x;
          const px = (gx / u) | 0;
          let c = rowBase;
          if (near) {
            const fx = (gx + 0.5) / k - 0.5;
            const tx0 = Math.floor(fx);
            const ax = fx - tx0;
            const v = (d(tx0, ty0) * (1 - ax) + d(tx0 + 1, ty0) * ax) * (1 - ay) + (d(tx0, ty0 + 1) * (1 - ax) + d(tx0 + 1, ty0 + 1) * ax) * ay;
            if (v > ORE_T0 + ORE_TS * ((BAYER4[(py & 3) * 4 + (px & 3)] + 0.5) / 16)) c = oreColor(ot || type[Math.min(H - 1, Math.max(0, Math.round(fy))) * W + Math.min(W - 1, Math.max(0, Math.round(fx)))]);
          }
          if (valid) {
            // A sparse staggered checker (one pixel in four) so the ground and its ore still read through.
            if ((py & 1) === 0 && ((px + (py >> 1)) & 1) === 0) c = ok[c];
          } else c = (px + py) % 4 === 0 ? P.red : SHADOW_LUT[c];
          out[o] = c;
        }
      }
    }
  }
}

/** Starfield tile (indexed, 64×64): sparse 1-px stars and a few 2-px ones (§4.1: we look down from orbit). */
export function starTile(): IndexedImage {
  const n = 64;
  const px = new Uint8Array(n * n).fill(P.ink);
  let s = 0x2545f491;
  const rnd = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  const colors = [P.white, P.lavGrey, P.steel, P.skyLight, P.plumGrey];
  for (let k = 0; k < 18; k++) {
    const x = Math.floor(rnd() * n);
    const y = Math.floor(rnd() * n);
    px[y * n + x] = colors[Math.floor(rnd() * colors.length)];
    if (k < 2) {
      // A brighter star: a 1-px cross.
      px[y * n + ((x + 1) % n)] = P.steel;
      px[((y + 1) % n) * n + x] = P.steel;
    }
  }
  return { w: n, h: n, px };
}

interface Streak {
  x: number;
  y: number;
  vx: number;
  vy: number;
  t0: number;
}

/** Streak tail colors, head → tail. */
const STREAK = [P.white, P.paleYellow, P.yellow, P.amber, P.orange, P.redOrange, P.red];

export class OrbitView {
  readonly root = new Container();
  private readonly stars: TilingSprite;
  private readonly map = new Sprite();
  private readonly layer = new SpriteLayer();
  private readonly starTex: Texture;
  private tex: Texture | null = null;
  private bakedFor: unknown = null;
  private bakedK = 0;
  private bakedU = 0;
  private readonly blips = new Map<number, { tex: Texture; w: number; h: number }>();
  private readonly rings = new Map<number, { tex: Texture; r: number }>();
  private readonly fills = new Map<number, Texture>();
  private readonly streaks: Streak[] = [];
  private readonly pick: ShownPick = { x: 0, y: 0, locked: false };
  private nextStreak = 0;
  private ctx: RenderCtx | null = null;

  constructor() {
    this.starTex = indexedTexture(starTile());
    this.stars = new TilingSprite({ texture: this.starTex, width: 1, height: 1 });
    this.root.addChild(this.stars, this.map, this.layer.container);
    this.root.visible = false;
  }

  get count(): number {
    return this.root.visible ? this.layer.count + 2 : 0;
  }

  /** New match: re-bake. */
  reset(): void {
    this.bakedFor = null;
    this.streaks.length = 0;
  }

  private bake(ctx: RenderCtx, k: number, u: number): void {
    const info = ctx.client.info!;
    if (this.bakedFor === info && this.bakedK === k && this.bakedU === u && this.tex) return;
    this.bakedFor = info;
    this.bakedK = k;
    this.bakedU = u;
    const w = info.mapW * k;
    const h = info.mapH * k;
    const idx = new Uint8Array(w * h);
    bakeOrbitIndices(info, dropMask(info), k, u, idx);
    const bytes = new Uint8Array(w * h * 4);
    const px = new Uint32Array(bytes.buffer);
    const lut = new Uint32Array(64);
    for (let i = 0; i < 64; i++) lut[i] = rgba(i);
    for (let i = 0; i < idx.length; i++) px[i] = lut[idx[i]];
    this.tex?.destroy(true);
    this.tex = new Texture({ source: new BufferImageSource({ resource: bytes, width: w, height: h, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' }) });
    this.map.texture = this.tex;
  }

  private rect(x: number, y: number, w: number, h: number, color: number): void {
    if (w <= 0 || h <= 0) return;
    this.layer.tex(this.ctx!.swatch.get(color), x, y, w, h);
  }

  /** Square outline `t` px thick. */
  private box(x: number, y: number, s: number, t: number, color: number): void {
    this.rect(x, y, s, t, color);
    this.rect(x, y + s - t, s, t, color);
    this.rect(x, y + t, t, s - 2 * t, color);
    this.rect(x + s - t, y + t, t, s - 2 * t, color);
  }

  private blip(art: readonly string[], fill: number, outline: number, key: number): { tex: Texture; w: number; h: number } {
    let b = this.blips.get(key);
    if (!b) {
      const img = stringImage(art, { o: outline, x: fill });
      b = { tex: indexedTexture(img), w: img.w, h: img.h };
      this.blips.set(key, b);
    }
    return b;
  }

  /** Circle `t` px thick (dotted: every other block), cached per radius / color. */
  private ring(cx: number, cy: number, r: number, t: number, color: number, dotted: boolean): void {
    const rr = Math.max(1, Math.round(r));
    const key = ((rr * 8 + t) * 64 + color) * 2 + (dotted ? 1 : 0);
    let e = this.rings.get(key);
    if (!e) {
      const w = 2 * (rr + t) + 1;
      const px = new Uint8Array(w * w).fill(TRANSPARENT);
      const o = circleOutline(rr);
      for (let k = 0; k < o.length; k += 2) {
        if (dotted && Math.floor((k >> 1) / Math.max(1, t)) % 2 === 1) continue;
        const x0 = rr + t + o[k] - (t >> 1);
        const y0 = rr + t + o[k + 1] - (t >> 1);
        for (let yy = 0; yy < t; yy++) for (let xx = 0; xx < t; xx++) px[(y0 + yy) * w + x0 + xx] = color;
      }
      e = { tex: indexedTexture({ w, h: w, px }), r: rr + t };
      this.rings.set(key, e);
      if (this.rings.size > 24) {
        const first = this.rings.keys().next().value as number;
        if (first !== key) {
          this.rings.get(first)!.tex.destroy(true);
          this.rings.delete(first);
        }
      }
    }
    this.layer.tex(e.tex, Math.round(cx) - e.r, Math.round(cy) - e.r);
  }

  /** Checker fill of an s×s square in `color` (the locked-in pin), cached per size / color / pattern pixel. */
  private checker(x: number, y: number, s: number, u: number, color: number): void {
    const key = (s * 8 + u) * 64 + color;
    let t = this.fills.get(key);
    if (!t) {
      const px = new Uint8Array(s * s).fill(TRANSPARENT);
      for (let yy = 0; yy < s; yy++) for (let xx = 0; xx < s; xx++) if ((((xx / u) | 0) + ((yy / u) | 0)) % 2 === 0) px[yy * s + xx] = color;
      t = indexedTexture({ w: s, h: s, px });
      this.fills.set(key, t);
    }
    this.layer.tex(t, x, y);
  }

  /** Draw the Orbital View (ctx.geom is a tactical geometry whose tile size is camera.tacticalPx). */
  draw(ctx: RenderCtx): void {
    this.ctx = ctx;
    const { client, st, geom: g, now } = ctx;
    const info = client.info;
    const v = client.view;
    const drop = v?.you.drop;
    const layer = this.layer;
    layer.begin();
    if (!info || !v || !drop) {
      layer.end();
      return;
    }
    const k = g.scale;
    const u = Math.max(1, Math.min(4, Math.round(st.screen.dpr || 1)));
    this.bake(ctx, k, u);
    const ox = g.originX;
    const oy = g.originY;
    this.map.position.set(ox, oy);
    this.stars.width = g.screenW;
    this.stars.height = g.screenH;
    this.stars.tileScale.set(u);

    this.drawStreaks(g.screenW, g.screenH, u, now);

    // Neutral sites (§4.1): outlines in their type's color, one pattern pixel outside the footprint.
    for (const s of info.sites) {
      const c = s.type === 'relic_site' ? P.violet : s.type === 'derelict_core' ? P.orange : s.type === 'derrick' ? P.amber : s.type === 'comms_tower' ? P.skyLight : P.white;
      const x = ox + s.tx * k - u;
      const y = oy + s.ty * k - u;
      const w = s.w * k + 2 * u;
      const h = s.h * k + 2 * u;
      this.rect(x, y, w, u, c);
      this.rect(x, y + h - u, w, u, c);
      this.rect(x, y + u, u, h - 2 * u, c);
      this.rect(x + w - u, y + u, u, h - 2 * u, c);
    }

    const fp = CORE_SIZE * k;
    const bu = Math.max(1, u);
    // Teammates' pins and anonymous flares (Drop Intel).
    for (const pin of drop.pins) {
      const cx = ox + pin.x * k;
      const cy = oy + pin.y * k;
      if (pin.player >= 0) {
        const ramp: RampDef = ctx.ramp(pin.player);
        this.box(cx - fp / 2, cy - fp / 2, fp, u, ramp.indices[3]);
        const b = this.blip(BLIP_ART.beacon, ramp.indices[3], P.ink, 1000 + ramp.indices[3]);
        this.layer.tex(b.tex, cx - Math.floor((b.w * bu) / 2), cy - Math.floor((b.h * bu) / 2), bu, bu);
      } else {
        const b = this.blip(BLIP_ART.beacon, pin.locked ? P.brightRed : P.orange, P.ink, 2000 + (pin.locked ? 1 : 0));
        this.layer.tex(b.tex, cx - Math.floor((b.w * bu) / 2), cy - Math.floor((b.h * bu) / 2), bu, bu);
      }
    }

    // Your pin: footprint (filled once locked in), its Build Area, a marker.
    const mine = shownPick(st.drop, drop, this.pick);
    const locked = !!mine && mine.locked;
    const myRamp = ctx.ramp(client.me);
    if (mine) {
      const cx = ox + mine.x * k;
      const cy = oy + mine.y * k;
      const c = myRamp.indices[3];
      if (locked) this.checker(cx - fp / 2, cy - fp / 2, fp, u, c);
      this.box(cx - fp / 2, cy - fp / 2, fp, 2 * u, locked ? P.white : c);
      this.ring(cx, cy, info.coreRadius * k, u, c, true);
      const b = this.blip(BLIP_ART.commander, c, P.ink, 3000 + c);
      const s = 2 * bu;
      this.layer.tex(b.tex, cx - Math.floor((b.w * s) / 2), cy - fp / 2 - b.h * s - u, s, s);
    }

    // The footprint and Build Area under the pointer (drop phase, not locked, pointer over the map).
    const h = st.hover;
    if (orbitPhase(v) === 'drop' && !locked && !h.overHud && !Number.isNaN(h.wx)) {
      const t = centreTileAt(h.wx, h.wy);
      if (t.x >= 0 && t.y >= 0 && t.x <= info.mapW && t.y <= info.mapH) {
        const ok = pickValid(info, t.x, t.y);
        const c = ok ? P.white : P.brightRed;
        const cx = ox + t.x * k;
        const cy = oy + t.y * k;
        const x0 = cx - fp / 2;
        const y0 = cy - fp / 2;
        // A dark rim so the footprint reads on the red hatch too; a cross through it where the Core may not land.
        this.box(x0 - u, y0 - u, fp + 2 * u, 3 * u, P.ink);
        this.box(x0, y0, fp, u, c);
        if (!ok) for (let i = u; i + u <= fp - u; i += u) {
          this.rect(x0 + i, y0 + i, u, u, P.white);
          this.rect(x0 + fp - i - u, y0 + i, u, u, P.white);
        }
        this.ring(cx, cy, info.coreRadius * k, u, c, true);
      }
    }
    layer.end();
  }

  /** Ambient pods streaking across the sky (§4.1: random directions, no location info). Client-only flavor. */
  private drawStreaks(W: number, H: number, u: number, now: number): void {
    if (now >= this.nextStreak && this.streaks.length < 3) {
      const fromLeft = Math.random() < 0.5;
      const ang = ((20 + Math.random() * 45) * Math.PI) / 180;
      const speed = (W + H) * (0.45 + Math.random() * 0.35);
      this.streaks.push({
        x: fromLeft ? -20 : W + 20,
        y: Math.random() * H * 0.6 - H * 0.1,
        vx: (fromLeft ? 1 : -1) * Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        t0: now,
      });
      this.nextStreak = now + 900 + Math.random() * 1800;
    }
    let w = 0;
    for (let i = 0; i < this.streaks.length; i++) {
      const s = this.streaks[i];
      const age = (now - s.t0) / 1000;
      const x = s.x + s.vx * age;
      const y = s.y + s.vy * age;
      if (x < -200 || x > W + 200 || y > H + 200) continue;
      this.streaks[w++] = s;
      // Tail: a 1-block line back along the flight path, cooling toward the end, thinned by every other block.
      const len = Math.hypot(s.vx, s.vy) || 1;
      const tail = 26 * u;
      const ex = x - (s.vx / len) * tail;
      const ey = y - (s.vy / len) * tail;
      let n = 0;
      lineRuns(Math.round(x / u), Math.round(y / u), Math.round(ex / u), Math.round(ey / u), (rx, ry, rl) => {
        for (let q = 0; q < rl; q++, n++) {
          const ci = Math.min(STREAK.length - 1, Math.floor((n * STREAK.length) / 26));
          if (ci >= 3 && n % 2 === 1) continue;
          this.rect((rx + q) * u, ry * u, u, u, STREAK[ci]);
        }
      });
      this.rect(Math.round(x) - u, Math.round(y) - u, 2 * u, 2 * u, P.white);
    }
    this.streaks.length = w;
  }

  destroy(): void {
    this.layer.destroy();
    this.root.destroy({ children: true });
    this.tex?.destroy(true);
    this.tex = null;
    this.starTex.destroy(true);
    for (const b of this.blips.values()) b.tex.destroy(true);
    for (const r of this.rings.values()) r.tex.destroy(true);
    for (const t of this.fills.values()) t.destroy(true);
    this.blips.clear();
    this.rings.clear();
    this.fills.clear();
    this.ctx = null;
  }
}
