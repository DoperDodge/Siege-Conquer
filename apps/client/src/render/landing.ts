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
import { CORE_SIZE, PX_PER_TILE, hasStructureDef, structureDef } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD } from '@fallpoint/shared/net/index';
import type { RenderCtx } from './context';
import { SpriteLayer } from './sprites';

/** Pod altitude on screen (native px above its spot) when it leaves orbit; it falls to 0 at impact. */
export const POD_START_ALT = 120;
/** Sideways drift at the start (native px), shrinking to 0 at impact: pods come in at an angle. */
export const POD_START_DRIFT = 36;
const FLAME = [P.white, P.paleYellow, P.yellow, P.amber, P.orange, P.redOrange] as const;
const MAX_FLAMES = 96;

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

export class LandingFx {
  readonly layer = new SpriteLayer();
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

  reset(): void {
    this.n = 0;
    this.last = -1;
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
    const falling = !!land && v!.tick < land.impactTick;
    if (land && falling) {
      const t = podProgress(client.renderTick(now), land.startTick, land.impactTick);
      const gx = (land.tx + CORE_SIZE / 2) * PX_PER_TILE;
      const gy = (land.ty + CORE_SIZE / 2) * PX_PER_TILE;
      const o = podOffset(t, this.off);
      const ramp = ctx.ramp(client.me);
      // Shadow on the ground: grows and darkens (more dither) as the pod comes down.
      const shadowN = ctx.frames.frames('fx/pod_shadow', 'play') || 1;
      const sh = ctx.frames.get('fx/pod_shadow', 'play', 0, Math.min(shadowN - 1, Math.floor(t * shadowN)), null);
      if (sh) layer.frame(sh, gx, gy);
      // Flame trail: hot particles shed from the top of the pod, drifting back along its path.
      const fallN = ctx.frames.frames('fx/drop_pod', 'fall') || 1;
      const fi = podFrame(t, fallN);
      const px = gx + o.x;
      const py = gy + o.y;
      const scale = fallN - fi; // ~4× → 1× in sprite px: the trail narrows with the pod
      this.spawnAcc += dt * (0.05 + 0.04 * scale);
      while (this.spawnAcc >= 1) {
        this.spawnAcc -= 1;
        const spread = 2 + scale;
        this.spawn(px + (Math.random() * 2 - 1) * spread, py - 4 - scale * 3, 20 + Math.random() * 30, -(35 + Math.random() * 45), 180 + Math.random() * 260);
      }
      this.stepFlames(dt);
      this.drawFlames(ctx);
      const pod = ctx.frames.get('fx/drop_pod', 'fall', 0, fi, ramp);
      if (pod) layer.frame(pod, px, py);
    } else {
      this.spawnAcc = 0;
      this.stepFlames(dt);
      this.drawFlames(ctx);
    }
    layer.end();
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
    this.n = 0;
  }
}
