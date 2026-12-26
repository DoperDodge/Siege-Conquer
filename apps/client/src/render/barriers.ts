// Energy Barrier beams in the world (§10.1, D-CLIENT-42). The view sends the stretches of beam the player sees; here they
// are cut into 8-px pieces that sort with the units walking behind, through and in front of them.
//  - A beam shoots up when it rises (the view says when, for a second) and fizzles out where it was last seen when it
//    drops (`beam_down`, an event at its middle). A stretch that only went out of sight is gone at once.
//  - Pulses run along it in world coordinates: they pass from piece to piece and don't jump when the stretch changes.
import { PX_PER_TILE, SUB_PER_PX } from '@fallpoint/shared';
import { BARRIER_BEAM, BARRIER_BEAM_PIECE, BARRIER_BEAM_STAGES, barrierBeamFrame } from '@fallpoint/shared/art/index';
import type { BeamView } from '@fallpoint/shared/net/index';
import type { RenderCtx } from './context';
import type { SortedDraw } from './sprites';

/** How long one stage takes of a beam that rises (ticks), or that goes out (ms). */
const RISE_STAGE_TICKS = 2;
const FALL_STAGE_MS = 90;
const PULSE_FPS = 12;

/** The clock of the pulses. */
export function beamClock(now: number): number {
  return Math.floor((now * PULSE_FPS) / 1000);
}

/** Calls `each` for the 8-px pieces of a beam from (x0, y0) to (x1, y1) (world px): anchor, and the ground it stands on. */
export function beamPieces(x0: number, y0: number, x1: number, y1: number, each: (x: number, y: number, sortY: number, at: number) => void): void {
  if (x0 === x1) for (let y = y0; y < y1; y += BARRIER_BEAM_PIECE) each(x0, y, y + BARRIER_BEAM_PIECE, y);
  else for (let x = x0; x < x1; x += BARRIER_BEAM_PIECE) each(x + BARRIER_BEAM_PIECE / 2, y0, y0, x);
}

export class BarrierBeams {
  private last: readonly BeamView[] = [];
  private falling: { b: BeamView; from: number }[] = [];

  reset(): void {
    this.last = [];
    this.falling = [];
  }

  /** Every frame, whatever the view shows: notes the beams that went out. */
  track(ctx: RenderCtx): void {
    const v = ctx.client.view;
    if (!v) return;
    for (const ev of ctx.client.frameEvents) {
      if (ev.t !== 'fx' || ev.id !== 'beam_down') continue;
      for (const b of this.last) if (b.owner === ev.owner && ev.x >= b.x0 && ev.x <= b.x1 && ev.y >= b.y0 && ev.y <= b.y1) this.falling.push({ b, from: ctx.now });
    }
    this.last = v.you.beams;
    if (this.falling.length) this.falling = this.falling.filter((g) => ctx.now - g.from < BARRIER_BEAM_STAGES * FALL_STAGE_MS);
  }

  /** Returns how many stretches were drawn. */
  draw(ctx: RenderCtx, list: SortedDraw): number {
    const v = ctx.client.view;
    if (!v) return 0;
    let n = 0;
    const tick = ctx.client.renderTick(ctx.now);
    for (const b of v.you.beams) {
      const stage = b.since ? Math.floor((tick - b.since) / RISE_STAGE_TICKS) : BARRIER_BEAM_STAGES;
      if (stage < 0) continue; // not up yet at the moment that is being drawn
      n += this.stretch(ctx, list, b, stage < BARRIER_BEAM_STAGES ? 'rise' : null, stage);
    }
    for (const g of this.falling) n += this.stretch(ctx, list, g.b, 'fall', Math.floor((ctx.now - g.from) / FALL_STAGE_MS));
    return n;
  }

  private stretch(ctx: RenderCtx, list: SortedDraw, b: BeamView, how: 'rise' | 'fall' | null, stage: number): number {
    const { cull, frames } = ctx;
    const x0 = b.x0 / SUB_PER_PX;
    const y0 = b.y0 / SUB_PER_PX;
    const x1 = b.x1 / SUB_PER_PX;
    const y1 = b.y1 / SUB_PER_PX;
    if (x1 < cull.x0 || x0 > cull.x1 || y1 < cull.y0 || y0 - PX_PER_TILE > cull.y1) return 0;
    const ramp = ctx.ramp(b.owner);
    const clock = beamClock(ctx.now);
    const side = x0 === x1 ? 'v' : 'h';
    beamPieces(x0, y0, x1, y1, (x, y, sortY, at) => {
      const f = how ? frames.get(BARRIER_BEAM, `${side}_${how}`, 0, stage, ramp) : frames.get(BARRIER_BEAM, side, 0, barrierBeamFrame(at, clock), ramp);
      if (f) list.frame(f, x, y, sortY);
    });
    return 1;
  }
}
