// The aim reticle (§13.3 relics, §9.2 Sweep, §13.8 Core Relaunch; rules in game/aim.ts), drawn over the fog and on
// top of the BR markers so it reads anywhere on the map, in native px and palette colours (§19.1):
//  - point powers: the effect radius as a solid ring over a dotted inner one, a dotted ring closing in on it, four
//    ticks and a centre cross; the Orbital Strike's blast zone is a dithered red disc; a Cloak Field brackets every
//    own structure it would hide. White while valid, red while not; a refused click flashes it.
//  - landings (Core Relaunch, Emergency Thrusters): the Core as a dithered ghost on its 4×4 footprint with closing
//    corner brackets, a dashed flight path from the Core, and the 30-tile no-landing rings around the enemy Cores
//    you know of.
import { CORE_SIZE, PX_PER_TILE, RELAUNCH } from '@fallpoint/shared';
import { BAYER4, P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { aimFootprint, aimRadius, deniedFlash, knownEnemyCores, type AimState } from '../game/aim';
import { RING_TEX_MAX_R, type RenderCtx } from './context';
import { PLAN_COVERAGE } from './entities';
import { circleOutline, lineRuns } from './shapes';
import { SpriteLayer } from './sprites';

/** Reticle colours: [main, accent] for a valid and an invalid target. */
export function reticleColors(ok: boolean, flash: boolean, accentOk: number): [number, number] {
  if (flash) return [P.white, P.brightRed];
  return ok ? [P.white, accentOk] : [P.brightRed, P.red];
}

/** Accent of a power's reticle while valid. */
export function aimAccent(a: Pick<AimState, 'kind' | 'relic'>): number {
  if (a.kind === 'sweep') return P.skyLight;
  if (a.kind === 'relaunch' || a.relic === 'emergency_thrusters') return P.aquaLight;
  switch (a.relic) {
    case 'orbital_strike':
      return P.orange;
    case 'cloak_field':
      return P.lavender;
    case 'gold_seeder':
      return P.yellow;
    default:
      return P.mist;
  }
}

/** A dithered disc of radius r (canvas (2r+1)²) at Bayer level `level` of 16, for blast zones. */
export function ditherDiscImage(r: number, color: number, level: number): { w: number; h: number; px: Uint8Array } {
  const w = 2 * r + 1;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  const r2 = (r + 0.5) * (r + 0.5);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - r;
      const dy = y - r;
      if (dx * dx + dy * dy > r2) continue;
      if (BAYER4[(y & 3) * 4 + (x & 3)] >= level) continue;
      px[y * w + x] = color;
    }
  }
  return { w, h: w, px };
}

export class AimLayer {
  readonly layer = new SpriteLayer();
  private ctx: RenderCtx | null = null;
  private runColor = 0;
  private readonly run = (x: number, y: number, len: number): void => {
    this.layer.tex(this.ctx!.swatch.get(this.runColor), x, y, len, 1);
  };
  private readonly discs = new Map<number, Texture>();
  private readonly cores: { x: number; y: number }[] = [];

  get count(): number {
    return this.layer.count;
  }

  draw(ctx: RenderCtx): void {
    this.ctx = ctx;
    const layer = this.layer;
    layer.begin();
    const a = ctx.st.aim;
    if (a && ctx.st.mode === 'aim' && a.preview.has && ctx.client.view && ctx.client.info) {
      const flash = deniedFlash(a, ctx.now);
      const [main, accent] = reticleColors(a.preview.ok, flash, aimAccent(a));
      if (aimFootprint(a)) this.drawLanding(ctx, a, main, accent);
      else this.drawPoint(ctx, a, main, accent);
    }
    layer.end();
  }

  /** Match change: nothing to forget. */
  reset(): void {}

  destroy(): void {
    for (const t of this.discs.values()) t.destroy(true);
    this.discs.clear();
    this.layer.destroy();
  }

  // ---------------------------------------------------------------------------------------- primitives
  private rect(x: number, y: number, w: number, h: number, color: number): void {
    if (w <= 0 || h <= 0) return;
    this.layer.tex(this.ctx!.swatch.get(color), Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  private outline(x: number, y: number, w: number, h: number, color: number): void {
    this.rect(x, y, w, 1, color);
    this.rect(x, y + h - 1, w, 1, color);
    this.rect(x, y + 1, 1, h - 2, color);
    this.rect(x + w - 1, y + 1, 1, h - 2, color);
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

  /** A 1-px circle (dotted = every other outline pixel), culled; beyond the ring textures as single points. */
  private ring(cx: number, cy: number, r: number, color: number, dotted: boolean): void {
    const ctx = this.ctx!;
    const c = ctx.cull;
    r = Math.round(r);
    if (r <= 0 || cx + r < c.x0 || cx - r > c.x1 || cy + r < c.y0 || cy - r > c.y1) return;
    if (r <= RING_TEX_MAX_R) {
      this.layer.tex(ctx.rings.get(r, color, dotted), cx - r, cy - r);
      return;
    }
    const o = circleOutline(r);
    const t = ctx.swatch.get(color);
    const step = dotted ? 4 : 2;
    for (let k = 0; k < o.length; k += step) {
      const x = cx + o[k];
      const y = cy + o[k + 1];
      if (x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) continue;
      this.layer.tex(t, x, y);
    }
  }

  private disc(r: number, color: number): Texture {
    const k = r * 256 + color;
    let t = this.discs.get(k);
    if (!t) {
      t = indexedTexture(ditherDiscImage(r, color, 4));
      this.discs.set(k, t);
    }
    return t;
  }

  // ---------------------------------------------------------------------------------------- reticles
  private drawPoint(ctx: RenderCtx, a: AimState, main: number, accent: number): void {
    const p = a.preview;
    const cx = p.x;
    const cy = p.y;
    const R = Math.max(4, aimRadius(a) * PX_PER_TILE);
    // Blast zone under the Orbital Strike.
    if (a.relic === 'orbital_strike' && p.ok && R <= RING_TEX_MAX_R) this.layer.tex(this.disc(R, P.brightRed), cx - R, cy - R);
    // What a Cloak Field would hide.
    if (p.hits.length) {
      const sv = ctx.client.structures;
      for (const id of p.hits) {
        const s = sv.get(id);
        if (!s) continue;
        const x0 = s.tx * PX_PER_TILE - 2;
        const y0 = s.ty * PX_PER_TILE - 2;
        this.corners(x0, y0, x0 + s.w * PX_PER_TILE + 3, y0 + s.h * PX_PER_TILE + 3, 3, accent);
      }
    }
    this.ring(cx, cy, R, main, false);
    if (R > 6) this.ring(cx, cy, R - 2, accent, true);
    // A dotted ring closing in on the radius every 0.9 s.
    const k = (ctx.now % 900) / 900;
    this.ring(cx, cy, R + Math.round((1 - k) * 8) + 2, accent, true);
    // Ticks just outside the ring, and the centre cross.
    const g = R + 2;
    this.rect(cx, cy - g - 3, 1, 3, main);
    this.rect(cx, cy + g + 1, 1, 3, main);
    this.rect(cx - g - 3, cy, 3, 1, main);
    this.rect(cx + g + 1, cy, 3, 1, main);
    this.rect(cx - 2, cy, 5, 1, main);
    this.rect(cx, cy - 2, 1, 5, main);
    this.rect(cx, cy, 1, 1, accent);
  }

  private drawLanding(ctx: RenderCtx, a: AimState, main: number, accent: number): void {
    const p = a.preview;
    const { client, art, dither } = ctx;
    const S = CORE_SIZE * PX_PER_TILE;
    const x = p.tx * PX_PER_TILE;
    const y = p.ty * PX_PER_TILE;
    // No-landing rings around the enemy Cores you know of (§13.8: 30 tiles).
    for (const c of knownEnemyCores(client, this.cores)) this.ring(Math.round(c.x), Math.round(c.y), RELAUNCH.minDistFromEnemyCore * PX_PER_TILE, P.red, true);
    // Flight path from the Core (Relaunch and Emergency Thrusters both move it).
    const core = client.view!.you.coreId ? client.structures.get(client.view!.you.coreId) : undefined;
    if (core && core.state !== 'packed') {
      const fx = (core.tx + core.w / 2) * PX_PER_TILE;
      const fy = (core.ty + core.h / 2) * PX_PER_TILE;
      this.runColor = P.mist;
      lineRuns(Math.round(fx), Math.round(fy), p.x, p.y, this.run, 3, -Math.floor(ctx.now / 90));
    }
    // The Core as a dithered ghost on its footprint.
    const sa = art.struct('core');
    const f = sa ? dither.frame(sa.keys[0], 'idle', 0, 0, ctx.ramp(client.me), PLAN_COVERAGE) : null;
    if (f) this.layer.frame(f, x, y);
    this.outline(x, y, S, S, main);
    for (let i = 1; i < CORE_SIZE; i++) {
      for (let j = 1; j < CORE_SIZE; j++) this.rect(x + i * PX_PER_TILE, y + j * PX_PER_TILE, 1, 1, accent);
    }
    // Corner brackets closing in.
    const k = (ctx.now % 900) / 900;
    const o = 2 + Math.round((1 - k) * 6);
    this.corners(x - o, y - o, x + S - 1 + o, y + S - 1 + o, 5, accent);
    this.rect(p.x - 2, p.y, 5, 1, main);
    this.rect(p.x, p.y - 2, 1, 5, main);
  }
}
