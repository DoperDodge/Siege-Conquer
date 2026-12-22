// Landing sequence (§4.4), drawn over the fog pass in native px (the pod is in the sky, not on fogged ground):
//
//  t 0.0–2.5 s  your pod falls toward its spot: the 10 pre-drawn 'fall' frames (4× → 1× of native, two in-between
//               sizes per step, art/effects.ts), dropping onto the spot from above and slightly to the side; a dithered
//               shadow ellipse on the ground grows and darkens; a flame trail of 1–2 px palette particles.
//  2.5 s        impact: the server's pod_impact event (effects.ts: shockwave ring, dust plume, scorch, shake).
//  2.5–4.0 s    the Core unfolds (entities.ts, the 'unfold' frames).
// The pod is drawn until the snapshot that has it on the ground arrives, so the impact never shows a pod in the air.
// The sky also darkens while the pods are falling: landingFog() below shows the ground around your spot as
// explored-but-not-visible (the fog's palette LUT shift), until your Core's own vision lights it up at impact.
//
// A Core Relaunch (§13.8) uses the same pod, for its owner and for whoever sees the spot, started by the server's fx
// events:
//  core_launch  the landing in reverse: the Core folds up (its 'unfold' frames backwards), then its pod climbs, slowly
//               at first, on burning thrusters over a shrinking shadow, and dithers out at the top;
//  core_fall    2.5 s before touchdown the pod dithers in over the landing spot and comes down like the first one;
//  core_land    it's down: effects.ts draws the impact and entities.ts unfolds the Core.
import { CORE_SIZE, POD_DESCENT_TICKS, PX_PER_TILE, SUB_PER_PX, hasStructureDef, structureDef } from '@fallpoint/shared';
import { POD_H, POD_SCALES } from '@fallpoint/shared/art/index';
import { P } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD } from '@fallpoint/shared/net/index';
import { unfoldFrame } from './anim';
import type { RenderCtx } from './context';
import { SpriteLayer } from './sprites';

/** Pod altitude on screen (native px above its spot) when it leaves orbit; it falls to 0 at impact. */
export const POD_START_ALT = 120;
/** Sideways drift at the start (native px), shrinking to 0 at impact: pods come in at an angle. */
export const POD_START_DRIFT = 36;
const FLAME = [P.white, P.paleYellow, P.yellow, P.amber, P.orange, P.redOrange] as const;
const MAX_FLAMES = 96;
/** Relaunch lift-off: the Core folds up over this long, then its pod climbs for the rest of LIFT_TICKS. */
export const FOLD_TICKS = 8;
export const LIFT_TICKS = POD_DESCENT_TICKS;
/** Share of a Relaunch pod's path, at the top, over which it dithers in or out of sight. */
export const POD_FADE = 0.18;
/** A falling pod whose touchdown never comes (its owner left the match) is dropped this long after it was due. */
const LOST_TICKS = 10;

/** Fall progress 0..1 of a pod at a (fractional) render tick, from leaving orbit to impact. */
export function podProgress(renderTick: number, startTick: number, impactTick: number): number {
  const span = Math.max(1, impactTick - startTick);
  return Math.max(0, Math.min(1, (renderTick - startTick) / span));
}

/** Where the pod is drawn (native px) at progress t over a spot whose centre is (gx, gy). */
export function podOffset(t: number, out: { x: number; y: number }): { x: number; y: number } {
  const r = 1 - t;
  out.x = Math.round(POD_START_DRIFT * r * r);
  out.y = -Math.round(POD_START_ALT * Math.pow(r, 1.3));
  return out;
}

/** 'fall' frame (0..frames−1) at progress t: the pod shrinks as it falls away from the camera. */
export function podFrame(t: number, frames: number): number {
  return Math.max(0, Math.min(frames - 1, Math.floor(t * frames)));
}

/**
 * Where a launched pod is on the fall's path at a render tick: 1 on the ground while the Core still folds, then up to 0
 * at the top, slowly at first (the climb is the square of its progress).
 */
export function liftPath(renderTick: number, startTick: number): number {
  const u = podProgress(renderTick, startTick + FOLD_TICKS, startTick + LIFT_TICKS);
  return 1 - u * u;
}

/** Bayer coverage (0..16) of a Relaunch's pod at path position t: thin at the top, solid from POD_FADE down. */
export function podCoverage(t: number): number {
  return t >= POD_FADE ? 16 : 4 + 4 * Math.floor((Math.max(0, t) / POD_FADE) * 3);
}

/**
 * Fog for the landing (§4.4 "sky tint darkens"): the server's fog, with every tile within the Core's vision of the
 * landing spot at least explored. Before impact that ground shows through the fog LUT (darker); once the Core is
 * down its vision makes it visible.
 */
export function landingFog(fog: Uint8Array, mapW: number, mapH: number, tx: number, ty: number, radius: number, out: Uint8Array): Uint8Array {
  out.set(fog);
  const cx = tx + CORE_SIZE / 2;
  const cy = ty + CORE_SIZE / 2;
  const r2 = radius * radius;
  for (let y = Math.max(0, Math.floor(cy - radius)); y < Math.min(mapH, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x < Math.min(mapW, Math.ceil(cx + radius)); x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const i = y * mapW + x;
      if (dx * dx + dy * dy <= r2 && out[i] === FOG_SHROUD) out[i] = FOG_EXPLORED;
    }
  }
  return out;
}

/** The Core's vision radius in tiles (the landing fog's reach). */
export function coreVision(): number {
  return hasStructureDef('core') ? structureDef('core').vision ?? 12 : 12;
}

/** A relaunched Core in the sky: on its way up (from its old spot) or down (to its new one). */
interface CorePod {
  up: boolean;
  /** Its footprint's centre, world px. */
  x: number;
  y: number;
  owner: number;
  /** The snapshot tick its event came with. */
  t0: number;
  /** Flame particles owed (fractions carry over to the next frame). */
  owed: number;
}

/** A Relaunch pod's place on the fall's path (0 top → 1 ground) at a render tick. */
function pathOf(p: CorePod, rt: number): number {
  return p.up ? liftPath(rt, p.t0) : podProgress(rt, p.t0, p.t0 + POD_DESCENT_TICKS);
}

export class LandingFx {
  readonly layer = new SpriteLayer();
  private readonly pods: CorePod[] = [];
  private readonly off = { x: 0, y: 0 };
  // Flame particles (structure of arrays): position, velocity (px/s), age / life (ms), color index into FLAME.
  private readonly fx = new Float32Array(MAX_FLAMES);
  private readonly fy = new Float32Array(MAX_FLAMES);
  private readonly fvx = new Float32Array(MAX_FLAMES);
  private readonly fvy = new Float32Array(MAX_FLAMES);
  private readonly fage = new Float32Array(MAX_FLAMES);
  private readonly flife = new Float32Array(MAX_FLAMES);
  private n = 0;
  private last = -1;
  private spawnAcc = 0;

  get count(): number {
    return this.layer.count;
  }

  /** Relaunched Cores in the sky (tests / stats). */
  get podCount(): number {
    return this.pods.length;
  }

  reset(): void {
    this.n = 0;
    this.last = -1;
    this.spawnAcc = 0;
    this.pods.length = 0;
  }

  /** Every frame, whatever the view shows: take the frame's Relaunch events, drop the pods that are done. */
  track(ctx: RenderCtx): void {
    const { client, now } = ctx;
    const v = client.view;
    if (!v) return;
    for (const ev of client.frameEvents) {
      if (ev.t !== 'fx') continue;
      const owner = ev.owner ?? -1;
      const up = ev.id === 'core_launch';
      if (up || ev.id === 'core_fall') this.pods.push({ up, x: Math.round(ev.x / SUB_PER_PX), y: Math.round(ev.y / SUB_PER_PX), owner, t0: v.tick, owed: 0 });
      else if (ev.id === 'core_land') this.keep((p) => p.up || p.owner !== owner);
    }
    if (!this.pods.length) return;
    const rt = client.renderTick(now);
    this.keep((p) => rt < p.t0 + (p.up ? LIFT_TICKS : POD_DESCENT_TICKS + LOST_TICKS));
  }

  private keep(want: (p: CorePod) => boolean): void {
    let n = 0;
    for (const p of this.pods) if (want(p)) this.pods[n++] = p;
    this.pods.length = n;
  }

  private spawn(x: number, y: number, vx: number, vy: number, life: number): void {
    if (this.n >= MAX_FLAMES) return;
    const i = this.n++;
    this.fx[i] = x;
    this.fy[i] = y;
    this.fvx[i] = vx;
    this.fvy[i] = vy;
    this.fage[i] = 0;
    this.flife[i] = life;
  }

  draw(ctx: RenderCtx): void {
    const layer = this.layer;
    layer.begin();
    const { client, now } = ctx;
    const dt = this.last < 0 ? 16 : Math.max(0, Math.min(100, now - this.last));
    this.last = now;
    const v = client.view;
    const land = v && v.phase === 'landing' ? v.you.drop?.land ?? null : null;
    const falling = land && v!.tick < land.impactTick ? land : null;
    const rt = falling || this.pods.length ? client.renderTick(now) : 0;
    const lt = falling ? podProgress(rt, falling.startTick, falling.impactTick) : 0;
    const lx = falling ? (falling.tx + CORE_SIZE / 2) * PX_PER_TILE : 0;
    const ly = falling ? (falling.ty + CORE_SIZE / 2) * PX_PER_TILE : 0;
    // Shadows and fresh flames, then every flame, then the pods over them.
    this.spawnAcc = falling ? this.under(ctx, lx, ly, lt, false, this.spawnAcc, dt) : 0;
    for (const p of this.pods) {
      if (!this.onScreen(ctx, p)) continue;
      if (p.up && rt < p.t0 + FOLD_TICKS) this.fold(ctx, p, rt);
      else p.owed = this.under(ctx, p.x, p.y, pathOf(p, rt), p.up, p.owed, dt);
    }
    this.stepFlames(dt);
    this.drawFlames(ctx);
    if (falling) this.pod(ctx, lx, ly, lt, client.me, 16);
    for (const p of this.pods) {
      if ((p.up && rt < p.t0 + FOLD_TICKS) || !this.onScreen(ctx, p)) continue;
      const t = pathOf(p, rt);
      this.pod(ctx, p.x, p.y, t, p.owner, podCoverage(t));
    }
    layer.end();
  }

  /** Anything of the pod's whole path (up to POD_START_ALT above its spot) in view. */
  private onScreen(ctx: RenderCtx, p: CorePod): boolean {
    const c = ctx.cull;
    return p.x + POD_START_DRIFT + 32 >= c.x0 && p.x - 40 <= c.x1 && p.y + 40 >= c.y0 && p.y - POD_START_ALT - 40 <= c.y1;
  }

  /** The Core folding up before it climbs: its 'unfold' frames backwards, on its footprint. */
  private fold(ctx: RenderCtx, p: CorePod, rt: number): void {
    const a = ctx.art.struct('core');
    const n = a?.anims.unfold ?? 0;
    if (!a || !n) return;
    const f = ctx.frames.get(a.keys[0], 'unfold', 0, n - 1 - unfoldFrame(rt, p.t0, p.t0 + FOLD_TICKS, n), ctx.ramp(p.owner));
    const half = (CORE_SIZE * PX_PER_TILE) / 2;
    if (f) this.layer.frame(f, p.x - half, p.y - half);
  }

  /**
   * What goes under a pod at path position t (0 top → 1 ground) over a spot centred on (gx, gy): its shadow on the
   * ground, growing and darkening (more dither) as it comes down, and new flame particles: shed from its top while it
   * falls, drifting back along its path; from the thrusters under it while it climbs. Returns the particles still owed.
   */
  private under(ctx: RenderCtx, gx: number, gy: number, t: number, up: boolean, owed: number, dt: number): number {
    const shadowN = ctx.frames.frames('fx/pod_shadow', 'play') || 1;
    const sh = ctx.frames.get('fx/pod_shadow', 'play', 0, Math.min(shadowN - 1, Math.floor(t * shadowN)), null);
    if (sh) this.layer.frame(sh, gx, gy);
    const o = podOffset(t, this.off);
    const px = gx + o.x;
    const py = gy + o.y;
    const fallN = ctx.frames.frames('fx/drop_pod', 'fall') || 1;
    const fi = podFrame(t, fallN);
    if (up) {
      const s = POD_SCALES[Math.min(POD_SCALES.length - 1, fi)];
      const bottom = py + (POD_H / 2 - 1) * s;
      owed += dt * (0.1 + 0.05 * s);
      while (owed >= 1) {
        owed -= 1;
        this.spawn(px + (Math.random() * 2 - 1) * 3 * s, bottom, (Math.random() - 0.5) * 24, 45 + Math.random() * 65, 160 + Math.random() * 240);
      }
      return owed;
    }
    const scale = fallN - fi; // ~4× → 1× in sprite px: the trail narrows with the pod
    owed += dt * (0.05 + 0.04 * scale);
    while (owed >= 1) {
      owed -= 1;
      const spread = 2 + scale;
      this.spawn(px + (Math.random() * 2 - 1) * spread, py - 4 - scale * 3, 20 + Math.random() * 30, -(35 + Math.random() * 45), 180 + Math.random() * 260);
    }
    return owed;
  }

  /** The pod itself at path position t; `cover` < 16 dithers it (§19.1 rule 8). */
  private pod(ctx: RenderCtx, gx: number, gy: number, t: number, owner: number, cover: number): void {
    const o = podOffset(t, this.off);
    const fi = podFrame(t, ctx.frames.frames('fx/drop_pod', 'fall') || 1);
    const ramp = ctx.ramp(owner);
    const f = cover >= 16 ? ctx.frames.get('fx/drop_pod', 'fall', 0, fi, ramp) : ctx.dither.frame('fx/drop_pod', 'fall', 0, fi, ramp, cover);
    if (f) this.layer.frame(f, gx + o.x, gy + o.y);
  }

  private stepFlames(dt: number): void {
    let w = 0;
    for (let i = 0; i < this.n; i++) {
      const age = this.fage[i] + dt;
      if (age >= this.flife[i]) continue;
      this.fx[w] = this.fx[i] + (this.fvx[i] * dt) / 1000;
      this.fy[w] = this.fy[i] + (this.fvy[i] * dt) / 1000;
      this.fvx[w] = this.fvx[i];
      this.fvy[w] = this.fvy[i];
      this.fage[w] = age;
      this.flife[w] = this.flife[i];
      w++;
    }
    this.n = w;
  }

  private drawFlames(ctx: RenderCtx): void {
    for (let i = 0; i < this.n; i++) {
      const k = this.fage[i] / this.flife[i];
      const c = FLAME[Math.min(FLAME.length - 1, Math.floor(k * FLAME.length))];
      const s = k < 0.3 ? 2 : 1;
      this.layer.tex(ctx.swatch.get(c), Math.round(this.fx[i]), Math.round(this.fy[i]), s, s);
    }
  }

  destroy(): void {
    this.layer.destroy();
    this.reset();
  }
}
