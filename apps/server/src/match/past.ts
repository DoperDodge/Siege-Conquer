// A saved match that runs on from its snapshot with the logged commands. A restore does that once (core.ts); PastMatch does
// it to show players who are out the match as it was the lobby's spectator delay ago (§13.10, §14.2, D-NET-25).
//
// A snapshot plus the log gives exactly the same match, which is what a restore relies on too. So nothing about what each
// player saw has to be recorded: the last few snapshots and the log since the oldest are kept, and when somebody looks, a
// second sim starts from the newest snapshot that is old enough, catches up, and then steps along behind the live one.
import { TICK_RATE, type SimEvent } from '@fallpoint/shared';
import { attachBotInstances, type Bot } from '@fallpoint/shared/ai/runner';
import { NET } from '@fallpoint/shared/data/net';
import type { Past } from '@fallpoint/shared/sim/royale/spectate';
import { Sim } from '@fallpoint/shared/sim/sim';
import type { World } from '@fallpoint/shared/sim/types';
import { decodeLogBatch, restoreMatch, type LogBatch, type LogEntry, type MatchSnapshot } from './persistence';

export class Replay {
  readonly sim: Sim;
  readonly bots: Bot[];
  /** Commands still to come, in order. */
  private log: LogEntry[] = [];
  private next = 0;

  constructor(snap: MatchSnapshot) {
    this.sim = Sim.fromWorld(snap.world);
    this.bots = snap.bots;
    attachBotInstances(this.sim, snap.bots);
  }

  get tick(): number {
    return this.sim.world.tick;
  }

  /** The next batch of the log. Entries from before the snapshot are in it already. */
  feed(batch: LogBatch): void {
    if (this.next > 256) {
      this.log = this.log.slice(this.next);
      this.next = 0;
    }
    for (const e of batch.e) if (e[0] >= this.tick) this.log.push(e);
  }

  /** One tick with the commands that were applied in it. */
  step(): SimEvent[] {
    const t = this.tick;
    for (; this.next < this.log.length && this.log[this.next][0] <= t; this.next++) {
      const [at, pid, cmd] = this.log[this.next];
      if (at === t) this.sim.command(pid, cmd);
    }
    return this.sim.step();
  }
}

export class PastMatch implements Past {
  /** Snapshots, oldest first. All but the first are younger than the delay. */
  private keys: { tick: number; blob: Uint8Array }[] = [];
  /** The log since the first of them, encoded as it is stored. */
  private log: { to: number; bytes: Uint8Array }[] = [];
  private run: Replay | null = null;
  private unused = 0;
  private level = false;

  /** `behind`: the delay in ticks. */
  constructor(readonly behind: number) {}

  /** The match `behind` ticks ago; null while nobody looks and until the copy has caught up. */
  get world(): World | null {
    return this.run && this.level ? this.run.sim.world : null;
  }

  /** Can somebody look back from `tick`? Not right after a restore: there is no older snapshot. */
  reaches(tick: number): boolean {
    return this.keys.length > 0 && this.keys[0].tick <= tick - this.behind;
  }

  /** A snapshot (persistence.ts), in tick order. The log up to its tick must have been added. */
  keep(tick: number, blob: Uint8Array): void {
    this.keys.push({ tick, blob: new Uint8Array(blob) });
    while (this.keys.length > 1 && this.keys[1].tick <= tick - this.behind) this.keys.shift();
    const from = this.keys[0].tick;
    this.log = this.log.filter((b) => b.to > from);
  }

  /** An encoded log batch, in order. */
  add(bytes: Uint8Array, to: number): void {
    this.log.push({ to, bytes: new Uint8Array(bytes) });
    this.run?.feed(decodeLogBatch(bytes));
  }

  /** After every tick of the live match, which is at `tick` now. `wanted`: somebody is looking, or about to. */
  follow(tick: number, wanted: boolean): void {
    this.unused = wanted ? 0 : this.unused + 1;
    if (this.unused > NET.pastKeepSec * TICK_RATE) this.run = null;
    const target = tick - this.behind;
    if (this.run) {
      for (let i = 0; i <= NET.pastCatchUpTicks && this.run.tick < target; i++) this.run.step();
      this.level = this.run.tick === target;
    } else if (wanted) {
      const key = this.keys.filter((k) => k.tick <= target).at(-1);
      if (!key) return;
      this.run = new Replay(restoreMatch(key.blob));
      this.level = false;
      for (const b of this.log) if (b.to > key.tick) this.run.feed(decodeLogBatch(b.bytes));
    }
  }

  /** The match is over: nobody looks back any more. */
  close(): void {
    this.keys = [];
    this.log = [];
    this.run = null;
  }
}
