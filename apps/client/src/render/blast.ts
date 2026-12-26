// Cores going up (§13.4; the match's last one, §3.3). Two passes draw one: the entity pass keeps the wreck standing,
// y-sorted among the units around it (it also hides the Core Vault that is already on its spot), and the effects pass
// sets off the charges and the fireball that swallows it. Both read the same list, on the same clock:
//
//      0 ms  charges run across the wreck (the Core's damaged frame);
//    240 ms  it flashes white (never with Settings.reduceFlashing) and goes up: fireball, ring, debris, shake;
//    420 ms  the fireball covers it by now: the wreck crumbles (ordered dither), gone at 540 ms;
//   1570 ms  the last of the smoke has thinned out.
//
// FxClock is that clock: real time, slowed down while the match's last explosion plays (game/finale.ts). Everything
// the effects pass draws runs on it, except the screen shake and what the snapshots move (projectiles, units).
import { CORE_SIZE, PX_PER_TILE, SUB_PER_PX } from '@fallpoint/shared';
import { CORE_BLAST_FPS, CORE_BLAST_FRAMES } from '@fallpoint/shared/art/index';
import { slowRate, type FinaleState } from '../game/finale';
import type { RenderCtx } from './context';

export class FxClock {
  /** The effects' time (ms): RenderCtx.now less everything slow motion has held back so far. */
  now = 0;
  /** The effects' ms since the last frame (at most 100, so nothing jumps after a stall). */
  dt = 0;
  private last = -1;
  private lag = 0;

  /** Once per frame, before anything is drawn. */
  tick(now: number, finale: FinaleState | null): void {
    const passed = this.last < 0 ? 16 : Math.max(0, now - this.last);
    const rate = finale ? slowRate(now - finale.t0) : 1;
    this.last = now;
    this.lag += passed * (1 - rate);
    this.now = now - this.lag;
    this.dt = Math.min(100, passed * rate);
  }

  /** New match: back in step with real time. */
  reset(): void {
    this.lag = 0;
  }
}

/** The charges take this long to run across the wreck before it goes up. */
export const CORE_CHARGE_MS = 240;
/** The wreck's white flash. */
export const CORE_FLASH_MS = 70;
/** Coverage (0..16) of the wreck from so many ms after it went up. */
const CRUMBLE: readonly (readonly [number, number])[] = [
  [300, 0],
  [240, 5],
  [180, 10],
];
/** From the event to the last wisp of smoke. */
export const CORE_BLAST_MS = CORE_CHARGE_MS + (CORE_BLAST_FRAMES * 1000) / CORE_BLAST_FPS;

export interface CoreBlast {
  /** Its middle and half its footprint, world px. */
  x: number;
  y: number;
  half: number;
  owner: number;
  /** When its event came (effects' clock). */
  t0: number;
  /** What the effects pass has set off: nothing yet, the charges, the blast. */
  stage: 0 | 1 | 2;
  /** The match's last explosion. */
  last: boolean;
}

/** Bayer coverage (0..16) of the wreck `age` ms after the event: standing, crumbling, gone. */
export function wreckCoverage(age: number): number {
  for (const [ms, level] of CRUMBLE) if (age >= CORE_CHARGE_MS + ms) return level;
  return 16;
}

/** Frame of the fireball `age` ms after the event, or −1 before and after it. */
export function blastFrame(age: number): number {
  const f = Math.floor(((age - CORE_CHARGE_MS) * CORE_BLAST_FPS) / 1000);
  return f >= 0 && f < CORE_BLAST_FRAMES ? f : -1;
}

export class CoreBlasts {
  readonly list: CoreBlast[] = [];

  /** Every frame, whatever the view shows (after the clock's tick). */
  track(ctx: RenderCtx): void {
    const now = ctx.fx.now;
    let n = 0;
    for (const b of this.list) if (now - b.t0 < CORE_BLAST_MS) this.list[n++] = b;
    this.list.length = n;
    for (const ev of ctx.client.frameEvents) {
      if (ev.t !== 'fx' || ev.id !== 'core_explosion') continue;
      this.list.push({ x: ev.x / SUB_PER_PX, y: ev.y / SUB_PER_PX, half: ((ev.r || CORE_SIZE) * PX_PER_TILE) / 2, owner: ev.owner ?? -1, t0: now, stage: 0, last: false });
    }
  }

  /** The Core going up around (x, y) that isn't out of charges yet, or null. */
  at(x: number, y: number): CoreBlast | null {
    for (const b of this.list) if (b.stage < 2 && Math.abs(b.x - x) < b.half && Math.abs(b.y - y) < b.half) return b;
    return null;
  }

  reset(): void {
    this.list.length = 0;
  }
}
