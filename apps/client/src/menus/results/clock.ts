// The moment of the match that the post-match screen shows (§3.3, D-CLIENT-36). One clock for all of it: the conquest
// timelapse plays it, and the graph's crosshair and the scoreboard's last column follow, so the whole screen tells the
// same moment. Pointing at the graph shows another moment for as long as the pointer stays there. At its end nothing in
// particular is picked out and the match is shown as a whole (the last map, everyone's peaks). Pure.

/** Steps of the arrow keys (s): one sample of the graphs, or a minute with Shift. */
export const NUDGE = { step: 10, far: 60 } as const;
/** A frame longer than this (a tab in the background) doesn't skip ahead. */
const MAX_FRAME = 100;

export class MatchClock {
  private t: number;
  private peek: number | null = null;
  private running = false;
  private touched = false;
  private readonly subs = new Set<() => void>();
  /** The first moment to go to: the graphs' first sample. Anything before it is only the timelapse's opening. */
  readonly first: number;

  /**
   * `from`..`to`: the seconds since touchdown it plays, the opening included. `length`: how long that takes (s).
   * `stops`: the moments the graphs have values for, in order.
   */
  constructor(
    readonly from: number,
    readonly to: number,
    readonly length: number,
    readonly stops: readonly number[],
  ) {
    this.t = to;
    this.first = Math.min(to, Math.max(from, stops[0] ?? 0));
  }

  /** The moment on screen. */
  get now(): number {
    return this.peek ?? this.t;
  }
  /** The match is shown as a whole: no moment is picked out. */
  get whole(): boolean {
    return this.now >= this.to;
  }
  get playing(): boolean {
    return this.running;
  }
  /** Nobody has touched it yet, so the timelapse may start by itself. */
  get fresh(): boolean {
    return !this.touched;
  }
  /** Which of the graphs' samples is nearest to the moment on screen; −1 for the match as a whole. */
  get stop(): number {
    if (this.whole) return -1;
    let best = -1;
    let d = Infinity;
    this.stops.forEach((s, k) => {
      const e = Math.abs(s - this.now);
      if (e < d) {
        d = e;
        best = k;
      }
    });
    return best;
  }

  on = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };

  /** Play on, or everything from the opening when it is at either end. */
  play(): void {
    if (this.to <= this.from || this.length <= 0) return;
    this.touched = true;
    this.peek = null;
    if (this.t >= this.to || this.t === this.first) this.t = this.from;
    this.running = true;
    this.fire();
  }

  pause(): void {
    this.touched = true;
    this.running = false;
    this.fire();
  }

  toggle(): void {
    if (this.running) this.pause();
    else this.play();
  }

  /** Go to a moment and stay there. */
  seek(t: number): void {
    this.touched = true;
    this.running = false;
    this.peek = null;
    this.t = Math.max(this.first, Math.min(this.to, t));
    this.fire();
  }

  /** Step from the moment on screen, along the graphs' samples. */
  nudge(d: number): void {
    const t = this.now;
    // From between two samples the first step only goes to the next one.
    this.seek((d < 0 ? Math.ceil((t + d) / NUDGE.step) : Math.floor((t + d) / NUDGE.step)) * NUDGE.step);
  }

  /** Look at a moment without going there: playback waits. Null = look away again. */
  point(t: number | null): void {
    const next = t === null ? null : Math.max(this.first, Math.min(this.to, t));
    if (next === this.peek) return;
    this.peek = next;
    this.fire();
  }

  /** A frame of the playback, `ms` after the last one. */
  advance(ms: number): void {
    if (!this.running || this.peek !== null) return;
    this.t += (Math.min(ms, MAX_FRAME) / 1000) * ((this.to - this.from) / this.length);
    if (this.t >= this.to) {
      this.t = this.to;
      this.running = false;
    }
    this.fire();
  }

  private fire(): void {
    for (const fn of [...this.subs]) fn();
  }
}
