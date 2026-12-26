// Snapshot interpolation (§21.7): entities render ~100 ms behind the newest snapshot, interpolated
// between the two snapshots that bracket the render time and rounded to whole native pixels.
//
// The timeline keeps a small ring of recent snapshots (positions only, in sub-units). Frames are
// recycled, so steady-state operation allocates nothing.

import { SUB_PER_PX, TICK_MS } from '@fallpoint/shared';

/** Render delay behind the newest snapshot (§21.7: 100–150 ms). */
export const INTERP_DELAY_MS = 100;
/** A gap above this (pause, tab sleep, speed change) re-anchors the clock instead of drifting. */
export const RESYNC_MS = 250;
/** Moves longer than this between two snapshots (teleport, respawn, relaunch) snap instead of sliding. */
export const TELEPORT_SUB = 6 * 4096;
/** Adaptive delay (network matches): upper bound at 10 Hz, and the largest change per snapshot. */
export const MAX_ADAPTIVE_DELAY_MS = 150;
const ADAPT_STEP_MS = 2;
const RING = 8;

interface Frame {
  tick: number;
  ids: Map<number, number>;
  /** x, y pairs (sub-units) indexed by ids' values. */
  pos: Int32Array;
  n: number;
}

export interface Positioned {
  id: number;
  x: number;
  y: number;
}

/** Linear interpolation in sub-units, rounded to whole native pixels. */
export function lerpPx(a: number, b: number, t: number): number {
  return Math.round((a + (b - a) * t) / SUB_PER_PX);
}

export class SnapshotTimeline {
  private frames: Frame[] = [];
  private head = -1;
  private count = 0;
  /** Estimated wall time of tick 0: recvTime − tick × tickMs (min-filtered with slow upward drift). */
  private offset = NaN;
  private lastRecv = -Infinity;
  /** Wall ms per sim tick (50 at 1×; 25 at 2×; 12.5 at 4×). */
  tickMs = TICK_MS;
  delayMs = INTERP_DELAY_MS;
  /**
   * Network matches: adapt delayMs to the snapshot interval plus arrival jitter (§21.7 "100–150 ms behind the newest
   * snapshot (adaptive to jitter)"; weak links at 5 Hz get up to interval + 50 ms). Changes are rate-limited to
   * ADAPT_STEP_MS per snapshot, so playback speed never visibly changes.
   */
  adaptive = false;
  maxDelayMs = MAX_ADAPTIVE_DELAY_MS;
  /** EWMA of how late snapshots arrive versus the earliest (ms), and of the tick spacing between snapshots. */
  jitterMs = 0;
  private gapTicks = 2;
  /** Render clock frozen at this tick while paused (NaN = running). */
  private frozenTick = NaN;

  constructor() {
    for (let i = 0; i < RING; i++) this.frames.push({ tick: -1, ids: new Map(), pos: new Int32Array(256), n: 0 });
  }

  /** Change the tick duration (sandbox speed); re-anchors on the next snapshot. */
  setTickMs(ms: number): void {
    if (ms !== this.tickMs) {
      this.tickMs = ms;
      this.offset = NaN;
    }
  }

  /** Freeze/unfreeze the render clock (local pause). */
  setPaused(paused: boolean, now: number): void {
    if (paused) this.frozenTick = this.renderTick(now);
    else {
      this.frozenTick = NaN;
      this.offset = NaN;
    }
  }

  get newestTick(): number {
    return this.count ? this.frames[this.head].tick : -1;
  }

  /** Record a snapshot's positions (units and/or projectiles; ids must not collide within one timeline). */
  push(tick: number, recvTime: number, items: readonly Positioned[]): void {
    if (this.count && tick <= this.frames[this.head].tick) {
      // Duplicate/out-of-order: overwrite the newest frame's positions only if same tick.
      if (tick < this.frames[this.head].tick) return;
      this.fill(this.frames[this.head], items);
      return;
    }
    const prevTick = this.count ? this.frames[this.head].tick : -1;
    this.head = (this.head + 1) % RING;
    this.count = Math.min(RING, this.count + 1);
    const f = this.frames[this.head];
    f.tick = tick;
    this.fill(f, items);

    const sample = recvTime - tick * this.tickMs;
    const resync = Number.isNaN(this.offset) || recvTime - this.lastRecv > RESYNC_MS + this.delayMs;
    if (this.adaptive && !resync && prevTick >= 0) this.adapt(sample - this.offset, tick - prevTick);
    if (resync) this.offset = sample;
    else if (sample < this.offset) this.offset = sample;
    else this.offset += (sample - this.offset) * 0.05; // adapt slowly to added latency
    this.lastRecv = recvTime;
  }

  /** Nudge delayMs toward snapshot interval + 2 × jitter (+ a small margin), within [INTERP_DELAY_MS, max]. */
  private adapt(late: number, gap: number): void {
    this.jitterMs += (Math.max(0, late) - this.jitterMs) * 0.1;
    if (gap > 0 && gap < 40) this.gapTicks += (gap - this.gapTicks) * 0.2;
    const interval = this.gapTicks * this.tickMs;
    const hi = Math.max(this.maxDelayMs, interval + 50);
    const target = Math.min(hi, Math.max(INTERP_DELAY_MS, interval + 2 * this.jitterMs + 10));
    const d = target - this.delayMs;
    this.delayMs += d > ADAPT_STEP_MS ? ADAPT_STEP_MS : d < -ADAPT_STEP_MS ? -ADAPT_STEP_MS : d;
  }

  private fill(f: Frame, items: readonly Positioned[]): void {
    f.ids.clear();
    if (f.pos.length < items.length * 2) f.pos = new Int32Array(Math.max(items.length * 2, f.pos.length * 2));
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      f.ids.set(it.id, i);
      f.pos[i * 2] = it.x;
      f.pos[i * 2 + 1] = it.y;
    }
    f.n = items.length;
  }

  /** Fractional sim tick to render at `now`, clamped to the buffered range. */
  renderTick(now: number): number {
    if (!this.count) return 0;
    if (!Number.isNaN(this.frozenTick)) return this.frozenTick;
    const newest = this.frames[this.head].tick;
    if (Number.isNaN(this.offset)) return newest;
    const oldest = this.frames[(this.head - this.count + 1 + RING) % RING].tick;
    const t = (now - this.offset - this.delayMs) / this.tickMs;
    return t < oldest ? oldest : t > newest ? newest : t;
  }

  /**
   * Position of entity `id` at fractional tick `rt`, in whole native px, written to `out`.
   * Returns false if the entity isn't in the buffer.
   */
  sample(id: number, rt: number, out: { x: number; y: number }): boolean {
    if (!this.count) return false;
    // Walk back from the newest frame to find a.tick <= rt <= b.tick.
    let b = this.frames[this.head];
    let bi = b.ids.get(id);
    for (let k = 1; k < this.count; k++) {
      const a = this.frames[(this.head - k + RING) % RING];
      if (a.tick <= rt) {
        const ai = a.ids.get(id);
        if (bi === undefined) {
          if (ai === undefined) return false;
          // Left/died between a and b: hold the last known position.
          out.x = Math.round(a.pos[ai * 2] / SUB_PER_PX);
          out.y = Math.round(a.pos[ai * 2 + 1] / SUB_PER_PX);
          return true;
        }
        const bx = b.pos[bi * 2];
        const by = b.pos[bi * 2 + 1];
        if (ai === undefined || b.tick === a.tick) {
          out.x = Math.round(bx / SUB_PER_PX);
          out.y = Math.round(by / SUB_PER_PX);
          return true;
        }
        const ax = a.pos[ai * 2];
        const ay = a.pos[ai * 2 + 1];
        const t = (rt - a.tick) / (b.tick - a.tick);
        if (Math.abs(bx - ax) + Math.abs(by - ay) > TELEPORT_SUB * (b.tick - a.tick)) {
          const src = t < 0.5 ? a : b;
          const si = t < 0.5 ? ai : bi;
          out.x = Math.round(src.pos[si * 2] / SUB_PER_PX);
          out.y = Math.round(src.pos[si * 2 + 1] / SUB_PER_PX);
          return true;
        }
        out.x = lerpPx(ax, bx, t);
        out.y = lerpPx(ay, by, t);
        return true;
      }
      b = a;
      bi = a.ids.get(id);
    }
    // rt is at or before the oldest frame: use the oldest known position.
    if (bi === undefined) return false;
    out.x = Math.round(b.pos[bi * 2] / SUB_PER_PX);
    out.y = Math.round(b.pos[bi * 2 + 1] / SUB_PER_PX);
    return true;
  }

  clear(): void {
    this.count = 0;
    this.head = -1;
    this.offset = NaN;
    this.frozenTick = NaN;
  }
}
