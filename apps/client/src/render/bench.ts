// Renderer benchmark scene (?bench=N, §26 M0 acceptance: 60 fps with 1,000 sprites on a 256² map on an iPhone).
//
// N real placeholder unit sprites (infantry, vehicles with turrets, aircraft with offset shadows, commanders), in
// all 12 team ramps, walking / rolling / flying elliptical orbits around the camera with their facing following
// their velocity and their sheet animations running, so the frame does the same work a battle would: culling,
// y-sorting, sheet frame lookups, pooled sprites, batching across team-ramp atlas pages. Parameters come from a
// seeded PRNG (identical runs); positions are recomputed from the clock each frame (no state to drift).
import { PLAYER_RAMPS } from '@fallpoint/shared/data/palette';
import { UF } from '@fallpoint/shared/net/index';
import { allUnitDefs } from '@fallpoint/shared';
import { createAnimChoice, dirOf, loopFrame, sheetDir, unitAnim } from './anim';
import type { BlipClass, RenderCtx, UnitArt } from './context';
import type { SpriteSource } from './entities';
import type { SortedDraw, SpriteLayer } from './sprites';

/** Class mix per 20 sprites: 9 infantry, 7 vehicles, 3 aircraft, 1 commander. */
export const BENCH_MIX: readonly BlipClass[] = [
  'infantry', 'vehicle', 'infantry', 'vehicle', 'infantry', 'aircraft', 'infantry', 'vehicle', 'infantry', 'vehicle',
  'infantry', 'aircraft', 'infantry', 'vehicle', 'infantry', 'vehicle', 'infantry', 'aircraft', 'vehicle', 'commander',
];

/** Per-sprite orbit parameters (structure of arrays). */
export interface BenchParams {
  n: number;
  /** Index into the per-class def list (wrapped by its length). */
  pick: Uint16Array;
  ramp: Uint8Array;
  /** Orbit radii as a fraction of the view size (0.05..0.45). */
  rx: Float32Array;
  ry: Float32Array;
  /** Angular speed (rad/s, signed) and phase. */
  w: Float32Array;
  ph: Float32Array;
  /** Fires every few seconds (shoot / turret frames). */
  gun: Uint8Array;
}

/** mulberry32 PRNG: deterministic benchmark layouts. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function benchParams(n: number, seed = 1000): BenchParams {
  const r = mulberry32(seed);
  const p: BenchParams = {
    n,
    pick: new Uint16Array(n),
    ramp: new Uint8Array(n),
    rx: new Float32Array(n),
    ry: new Float32Array(n),
    w: new Float32Array(n),
    ph: new Float32Array(n),
    gun: new Uint8Array(n),
  };
  for (let i = 0; i < n; i++) {
    p.pick[i] = Math.floor(r() * 65536);
    p.ramp[i] = i % PLAYER_RAMPS.length;
    p.rx[i] = 0.05 + 0.4 * r();
    p.ry[i] = 0.05 + 0.4 * r();
    p.w[i] = (0.12 + 0.45 * r()) * (r() < 0.5 ? -1 : 1);
    p.ph[i] = r() * Math.PI * 2;
    p.gun[i] = r() < 0.2 ? 1 : 0;
  }
  return p;
}

export class BenchScene implements SpriteSource {
  private params: BenchParams | null = null;
  private byClass: Record<BlipClass, UnitArt[]> | null = null;
  private readonly choice = createAnimChoice();

  /** Unit art per class, from every unit def that has a sheet (sorted by id for a stable mix). */
  private classes(ctx: RenderCtx): Record<BlipClass, UnitArt[]> {
    if (!this.byClass) {
      const m: Record<BlipClass, UnitArt[]> = { infantry: [], vehicle: [], aircraft: [], commander: [] };
      const ids = allUnitDefs()
        .map((d) => d.id)
        .sort();
      for (const id of ids) {
        const a = ctx.art.unit(id);
        if (a) m[a.blip].push(a);
      }
      // A class with no art borrows from the others so the mix never breaks.
      const all = [...m.infantry, ...m.vehicle, ...m.aircraft, ...m.commander];
      for (const k of Object.keys(m) as BlipClass[]) if (!m[k].length) m[k] = all;
      this.byClass = m;
    }
    return this.byClass;
  }

  emit(ctx: RenderCtx, ground: SortedDraw, air: SortedDraw, shadows: SpriteLayer): number {
    const n = ctx.st.bench;
    if (n <= 0) return 0;
    if (!this.params || this.params.n !== n) this.params = benchParams(n);
    const p = this.params;
    const cls = this.classes(ctx);
    const { frames, now, geom, cull } = ctx;
    const t = now / 1000;
    const cx = ctx.st.camera.x;
    const cy = ctx.st.camera.y;
    const vw = geom.rtW;
    const vh = geom.rtH;
    const ch = this.choice;
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      const list = cls[BENCH_MIX[i % BENCH_MIX.length]];
      if (!list.length) continue;
      const a = list[p.pick[i] % list.length];
      const ang = p.ph[i] + t * p.w[i];
      const ax = p.rx[i] * vw;
      const ay = p.ry[i] * vh;
      const x = Math.round(cx + Math.cos(ang) * ax);
      const y = Math.round(cy + Math.sin(ang) * ay);
      if (x < cull.x0 || x > cull.x1 || y < cull.y0 || y > cull.y1 + 16) continue;
      // Velocity direction → 16-way facing → the sheet's 8/16 directions.
      const f16 = dirOf(-Math.sin(ang) * ax * p.w[i], Math.cos(ang) * ay * p.w[i], 16);
      const dir = sheetDir(a.dirs, f16);
      const firing = p.gun[i] === 1 && Math.floor(t + i) % 3 === 0;
      unitAnim(a.anims, UF.MOVING | (firing ? UF.FIRING : 0), a.air, ch);
      const nf = a.anims[ch.anim] ?? 1;
      const fi = ch.animate ? loopFrame(nf, a.fps, now, i & 7) : 0;
      const ramp = PLAYER_RAMPS[p.ramp[i]];
      const body = frames.get(a.body, ch.anim, dir, fi, ramp);
      if (a.air) {
        const lift = a.altitude + (a.blip === 'commander' ? loopFrame(2, 2, now, i & 7) : 0);
        const sh = a.shadow ? frames.get(a.shadow, 'idle', dir, 0, null) : null;
        if (sh) shadows.frame(sh, x, y);
        if (body) air.frame(body, x, y - lift, y);
        if (a.turret) {
          const tf = frames.get(a.turret, firing ? 'shoot' : 'idle', (f16 + 2) & 15, 0, ramp);
          if (tf) air.frame(tf, x, y - lift, y);
        }
      } else {
        if (body) ground.frame(body, x, y, y);
        if (a.turret) {
          const tf = frames.get(a.turret, firing ? 'shoot' : 'idle', (Math.floor(t * 2) + i) & 15, 0, ramp);
          if (tf) ground.frame(tf, x, y, y);
        }
      }
      drawn++;
    }
    return drawn;
  }
}
