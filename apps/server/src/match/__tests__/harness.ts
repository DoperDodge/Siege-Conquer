// Test harness: a MatchCore with human seats played by local bots whose commands travel like a client's (CMD
// frame → decode → sanitize → core), and a sink that decodes every frame each seat receives.
import { SUB_PER_TILE, type Command, type MatchInit } from '@fallpoint/shared';
import { Bot } from '@fallpoint/shared/ai/bot';
import { decodeCommands, encodeCommands, MSG } from '@fallpoint/shared/net/protocol';
import { decodeMatchInit, type MatchInitPayload } from '@fallpoint/shared/net/matchinit';
import { sanitizeCommand } from '@fallpoint/shared/net/sanitize';
import { SnapshotDecoder } from '@fallpoint/shared/net/snapshot';
import type { ViewSnapshot } from '@fallpoint/shared/net/view';
import { defaultSettings } from '@fallpoint/shared/sim/settings';
import { tileVisible } from '@fallpoint/shared/sim/visibility';
import type { World } from '@fallpoint/shared/sim/types';
import { MatchCore, type CoreSink } from '../core';

export function humanMatchInit(seed: number, opts: { mapId?: string; graceSec?: number; drop?: boolean } = {}): MatchInit {
  const mapId = opts.mapId ?? 'scrapyard_bowl';
  return {
    seed,
    mapId,
    settings: defaultSettings({ skipDrop: !opts.drop, mapId, maxPlayers: 4, graceSec: opts.graceSec ?? 30 }),
    players: [
      { id: 0, name: 'Ann', faction: 'bulwark', team: 0, color: 0 },
      { id: 1, name: 'Bo', faction: 'voltwrights', team: 1, color: 1 },
      { id: 2, name: 'Cy (AI)', faction: 'plunder', team: 2, color: 2, isBot: true, botLevel: 'hard' },
      { id: 3, name: 'Di (AI)', faction: 'brood', team: 3, color: 3, isBot: true, botLevel: 'brutal' },
    ],
  };
}

export interface Seat {
  pid: number;
  conn: number;
  /** Plays the seat (its commands go through the wire path). */
  bot: Bot;
  pending: Command[];
  seq: number;
  decoder: SnapshotDecoder;
  init: MatchInitPayload | null;
  view: ViewSnapshot | null;
  attached: boolean;
  frames: number;
  bytes: number;
  fullSyncs: number;
  lastAck: number;
}

export type FrameCheck = (seat: Seat, kind: 'init' | 'full' | 'delta', world: World) => void;

export class Harness {
  readonly seats: Seat[] = [];
  core!: MatchCore;
  private nextConn = 1;
  rejected = 0;

  constructor(private readonly check: FrameCheck = () => {}) {}

  /** The sink: decodes each frame for its seat right away (the world is still at the frame's tick). */
  readonly sink: CoreSink = {
    frame: (conn, bytes) => {
      const seat = this.seats.find((s) => s.conn === conn && s.attached);
      if (!seat) throw new Error(`Frame for unknown connection ${conn}`);
      seat.frames++;
      seat.bytes += bytes.length;
      if (bytes[0] === MSG.MATCH_INIT) {
        seat.init = decodeMatchInit(bytes);
        seat.decoder = new SnapshotDecoder();
        this.check(seat, 'init', this.core.world);
        return;
      }
      const { view, ack, full } = seat.decoder.decode(bytes);
      if (full) seat.fullSyncs++;
      seat.view = view;
      seat.lastAck = ack;
      this.check(seat, full ? 'full' : 'delta', this.core.world);
    },
  };

  start(init: MatchInit, humans: number[]): this {
    this.core = MatchCore.create({ matchId: 'test-match', init, humans }, this.sink);
    for (const pid of humans) {
      const seat: Seat = {
        pid,
        conn: 0,
        bot: undefined as unknown as Bot,
        pending: [],
        seq: 1,
        decoder: new SnapshotDecoder(),
        init: null,
        view: null,
        attached: false,
        frames: 0,
        bytes: 0,
        fullSyncs: 0,
        lastAck: 0,
      };
      seat.bot = new Bot(this.core.world, pid, (c) => seat.pending.push(c));
      this.seats.push(seat);
    }
    return this;
  }

  attach(pid: number): Seat {
    const seat = this.seats.find((s) => s.pid === pid)!;
    seat.conn = this.nextConn++;
    seat.attached = true;
    seat.seq = 1;
    this.core.attach(seat.conn, pid);
    return seat;
  }

  detach(pid: number): void {
    const seat = this.seats.find((s) => s.pid === pid)!;
    if (!seat.attached) return;
    this.core.detach(seat.conn);
    seat.attached = false;
  }

  /** One tick: attached seats think and send their commands over the wire path, then the core steps. */
  step(): void {
    const w = this.core.world;
    for (const seat of this.seats) {
      if (!seat.attached) continue;
      seat.bot.tick(w);
      if (!seat.pending.length) continue;
      const cmds = seat.pending.splice(0);
      for (let i = 0; i < cmds.length; i += 32) {
        const chunk = cmds.slice(i, i + 32);
        const frame = encodeCommands(seat.seq, chunk);
        const decoded = decodeCommands(frame, 32);
        const clean: Command[] = [];
        for (const raw of decoded.cmds) {
          const c = sanitizeCommand(raw);
          if (c) clean.push(c);
          else this.rejected++;
        }
        this.core.commands(seat.conn, decoded.seq, clean);
        seat.seq += chunk.length;
      }
    }
    this.core.step();
  }
}

/** Tile of a sub-unit position, or −1 outside the map. */
export function tileAt(world: World, x: number, y: number): number {
  const tx = Math.floor(x / SUB_PER_TILE);
  const ty = Math.floor(y / SUB_PER_TILE);
  if (tx < 0 || ty < 0 || tx >= world.map.width || ty >= world.map.height) return -1;
  return ty * world.map.width + tx;
}

export function subVisibleTo(world: World, team: number, x: number, y: number): boolean {
  const t = tileAt(world, x, y);
  return t >= 0 && tileVisible(world, team, t);
}

/** Path of the first structural difference between two graphs (null when equal). Prototypes are ignored. */
export function firstDifference(a: unknown, b: unknown, path = 'world', seen = new Set<unknown>()): string | null {
  if (Object.is(a, b)) return null;
  if (typeof a !== typeof b || typeof a !== 'object' || a === null || b === null) return `${path}: ${String(a)} ≠ ${String(b)}`;
  if (seen.has(a)) return null;
  seen.add(a);
  if (ArrayBuffer.isView(a)) {
    const x = a as unknown as ArrayLike<number>;
    const y = b as unknown as ArrayLike<number>;
    if (x.length !== y.length) return `${path}: length ${x.length} ≠ ${y.length}`;
    for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return `${path}[${i}]: ${x[i]} ≠ ${y[i]}`;
    return null;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map)) return `${path}: Map vs non-Map`;
    if (a.size !== b.size) return `${path}: size ${a.size} ≠ ${b.size}`;
    const ka = [...a.keys()];
    const kb = [...b.keys()];
    for (let i = 0; i < ka.length; i++) {
      if (!Object.is(ka[i], kb[i])) return `${path}: key #${i} ${String(ka[i])} ≠ ${String(kb[i])}`;
      const d = firstDifference(a.get(ka[i]), b.get(kb[i]), `${path}<${String(ka[i])}>`, seen);
      if (d) return d;
    }
    return null;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set)) return `${path}: Set vs non-Set`;
    return firstDifference([...a], [...b], `${path}<set>`, seen);
  }
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.join() !== kb.join()) return `${path}: keys [${ka.join()}] ≠ [${kb.join()}]`;
  for (const k of ka) {
    const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, seen);
    if (d) return d;
  }
  return null;
}
