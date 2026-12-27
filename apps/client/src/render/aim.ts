// The aim reticle (§13.3 relics, §9.2 Sweep, §13.8 Core Relaunch; rules in game/aim.ts), drawn over the fog and on
// top of the BR markers so it reads anywhere on the map, in native px and palette colours (§19.1):
//  - point powers: the effect radius as a solid ring over a dotted inner one, a dotted ring closing in on it, four
//    ticks and a centre cross; the Orbital Strike's blast zone is a dithered red disc; whatever it works on there is
//    bracketed (the structures a Cloak Field would hide, whom a Grapple would catch, the target of a Harpoon). What your
//    ship throws or does reaches as far as the dotted circle round it. White while valid, red while not; a refused click
//    flashes it.
//  - rows (Raise Rampart, a Sapper's field works): instead of that, each piece as a dithered ghost on its tile, framed in
//    white if it will stand there and in red if it won't (D-CLIENT-56).
//  - landings (Core Relaunch, Emergency Thrusters): the Core as a dithered ghost on its 4×4 footprint with closing
//    corner brackets, a dashed flight path from the Core, and the 30-tile no-landing rings around the enemy Cores
//    you know of.
// A Relaunch under way keeps its landing spot marked the same way in aqua, fainter while a new spot is aimed.
import { CORE_SIZE, PX_PER_TILE, RELAUNCH } from '@fallpoint/shared';
import { BAYER4, P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import type { PlacementPreview } from '@fallpoint/shared/net/index';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { aimFootprint, aimRadius, deniedFlash, knownEnemyCores, type AimPreview, type AimState } from '../game/aim';
import { landingSpotOf } from '../game/status';
import { RING_TEX_MAX_R, boxOf, type RenderCtx } from './context';
import { PLAN_COVERAGE } from './entities';
import { circleOutline, lineRuns } from './shapes';
import { SpriteLayer } from './sprites';

/** Bayer coverage (0..16) of the current landing mark while a new spot is aimed. */
const FAINT_COVERAGE = 5;

/** Reticle colours: [main, accent] for a valid and an invalid target. */
export function reticleColors(ok: boolean, flash: boolean, accentOk: number): [number, number] {
  if (flash) return [P.white, P.brightRed];
  return ok ? [P.white, accentOk] : [P.brightRed, P.red];
}

/** Accent of a power's reticle while valid. */
export function aimAccent(a: Pick<AimState, 'kind' | 'relic' | 'ability'>): number {
  if (a.ability) return a.ability.hostile ? P.orange : a.ability.on ? P.yellow : P.mist;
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

/** Your buildings that aren't there yet as dithered ghosts, the ones further back first: what is tall covers what is behind it. */
export function drawGhosts(ctx: RenderCtx, layer: SpriteLayer, pieces: readonly PlacementPreview[]): void {
  for (const q of [...pieces].sort((a, b) => a.ty - b.ty)) {
    const art = ctx.art.struct(q.def);
    const f = art && ctx.dither.frame(art.keys[q.rot & 3], 'idle', 0, 0, ctx.ramp(ctx.client.me), PLAN_COVERAGE);
    if (f) layer.frame(f, q.tx * PX_PER_TILE, q.ty * PX_PER_TILE);
  }
}

export class AimLayer {
  readonly layer = new SpriteLayer();
  private ctx: RenderCtx | null = null;
  private runColor = 0;
  private readonly run = (x: number, y: number, len: number): void => {
    const c = this.ctx!.cull;
    if (y < c.y0 || y > c.y1 || x > c.x1 || x + len < c.x0) return;
    this.layer.tex(this.ctx!.swatch.get(this.runColor), x, y, len, 1);
  };
  private readonly discs = new Map<number, Texture>();
  private readonly cores: { x: number; y: number }[] = [];
  private readonly box = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private readonly at = { x: 0, y: 0 };

  get count(): number {
    return this.layer.count;
  }

  draw(ctx: RenderCtx): void {
    this.ctx = ctx;
    const layer = this.layer;
    layer.begin();
    const v = ctx.client.view;
    if (v && ctx.client.info) {
      const st = ctx.st;
      const aimed = st.mode === 'aim' ? st.aim : null;
      const a = aimed?.preview.has ? aimed : null;
      const landing = !!a && aimFootprint(a);
      const spot = landingSpotOf(v);
      if (spot) {
        // Where the Core comes down (§13.8), and its flight path while it is still on the ground.
        if (!landing) this.flightPath(ctx, spot.x, spot.y, P.aqua);
        this.coreMark(ctx, spot.tx, spot.ty, P.aqua, P.aquaLight, landing ? FAINT_COVERAGE : PLAN_COVERAGE, !landing);
      }
      if (aimed && !a) this.drawReach(ctx, aimed, aimAccent(aimed));
      if (a) {
        const [main, accent] = reticleColors(a.preview.ok, deniedFlash(a, ctx.now), aimAccent(a));
        this.drawReach(ctx, a, accent);
        if (landing) this.drawLanding(ctx, a, main, accent);
        else if (a.preview.pieces.length) this.drawRow(ctx, a.preview, main);
        else this.drawPoint(ctx, a, main, accent);
      }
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
  /** How far your ship throws what it carries, and how far off it can do what it does. (Units walk to wherever they are sent.) */
  private drawReach(ctx: RenderCtx, a: AimState, color: number): void {
    const ship = ctx.client.commander();
    if ((a.kind !== 'contraband' && a.kind !== 'ship') || !a.ability?.range || !ship) return;
    const p = ctx.client.interpolatedPos(ship.id, ctx.now, this.at);
    if (p) this.ring(p.x, p.y, a.ability.range * PX_PER_TILE, color, true);
  }

  private drawPoint(ctx: RenderCtx, a: AimState, main: number, accent: number): void {
    const p = a.preview;
    const cx = Math.round(p.x);
    const cy = Math.round(p.y);
    const R = Math.max(4, aimRadius(a) * PX_PER_TILE);
    // Blast zone under the Orbital Strike.
    if (a.relic === 'orbital_strike' && p.ok && R <= RING_TEX_MAX_R) this.layer.tex(this.disc(R, P.brightRed), cx - R, cy - R);
    for (const id of p.hits) {
      const b = boxOf(ctx, id, this.box);
      if (b) this.corners(b.x0 - 2, b.y0 - 2, b.x1 + 1, b.y1 + 1, 3, accent);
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

  private drawRow(ctx: RenderCtx, p: AimPreview, main: number): void {
    drawGhosts(ctx, this.layer, p.pieces);
    for (const q of p.pieces) this.outline(q.tx * PX_PER_TILE, q.ty * PX_PER_TILE, q.w * PX_PER_TILE, q.h * PX_PER_TILE, p.ok && !q.ok ? P.brightRed : main);
  }

  private drawLanding(ctx: RenderCtx, a: AimState, main: number, accent: number): void {
    const p = a.preview;
    // No-landing rings around the enemy Cores you know of (§13.8: 30 tiles).
    for (const c of knownEnemyCores(ctx.client, this.cores)) this.ring(Math.round(c.x), Math.round(c.y), RELAUNCH.minDistFromEnemyCore * PX_PER_TILE, P.red, true);
    this.flightPath(ctx, p.x, p.y, P.mist); // Relaunch and Emergency Thrusters both move the Core
    this.coreMark(ctx, p.tx, p.ty, main, accent, PLAN_COVERAGE, true);
    this.rect(p.x - 2, p.y, 5, 1, main);
    this.rect(p.x, p.y - 2, 1, 5, main);
  }

  /** Marching dashes from your Core to (x, y), as long as it stands. */
  private flightPath(ctx: RenderCtx, x: number, y: number, color: number): void {
    const core = ctx.client.core();
    if (!core || core.state === 'packed') return;
    this.runColor = color;
    lineRuns((core.tx + core.w / 2) * PX_PER_TILE, (core.ty + core.h / 2) * PX_PER_TILE, x, y, this.run, 3, -Math.floor(ctx.now / 90));
  }

  /** The Core as a dithered ghost on a footprint, with its outline and corner brackets (`closing` in, or still). */
  private coreMark(ctx: RenderCtx, tx: number, ty: number, main: number, accent: number, cover: number, closing: boolean): void {
    const S = CORE_SIZE * PX_PER_TILE;
    const x = tx * PX_PER_TILE;
    const y = ty * PX_PER_TILE;
    const c = ctx.cull;
    if (x + S + 8 < c.x0 || x - 8 > c.x1 || y + S + 8 < c.y0 || y - 16 > c.y1) return;
    const sa = ctx.art.struct('core');
    const f = sa ? ctx.dither.frame(sa.keys[0], 'idle', 0, 0, ctx.ramp(ctx.client.me), cover) : null;
    if (f) this.layer.frame(f, x, y);
    this.outline(x, y, S, S, main);
    for (let i = 1; i < CORE_SIZE; i++) {
      for (let j = 1; j < CORE_SIZE; j++) this.rect(x + i * PX_PER_TILE, y + j * PX_PER_TILE, 1, 1, accent);
    }
    const o = 2 + (closing ? Math.round((1 - (ctx.now % 900) / 900) * 6) : 0);
    this.corners(x - o, y - o, x + S - 1 + o, y + S - 1 + o, 5, accent);
  }
}
