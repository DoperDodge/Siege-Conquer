// Match snapshots for server persistence (§22.4, §22.5, docs/PROTOCOL.md §8).
//
// A snapshot holds the whole World (its caches included, so pathfinding and the other incremental state
// continue exactly), every server bot and the match core's own state (viewers, chat, alerts). They are
// serialized in ONE v8.serialize call so shared references survive: bots keep references to world units,
// and the restored bots must point at the restored units.
//
// v8 serialization keeps plain objects, arrays, Maps, Sets, Dates and typed arrays, but drops class
// prototypes. Before serializing, the graph is walked once: every class instance must be of a registered
// class (an unknown class or a function throws, with its path, instead of restoring wrongly later). The
// instances are serialized alongside the snapshot, so restore just puts their prototypes back.
//
// Between snapshots, the log of human and presence commands is stored in small batches.
import { deserialize, serialize } from 'node:v8';
import { gunzipSync, gzip as gzipCb, constants as zlibConstants } from 'node:zlib';
import { promisify } from 'node:util';
import type { Command } from '@fallpoint/shared';
import { Bot } from '@fallpoint/shared/ai/bot';
import { Rng } from '@fallpoint/shared/math/prng';
import { MinHeap } from '@fallpoint/shared/sim/nav/heap';
import type { World } from '@fallpoint/shared/sim/types';
import { WORLD_FORMAT } from '@fallpoint/shared/sim/world';

const gzip = promisify(gzipCb);

/** Version of the snapshot container (bump when MatchSnapshot's own shape or a Bot's fields change). */
export const SNAPSHOT_FORMAT = 3;

/** Classes whose instances may appear in a snapshot graph. Add new sim/bot classes here. */
const CLASSES: Record<string, { prototype: object }> = { Rng, MinHeap, Bot };
const PROTO_NAMES = new Map<object, string>(Object.entries(CLASSES).map(([name, c]) => [c.prototype, name]));

export interface MatchSnapshot<Extra = unknown> {
  format: number;
  /** WORLD_FORMAT of the build that saved it. */
  worldFormat: number;
  matchId: string;
  /** world.tick at save time: the command log replays entries from this tick on. */
  tick: number;
  /** Wall-clock ms at save time (diagnostics). */
  savedAt: number;
  world: World;
  bots: Bot[];
  extra: Extra;
}

interface Packed<Extra> {
  snap: MatchSnapshot<Extra>;
  /** Every class instance in `snap`, with its class name (restore sets their prototypes back). */
  instances: object[];
  classes: string[];
}

export class SnapshotError extends Error {}

/** Walk the graph and collect class instances; throws on functions and unregistered classes. */
function collectInstances(root: unknown): { instances: object[]; classes: string[] } {
  const instances: object[] = [];
  const classes: string[] = [];
  const seen = new Set<object>();
  const path: (string | number)[] = [];
  const where = () => path.join('.');

  const visit = (v: unknown): void => {
    if (typeof v === 'function') throw new SnapshotError(`Function in match snapshot at ${where()}`);
    if (typeof v !== 'object' || v === null) return;
    if (seen.has(v)) return;
    seen.add(v);
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer || v instanceof Date) return;
    const proto = Object.getPrototypeOf(v) as object | null;
    if (proto === Array.prototype) {
      const a = v as unknown[];
      for (let i = 0; i < a.length; i++) {
        path.push(i);
        visit(a[i]);
        path.pop();
      }
      return;
    }
    if (proto === Map.prototype) {
      let i = 0;
      for (const [k, val] of v as Map<unknown, unknown>) {
        path.push(`<map ${typeof k === 'object' ? `#${i}` : String(k)}>`);
        visit(k);
        visit(val);
        path.pop();
        i++;
      }
      return;
    }
    if (proto === Set.prototype) {
      let i = 0;
      for (const val of v as Set<unknown>) {
        path.push(`<set #${i++}>`);
        visit(val);
        path.pop();
      }
      return;
    }
    if (proto !== Object.prototype && proto !== null) {
      const name = PROTO_NAMES.get(proto);
      if (!name) {
        const ctor = (proto as { constructor?: { name?: string } }).constructor?.name ?? '?';
        throw new SnapshotError(`Unregistered class ${ctor} in match snapshot at ${where()} (add it to persistence.ts CLASSES)`);
      }
      instances.push(v);
      classes.push(name);
    }
    for (const k of Object.keys(v)) {
      path.push(k);
      visit((v as Record<string, unknown>)[k]);
      path.pop();
    }
  };

  visit(root);
  return { instances, classes };
}

/**
 * Serialize a match synchronously (the sim must not step meanwhile). Bots are detached from their
 * command sink for the duration and rebound with `rebind` afterwards.
 */
export function serializeMatch<Extra>(snap: MatchSnapshot<Extra>, rebind: (bot: Bot) => void): Uint8Array {
  for (const b of snap.bots) b.rebind(null);
  try {
    const { instances, classes } = collectInstances(snap);
    const packed: Packed<Extra> = { snap, instances, classes };
    return serialize(packed);
  } finally {
    for (const b of snap.bots) rebind(b);
  }
}

/** Compress a serialized match (zlib's thread pool; doesn't block the match loop). */
export async function compressMatch(raw: Uint8Array): Promise<Uint8Array> {
  return gzip(raw, { level: 3, memLevel: 9, strategy: zlibConstants.Z_DEFAULT_STRATEGY });
}

/** Decompress, deserialize and rehydrate a snapshot. Throws SnapshotError for unusable data. */
export function restoreMatch<Extra>(blob: Uint8Array): MatchSnapshot<Extra> {
  let packed: Packed<Extra>;
  try {
    packed = deserialize(gunzipSync(blob)) as Packed<Extra>;
  } catch (e) {
    throw new SnapshotError(`Corrupt match snapshot: ${(e as Error).message}`);
  }
  const snap = packed?.snap;
  if (!snap || typeof snap !== 'object' || !Array.isArray(packed.instances) || !Array.isArray(packed.classes)) {
    throw new SnapshotError('Corrupt match snapshot: missing fields');
  }
  if (snap.format !== SNAPSHOT_FORMAT) throw new SnapshotError(`Snapshot format ${snap.format} ≠ ${SNAPSHOT_FORMAT}`);
  if (snap.worldFormat !== WORLD_FORMAT) throw new SnapshotError(`World format ${snap.worldFormat} ≠ ${WORLD_FORMAT}`);
  for (let i = 0; i < packed.instances.length; i++) {
    const cls = CLASSES[packed.classes[i]];
    if (!cls) throw new SnapshotError(`Unknown class in snapshot: ${packed.classes[i]}`);
    Object.setPrototypeOf(packed.instances[i], cls.prototype);
  }
  return snap;
}

/** One logged command: applied in the step that starts at `tick` (world.tick before the step). */
export type LogEntry = [tick: number, pid: number, cmd: Command];

/** A flushed slice of the command log: every entry with tick < `to`; all ticks before `to` have run. */
export interface LogBatch {
  to: number;
  e: LogEntry[];
}

export function encodeLogBatch(b: LogBatch): Uint8Array {
  return serialize(b);
}

export function decodeLogBatch(bytes: Uint8Array): LogBatch {
  return deserialize(bytes) as LogBatch;
}

/** Build the snapshot header around a world, its bots and the core's extra state. */
export function makeSnapshot<Extra>(matchId: string, world: World, bots: Bot[], extra: Extra, savedAt: number): MatchSnapshot<Extra> {
  return { format: SNAPSHOT_FORMAT, worldFormat: WORLD_FORMAT, matchId, tick: world.tick, savedAt, world, bots, extra };
}
