// Snapshot delta codec (§21.5, §22.2, docs/PROTOCOL.md §5).
//
// One SnapshotEncoder per connection on the server and one SnapshotDecoder per connection on the
// client. Each frame is diffed against the previous view sent on the same connection: WebSockets
// are reliable and ordered, so no acked baselines are needed (D-NET-2). FULL_SYNC is a frame against an
// empty baseline that also resets the string table. Decoding a frame against the client's previous
// decoded view reproduces the server's ViewSnapshot exactly (−0 in integer fields arrives as 0).
//
// Decoded views are immutable: unchanged records and nested values are shared with the previous view.

import { MSG } from './protocol';
import { DEFAULT_LIMITS, StringTable, deepEqual, readDelta, readValue, writeDelta, writeValue } from './values';
import { Reader, WireError, Writer } from './wire';
import type { ViewSnapshot } from './view';

type Rec = Record<string, unknown> & { id: number };

const N = 0; // integer, varint difference
const X = 1; // bitfield, xor
const B = 2; // boolean, a set mask bit flips it
const S = 3; // string or null
const V = 4; // any value

interface Schema {
  keys: string[];
  kinds: number[];
  defaults: Record<string, unknown>;
}

function schema(fields: [string, number][], defaults: Record<string, unknown>): Schema {
  if (fields.length > 31) throw new Error('Too many fields for a 31-bit mask');
  return { keys: fields.map((f) => f[0]), kinds: fields.map((f) => f[1]), defaults };
}

// Field order puts the fields that change most often in the low bits (one-byte masks).
const UNIT = schema(
  [['x', N], ['y', N], ['facing', N], ['turret', N], ['flags', X], ['hp', N], ['target', N], ['status', X], ['beam', N], ['mineTile', N], ['orderX', N], ['orderY', N], ['order', S], ['queued', N], ['cargo', V], ['rank', N], ['maxHp', N], ['owner', N], ['def', S], ['inside', N], ['cast', V], ['charge', N]],
  { id: 0, owner: 0, def: '', x: 0, y: 0, facing: 0, turret: 0, hp: 0, maxHp: 0, rank: 0, flags: 0, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0, cast: null, charge: -1 },
);
const STRUCTURE = schema(
  [['hp', N], ['progress', N], ['flags', X], ['target', N], ['shield', N], ['capture', N], ['satisfaction', N], ['state', S], ['links', V], ['gridId', N], ['rallyX', N], ['rallyY', N], ['rallyTarget', N], ['maxHp', N], ['owner', N], ['def', S], ['tx', N], ['ty', N], ['w', N], ['h', N], ['rot', N], ['site', S], ['priority', N], ['targeting', S], ['holder', N], ['men', N]],
  { id: 0, owner: 0, def: '', tx: 0, ty: 0, w: 0, h: 0, rot: 0, state: 'active', progress: 0, hp: 0, maxHp: 0, flags: 0, target: 0, shield: 0, capture: 0, site: null, links: [], gridId: -1, satisfaction: -1, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest', holder: -1, men: 0 },
);
const GHOST = schema(
  [['hp', N], ['seenTick', N], ['stale', B], ['state', S], ['maxHp', N], ['owner', N], ['def', S], ['tx', N], ['ty', N], ['w', N], ['h', N]],
  { id: 0, def: '', owner: 0, tx: 0, ty: 0, w: 0, h: 0, hp: 0, maxHp: 0, state: 'active', seenTick: 0, stale: false },
);
const PROJECTILE = schema(
  [['x', N], ['y', N], ['arcH', N], ['dir', N], ['owner', N], ['weapon', S]],
  { id: 0, owner: 0, weapon: '', x: 0, y: 0, dir: 0, arcH: 0 },
);
const PICKUP = schema(
  [['claim', N], ['x', N], ['y', N], ['beacon', B], ['relic', B], ['landTick', N], ['kind', S]],
  { id: 0, kind: '', x: 0, y: 0, beacon: false, relic: false, claim: 0, landTick: 0 },
);
const PLAYER = schema([['alive', B], ['placement', N], ['connected', B], ['wanted', B]], { id: 0, alive: false, placement: 0, connected: false, wanted: false });
const HEADER = schema(
  [['tick', N], ['matchSec', N], ['phase', S], ['night', B], ['fogVersion', N], ['winnerTeam', N], ['touchdownTick', N], ['graceEndTick', N], ['exposure', B]],
  { tick: 0, phase: '', matchSec: 0, touchdownTick: 0, graceEndTick: 0, night: false, winnerTeam: -1, fogVersion: 0, exposure: false },
);

const LISTS: [keyof ViewSnapshot & string, Schema][] = [
  ['players', PLAYER],
  ['units', UNIT],
  ['structures', STRUCTURE],
  ['ghosts', GHOST],
  ['projectiles', PROJECTILE],
  ['pickups', PICKUP],
];

const SEC_FOG = 1;
const SEC_PATCHES = 2;
const SEC_BUILDABLE = 4;
const SEC_SEVERED = 8;

const YOU_SAME = 0;
const YOU_DELTA = 1;
const YOU_FULL = 2;

/** Strings interned per snapshot stream (def ids, enum values, keys). */
export const SNAPSHOT_TABLE_CAP = 8192;
/** Largest byte array a frame may carry (a 2048² map). */
const MAX_BYTES = 1 << 22;

// ------------------------------------------------------------------------------------------ records
function fieldEqual(kind: number, a: unknown, b: unknown): boolean {
  return kind === V ? deepEqual(a, b) : a === b;
}

function recordMask(s: Schema, prev: Record<string, unknown>, cur: Record<string, unknown>): number {
  let mask = 0;
  for (let i = 0; i < s.keys.length; i++) {
    const k = s.keys[i];
    if (!fieldEqual(s.kinds[i], prev[k], cur[k])) mask |= 1 << i;
  }
  return mask;
}

function writeFields(w: Writer, s: Schema, mask: number, prev: Record<string, unknown>, cur: Record<string, unknown>, table: StringTable): void {
  w.varuint(mask >>> 0);
  for (let i = 0; i < s.keys.length; i++) {
    if (!(mask & (1 << i))) continue;
    const k = s.keys[i];
    const v = cur[k];
    switch (s.kinds[i]) {
      case N:
        w.varint((v as number) - (prev[k] as number));
        break;
      case X: {
        const a = prev[k] as number;
        const b = v as number;
        if (!(b >= 0 && b < 0x80000000) || !(a >= 0 && a < 0x80000000)) throw new WireError(`Bitfield ${k} out of range: ${b}`);
        w.varuint((a ^ b) >>> 0);
        break;
      }
      case B:
        break;
      case S:
        if (v !== null && typeof v !== 'string') throw new WireError(`Field ${k} must be a string or null`);
        writeValue(w, v, table);
        break;
      default:
        writeValue(w, v, table);
    }
  }
}

function readFields(r: Reader, s: Schema, base: Record<string, unknown>, id: number | undefined, table: StringTable): Rec {
  const out: Record<string, unknown> = { ...base };
  if (id !== undefined) out.id = id;
  const mask = r.varuint();
  if (mask >= 2 ** s.keys.length) throw new WireError('Bad field mask');
  for (let i = 0; i < s.keys.length; i++) {
    if (!(mask & (1 << i))) continue;
    const k = s.keys[i];
    switch (s.kinds[i]) {
      case N: {
        const v = (base[k] as number) + r.varint();
        if (!Number.isSafeInteger(v)) throw new WireError(`Field ${k} out of range`);
        out[k] = v;
        break;
      }
      case X:
        out[k] = ((base[k] as number) ^ r.varuint()) >>> 0;
        break;
      case B:
        out[k] = !base[k];
        break;
      case S: {
        const v = readValue(r, table, DEFAULT_LIMITS);
        if (v !== null && typeof v !== 'string') throw new WireError(`Field ${k} must be a string or null`);
        out[k] = v;
        break;
      }
      default:
        out[k] = readValue(r, table, DEFAULT_LIMITS);
    }
  }
  return out as Rec;
}

// ------------------------------------------------------------------------------------------ lists
function isAscending(list: Rec[]): boolean {
  for (let i = 1; i < list.length; i++) if (list[i].id <= list[i - 1].id) return false;
  return true;
}

function writeList(w: Writer, s: Schema, prevList: Rec[], cur: Rec[], table: StringTable): void {
  const prev = new Map<number, Rec>();
  for (const e of prevList) prev.set(e.id, e);
  const seen = new Set<number>();
  const masks = new Int32Array(cur.length);
  let enters = 0;
  let updates = 0;
  for (let i = 0; i < cur.length; i++) {
    const e = cur[i];
    if (!Number.isSafeInteger(e.id) || e.id < 0) throw new WireError(`Bad entity id ${e.id}`);
    if (seen.has(e.id)) throw new WireError(`Duplicate entity id ${e.id}`);
    seen.add(e.id);
    const p = prev.get(e.id);
    if (!p) {
      masks[i] = recordMask(s, s.defaults, e);
      enters++;
    } else if (p !== e) {
      masks[i] = recordMask(s, p, e);
      if (masks[i]) updates++;
    }
  }
  // leaves
  let leaves = 0;
  for (const id of prev.keys()) if (!seen.has(id)) leaves++;
  w.varuint(leaves);
  let last = 0;
  for (const id of prev.keys()) {
    if (seen.has(id)) continue;
    w.varint(id - last);
    last = id;
  }
  // enters
  w.varuint(enters);
  last = 0;
  for (let i = 0; i < cur.length; i++) {
    const e = cur[i];
    if (prev.has(e.id)) continue;
    w.varint(e.id - last);
    last = e.id;
    writeFields(w, s, masks[i], s.defaults, e, table);
  }
  // updates
  w.varuint(updates);
  last = 0;
  for (let i = 0; i < cur.length; i++) {
    const e = cur[i];
    const p = prev.get(e.id);
    if (!p || !masks[i]) continue;
    w.varint(e.id - last);
    last = e.id;
    writeFields(w, s, masks[i], p, e, table);
  }
  // order
  if (isAscending(cur)) w.u8(0);
  else {
    w.u8(1);
    w.varuint(cur.length);
    last = 0;
    for (const e of cur) {
      w.varint(e.id - last);
      last = e.id;
    }
  }
}

function readId(r: Reader, last: number): number {
  const id = last + r.varint();
  if (!Number.isSafeInteger(id) || id < 0) throw new WireError('Bad entity id');
  return id;
}

function readCount(r: Reader): number {
  const n = r.varuint();
  if (n > r.remaining) throw new WireError('Count exceeds frame');
  return n;
}

function readList(r: Reader, s: Schema, prevList: Rec[], table: StringTable): Rec[] {
  const map = new Map<number, Rec>();
  for (const e of prevList) map.set(e.id, e);
  let n = readCount(r);
  let last = 0;
  for (let i = 0; i < n; i++) {
    last = readId(r, last);
    if (!map.delete(last)) throw new WireError(`Leave for unknown entity ${last}`);
  }
  n = readCount(r);
  last = 0;
  for (let i = 0; i < n; i++) {
    last = readId(r, last);
    if (map.has(last)) throw new WireError(`Enter for known entity ${last}`);
    map.set(last, readFields(r, s, s.defaults, last, table));
  }
  n = readCount(r);
  last = 0;
  for (let i = 0; i < n; i++) {
    last = readId(r, last);
    const p = map.get(last);
    if (!p) throw new WireError(`Update for unknown entity ${last}`);
    map.set(last, readFields(r, s, p, undefined, table));
  }
  const order = r.u8();
  if (order === 0) return [...map.values()].sort((a, b) => a.id - b.id);
  if (order !== 1) throw new WireError('Bad list order');
  n = readCount(r);
  if (n !== map.size) throw new WireError('List order size mismatch');
  const out: Rec[] = new Array(n);
  const used = new Set<number>();
  last = 0;
  for (let i = 0; i < n; i++) {
    last = readId(r, last);
    const e = map.get(last);
    if (!e || used.has(last)) throw new WireError(`Bad list order id ${last}`);
    used.add(last);
    out[i] = e;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ byte arrays
/** Gaps of unchanged bytes up to this long are sent inside a run rather than starting a new one. */
const RUN_GAP = 3;

function writeBytesDiff(w: Writer, base: Uint8Array | null, cur: Uint8Array): void {
  const n = cur.length;
  if (n > MAX_BYTES) throw new WireError('Byte array too large');
  const b = base && base.length === n ? base : null;
  const runs: number[] = [];
  let maxVal = 0;
  let i = 0;
  while (i < n) {
    while (i < n && (b ? cur[i] === b[i] : cur[i] === 0)) i++;
    if (i >= n) break;
    const start = i;
    let end = i;
    while (i < n) {
      if (b ? cur[i] !== b[i] : cur[i] !== 0) {
        if (cur[i] > maxVal) maxVal = cur[i];
        end = ++i;
        continue;
      }
      // unchanged byte: look ahead to see whether the run continues within RUN_GAP
      let j = i;
      while (j < n && j - end < RUN_GAP && (b ? cur[j] === b[j] : cur[j] === 0)) j++;
      if (j < n && j - end < RUN_GAP) {
        for (let k = i; k < j; k++) if (cur[k] > maxVal) maxVal = cur[k];
        i = j;
        continue;
      }
      break;
    }
    runs.push(start, end);
    i = end;
  }
  const packed = maxVal <= 3;
  w.varuint(n);
  w.u8(packed ? 1 : 0);
  w.varuint(runs.length / 2);
  let pos = 0;
  for (let k = 0; k < runs.length; k += 2) {
    const start = runs[k];
    const end = runs[k + 1];
    w.varuint(start - pos);
    w.varuint(end - start);
    if (packed) {
      for (let p = start; p < end; p += 4) {
        let byte = 0;
        for (let q = 0; q < 4 && p + q < end; q++) byte |= cur[p + q] << (q * 2);
        w.u8(byte);
      }
    } else w.raw(cur.subarray(start, end));
    pos = end;
  }
}

function readBytesDiff(r: Reader, base: Uint8Array | null): Uint8Array {
  const n = r.varuint();
  if (n > MAX_BYTES) throw new WireError('Byte array too large');
  const out = base && base.length === n ? base.slice() : new Uint8Array(n);
  const mode = r.u8();
  if (mode > 1) throw new WireError('Bad byte diff mode');
  const runs = readCount(r);
  let pos = 0;
  for (let k = 0; k < runs; k++) {
    const start = pos + r.varuint();
    const len = r.varuint();
    const end = start + len;
    if (end > n) throw new WireError('Byte diff run out of range');
    if (mode === 1) {
      const bytes = r.view(Math.ceil(len / 4));
      for (let p = 0; p < len; p++) out[start + p] = (bytes[p >> 2] >> ((p & 3) * 2)) & 3;
    } else out.set(r.view(len), start);
    pos = end;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ private state
/** `you` without the Build Area bitsets, which travel as byte diffs. */
function youCore(you: ViewSnapshot['you']): Record<string, unknown> {
  const core: Record<string, unknown> = { ...you };
  delete core.buildable;
  delete core.severed;
  return core;
}

// ------------------------------------------------------------------------------------------ encoder
export interface EncodedFrame {
  bytes: Uint8Array;
  full: boolean;
}

export class SnapshotEncoder {
  private readonly table = new StringTable(SNAPSHOT_TABLE_CAP);
  private readonly w = new Writer(8192);
  private prev: ViewSnapshot | null = null;
  private prevYou: Record<string, unknown> | null = null;
  private fog: Uint8Array | null = null;
  private buildable: Uint8Array | null = null;
  private severed: Uint8Array | null = null;

  /** True until the next frame (FULL_SYNC) restarts the stream. */
  get needsFull(): boolean {
    return this.prev === null;
  }

  /** Restart the stream: the next frame is a FULL_SYNC. */
  reset(): void {
    this.prev = null;
  }

  /**
   * Encode `view` (built with the same ViewerState as the previous one) for this connection. The first
   * frame, and the first after `reset()` or a failed encode, is a FULL_SYNC: the view must then carry
   * the whole fog and Build Area (see `resyncViewer` in view.ts).
   */
  encode(view: ViewSnapshot, ack: number): EncodedFrame {
    const full = this.prev === null;
    if (full) {
      this.table.reset();
      this.prevYou = null;
      this.fog = null;
      this.buildable = null;
      this.severed = null;
    }
    const prev = this.prev;
    this.prev = null; // a throw below leaves the stream needing a FULL_SYNC
    const w = this.w;
    w.reset();
    w.u8(full ? MSG.FULL_SYNC : MSG.SNAPSHOT);
    w.varuint(ack);
    const head = view as unknown as Record<string, unknown>;
    const prevHead = (prev ?? HEADER.defaults) as Record<string, unknown>;
    writeFields(w, HEADER, recordMask(HEADER, prevHead, head), prevHead, head, this.table);
    let sec = 0;
    if (view.fog) sec |= SEC_FOG;
    if (view.tilePatches) sec |= SEC_PATCHES;
    if (view.you.buildable) sec |= SEC_BUILDABLE;
    if (view.you.severed) sec |= SEC_SEVERED;
    w.u8(sec);
    for (const [key, s] of LISTS) {
      const prevList = prev ? (prev[key] as unknown as Rec[]) : [];
      writeList(w, s, prevList, view[key] as unknown as Rec[], this.table);
    }
    if (view.fog) writeBytesDiff(w, this.fog, view.fog);
    if (view.tilePatches) writeValue(w, view.tilePatches, this.table);
    writeValue(w, view.events, this.table);
    const you = youCore(view.you);
    if (!this.prevYou) {
      w.u8(YOU_FULL);
      writeValue(w, you, this.table);
    } else if (deepEqual(this.prevYou, you)) w.u8(YOU_SAME);
    else {
      w.u8(YOU_DELTA);
      writeDelta(w, this.prevYou, you, this.table);
    }
    if (view.you.buildable) writeBytesDiff(w, this.buildable, view.you.buildable);
    if (view.you.severed) writeBytesDiff(w, this.severed, view.you.severed);
    const bytes = w.finish();
    // commit
    this.prev = view;
    this.prevYou = you;
    if (view.fog) this.fog = view.fog;
    if (view.you.buildable) this.buildable = view.you.buildable;
    if (view.you.severed) this.severed = view.you.severed;
    return { bytes, full };
  }
}

// ------------------------------------------------------------------------------------------ decoder
export interface DecodedFrame {
  view: ViewSnapshot;
  /** Highest command sequence number the server has applied for this connection. */
  ack: number;
  full: boolean;
}

export class SnapshotDecoder {
  private readonly table = new StringTable(SNAPSHOT_TABLE_CAP);
  private prev: ViewSnapshot | null = null;
  private prevYou: Record<string, unknown> | null = null;
  private fog: Uint8Array | null = null;
  private buildable: Uint8Array | null = null;
  private severed: Uint8Array | null = null;

  /** Decode a FULL_SYNC or SNAPSHOT frame. Throws WireError; after a throw, only a FULL_SYNC decodes. */
  decode(frame: Uint8Array): DecodedFrame {
    const r = new Reader(frame);
    const type = r.u8();
    const full = type === MSG.FULL_SYNC;
    if (!full && type !== MSG.SNAPSHOT) throw new WireError(`Not a snapshot frame: ${type}`);
    if (full) {
      this.table.reset();
      this.prev = null;
      this.prevYou = null;
      this.fog = null;
      this.buildable = null;
      this.severed = null;
    } else if (!this.prev) throw new WireError('Delta snapshot without a baseline');
    const prev = this.prev;
    this.prev = null;
    const ack = r.varuint();
    const head = readFields(r, HEADER, (prev ?? HEADER.defaults) as Record<string, unknown>, undefined, this.table);
    const sec = r.u8();
    const view = { ...head } as unknown as ViewSnapshot;
    delete (view as unknown as Record<string, unknown>).id;
    for (const [key, s] of LISTS) {
      const prevList = prev ? (prev[key] as unknown as Rec[]) : [];
      (view as unknown as Record<string, unknown>)[key] = readList(r, s, prevList, this.table);
    }
    let fog: Uint8Array | null = null;
    if (sec & SEC_FOG) fog = readBytesDiff(r, this.fog);
    view.fog = fog;
    view.tilePatches = null;
    if (sec & SEC_PATCHES) {
      const p = readValue(r, this.table, DEFAULT_LIMITS);
      if (!Array.isArray(p) || !p.every((x) => typeof x === 'number')) throw new WireError('Bad tile patches');
      view.tilePatches = p as number[];
    }
    const events = readValue(r, this.table, DEFAULT_LIMITS);
    if (!Array.isArray(events)) throw new WireError('Bad events');
    view.events = events as ViewSnapshot['events'];
    const mode = r.u8();
    let you: Record<string, unknown>;
    if (mode === YOU_FULL) you = readValue(r, this.table, DEFAULT_LIMITS) as Record<string, unknown>;
    else if (mode === YOU_SAME && this.prevYou) you = this.prevYou;
    else if (mode === YOU_DELTA && this.prevYou) you = readDelta(r, this.prevYou, this.table, DEFAULT_LIMITS) as Record<string, unknown>;
    else throw new WireError('Bad private state');
    if (you === null || typeof you !== 'object' || Array.isArray(you)) throw new WireError('Bad private state');
    let buildable: Uint8Array | null = null;
    let severed: Uint8Array | null = null;
    if (sec & SEC_BUILDABLE) buildable = readBytesDiff(r, this.buildable);
    if (sec & SEC_SEVERED) severed = readBytesDiff(r, this.severed);
    if (!r.done) throw new WireError('Trailing bytes in snapshot');
    view.you = { ...you, buildable, severed } as unknown as ViewSnapshot['you'];
    // commit
    this.prev = view;
    this.prevYou = you;
    if (fog) this.fog = fog;
    if (buildable) this.buildable = buildable;
    if (severed) this.severed = severed;
    return { view, ack, full };
  }
}
