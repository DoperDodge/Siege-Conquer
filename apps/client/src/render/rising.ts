// Field works (§9.1): what an ability puts up in the field (§15.6 Raise Rampart, a Sapper's walls and traps) stands there at
// once, for the match and for whoever runs into it. On screen it comes up out of the ground within a quarter of a second, the
// middle of a row first, then outwards to both sides: the picture starts as deep in the ground as it is high, and only what
// has come out of it is drawn. Mines don't: they are buried.
import { structureDef, SUB_PER_TILE } from '@fallpoint/shared';
import { Rectangle, Texture } from 'pixi.js';
import type { FrameRef } from '../assets/art';
import type { RenderCtx } from './context';

/** How long one of them takes, and how much later its neighbours on the far side start (ms). */
export const RISE_MS = 260;
export const RISE_STEP_MS = 45;

export class Rising {
  /** Building → when it starts to come up (ms). */
  private readonly from = new Map<number, number>();
  /** Pictures without their lowest rows, by how many are missing. */
  private readonly cuts = new Map<Texture, Texture[]>();

  /** New match: ids start over. */
  reset(): void {
    this.from.clear();
  }

  /** Every frame, before anything is drawn: whatever has just been put up starts to come out, whatever is out is forgotten. */
  track(ctx: RenderCtx): void {
    for (const [id, t] of this.from) if (ctx.now >= t + RISE_MS) this.from.delete(id);
    // A row is laid from its middle outwards (sim/placerules.ts rowAcross), and the ability's own event ends it.
    let n = 0;
    for (const ev of ctx.client.frameEvents) {
      if (ev.t !== 'fx') continue;
      if (ev.id !== 'field_work') {
        n = 0;
        continue;
      }
      const s = ctx.client.view?.structures.find((o) => (o.tx + o.w / 2) * SUB_PER_TILE === ev.x && (o.ty + o.h / 2) * SUB_PER_TILE === ev.y);
      if (s && !structureDef(s.def).flags?.includes('landmine')) this.from.set(s.id, ctx.now + Math.ceil(n / 2) * RISE_STEP_MS);
      n++;
    }
  }

  /** How many px of a building that is `height` px high are still in the ground. */
  sunk(id: number, now: number, height: number): number {
    const t = this.from.get(id);
    if (t === undefined) return 0;
    const left = 1 - Math.max(0, now - t) / RISE_MS;
    return Math.ceil(height * left * left);
  }

  /** The picture without its lowest rows. */
  cut(f: FrameRef, rows: number): Texture {
    let list = this.cuts.get(f.texture);
    if (!list) this.cuts.set(f.texture, (list = []));
    const { x, y, width, height } = f.texture.frame;
    return (list[rows] ??= new Texture({ source: f.texture.source, frame: new Rectangle(x, y, width, height - rows) }));
  }
}
