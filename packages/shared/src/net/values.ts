// Generic value codec (§22.2) for JSON-like values: null, undefined, booleans, numbers, strings,
// arrays, plain objects and Uint8Arrays. Commands, events and private state go through it.
//
// Strings that look like identifiers (def ids, enum values, object keys) are interned per connection
// and direction: the first use sends the string and assigns the next index, later uses send the index.
// Both ends keep the table until the stream is reset (a new socket, or FULL_SYNC for snapshots).
//
// Structural deltas (`writeDelta`/`readDelta`) patch one value into another: changed object keys,
// changed array slots, integer differences. Private state rides on them (D-NET-2).

import { Reader, WireError, Writer } from './wire';

/** Per-stream string table. The decoder side enforces the cap, so a peer can't grow it without bound. */
export class StringTable {
  private readonly ids = new Map<string, number>();
  private readonly list: string[] = [];

  constructor(readonly cap = 4096) {}

  get size(): number {
    return this.list.length;
  }

  get full(): boolean {
    return this.list.length >= this.cap;
  }

  lookup(s: string): number | undefined {
    return this.ids.get(s);
  }

  add(s: string): number {
    if (this.full) throw new WireError('String table full');
    if (this.ids.has(s)) throw new WireError(`String defined twice: ${s}`);
    const i = this.list.length;
    this.list.push(s);
    this.ids.set(s, i);
    return i;
  }

  get(i: number): string {
    const s = this.list[i];
    if (s === undefined) throw new WireError(`Unknown string index ${i}`);
    return s;
  }

  reset(): void {
    this.ids.clear();
    this.list.length = 0;
  }
}

/** Limits for decoding untrusted values. */
export interface ValueLimits {
  maxDepth: number;
  maxStringBytes: number;
  /** Max items in one array/object (also bounded by the bytes left). */
  maxItems: number;
}

export const DEFAULT_LIMITS: ValueLimits = { maxDepth: 32, maxStringBytes: 1 << 16, maxItems: 1 << 20 };

// ------------------------------------------------------------------------------------------ tags
const T_NULL = 0;
const T_UNDEF = 1;
const T_FALSE = 2;
const T_TRUE = 3;
const T_UINT = 4;
const T_NINT = 5;
const T_F64 = 6;
const T_STR = 7;
const T_SDEF = 8;
const T_SREF = 9;
const T_ARR = 10;
const T_OBJ = 11;
const T_BYTES = 12;
/** 32..255 encode the integers 0..223 in one byte. */
const T_SMALL = 32;
const SMALL_MAX = 255 - T_SMALL;

const MAX_INTERN_LEN = 40;

/** Identifier-like strings get interned (def ids, enum values, keys). Chat text and names don't. */
function internable(s: string): boolean {
  if (s.length === 0 || s.length > MAX_INTERN_LEN) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ok = (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 45 || c === 58 || c === 46;
    if (!ok) return false;
  }
  return true;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

// ------------------------------------------------------------------------------------------ write
export function writeString(w: Writer, s: string, table: StringTable | null): void {
  if (table && internable(s)) {
    const idx = table.lookup(s);
    if (idx !== undefined) {
      w.u8(T_SREF);
      w.varuint(idx);
      return;
    }
    if (!table.full) {
      table.add(s);
      w.u8(T_SDEF);
      w.str(s);
      return;
    }
  }
  w.u8(T_STR);
  w.str(s);
}

function writeNumber(w: Writer, v: number): void {
  if (Number.isSafeInteger(v) && !Object.is(v, -0)) {
    if (v >= 0) {
      if (v <= SMALL_MAX) w.u8(T_SMALL + v);
      else {
        w.u8(T_UINT);
        w.varuint(v);
      }
    } else {
      w.u8(T_NINT);
      w.varuint(-v);
    }
    return;
  }
  w.u8(T_F64);
  w.f64(v);
}

export function writeValue(w: Writer, v: unknown, table: StringTable | null, depth = 0): void {
  if (depth > DEFAULT_LIMITS.maxDepth) throw new WireError('Value nested too deeply');
  if (v === null) return w.u8(T_NULL);
  switch (typeof v) {
    case 'undefined':
      return w.u8(T_UNDEF);
    case 'boolean':
      return w.u8(v ? T_TRUE : T_FALSE);
    case 'number':
      return writeNumber(w, v);
    case 'string':
      return writeString(w, v, table);
    case 'object':
      break;
    default:
      throw new WireError(`Can't encode a ${typeof v}`);
  }
  if (v instanceof Uint8Array) {
    w.u8(T_BYTES);
    w.bytes(v);
    return;
  }
  if (Array.isArray(v)) {
    w.u8(T_ARR);
    w.varuint(v.length);
    for (let i = 0; i < v.length; i++) writeValue(w, v[i], table, depth + 1);
    return;
  }
  if (!isPlainObject(v)) throw new WireError('Only plain objects can be encoded');
  let n = 0;
  for (const k in v) if (v[k] !== undefined) n++;
  w.u8(T_OBJ);
  w.varuint(n);
  for (const k in v) {
    const x = v[k];
    if (x === undefined) continue;
    writeString(w, k, table);
    writeValue(w, x, table, depth + 1);
  }
}

// ------------------------------------------------------------------------------------------ read
function readStringTagged(r: Reader, tag: number, table: StringTable | null, lim: ValueLimits): string {
  switch (tag) {
    case T_STR:
      return r.str(lim.maxStringBytes);
    case T_SDEF: {
      if (!table) throw new WireError('Interned string without a table');
      const s = r.str(lim.maxStringBytes);
      table.add(s);
      return s;
    }
    case T_SREF:
      if (!table) throw new WireError('Interned string without a table');
      return table.get(r.varuint());
    default:
      throw new WireError(`Expected a string, got tag ${tag}`);
  }
}

export function readString(r: Reader, table: StringTable | null, lim: ValueLimits = DEFAULT_LIMITS): string {
  return readStringTagged(r, r.u8(), table, lim);
}

function readKey(r: Reader, table: StringTable | null, lim: ValueLimits): string {
  const k = readStringTagged(r, r.u8(), table, lim);
  if (k === '__proto__') throw new WireError('Forbidden key');
  return k;
}

function count(r: Reader, lim: ValueLimits): number {
  const n = r.varuint();
  if (n > lim.maxItems || n > r.remaining) throw new WireError(`Too many items: ${n}`);
  return n;
}

export function readValue(r: Reader, table: StringTable | null, lim: ValueLimits = DEFAULT_LIMITS, depth = 0): unknown {
  if (depth > lim.maxDepth) throw new WireError('Value nested too deeply');
  const tag = r.u8();
  if (tag >= T_SMALL) return tag - T_SMALL;
  switch (tag) {
    case T_NULL:
      return null;
    case T_UNDEF:
      return undefined;
    case T_FALSE:
      return false;
    case T_TRUE:
      return true;
    case T_UINT:
      return r.varuint();
    case T_NINT:
      return -r.varuint();
    case T_F64:
      return r.f64();
    case T_STR:
    case T_SDEF:
    case T_SREF:
      return readStringTagged(r, tag, table, lim);
    case T_BYTES:
      return r.bytes();
    case T_ARR: {
      const n = count(r, lim);
      const out: unknown[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = readValue(r, table, lim, depth + 1);
      return out;
    }
    case T_OBJ: {
      const n = count(r, lim);
      const out: Record<string, unknown> = {};
      for (let i = 0; i < n; i++) {
        const k = readKey(r, table, lim);
        out[k] = readValue(r, table, lim, depth + 1);
      }
      return out;
    }
    default:
      throw new WireError(`Bad value tag ${tag}`);
  }
}

// ------------------------------------------------------------------------------------------ equality
/** Deep equality with JSON-like semantics (undefined object keys count as absent; −0 ≠ 0). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return typeof a !== 'number' || Object.is(a, b);
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  const aa = Array.isArray(a);
  if (aa !== Array.isArray(b)) return false;
  if (aa) {
    const x = a as unknown[];
    const y = b as unknown[];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!deepEqual(x[i], y[i])) return false;
    return true;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  let nx = 0;
  for (const k in x) {
    if (x[k] === undefined) continue;
    nx++;
    if (!deepEqual(x[k], y[k])) return false;
  }
  let ny = 0;
  for (const k in y) if (y[k] !== undefined) ny++;
  return nx === ny;
}

// ------------------------------------------------------------------------------------------ deltas
const D_SET = 0;
const D_ADD = 1;
const D_OBJ = 2;
const D_ARR = 3;

/**
 * Write the patch that turns `prev` into `cur`. Callers write it only when !deepEqual(prev, cur);
 * nested unchanged parts are skipped.
 */
export function writeDelta(w: Writer, prev: unknown, cur: unknown, table: StringTable | null, depth = 0): void {
  if (depth > DEFAULT_LIMITS.maxDepth) throw new WireError('Delta nested too deeply');
  if (typeof prev === 'number' && typeof cur === 'number' && Number.isSafeInteger(prev) && Number.isSafeInteger(cur) && !Object.is(cur, -0)) {
    const d = cur - prev;
    if (Number.isSafeInteger(d) && Math.abs(d) < 2 ** 51) {
      w.u8(D_ADD);
      w.varint(d);
      return;
    }
  }
  if (isPlainObject(prev) && isPlainObject(cur)) {
    const changed: string[] = [];
    for (const k in cur) if (cur[k] !== undefined && !deepEqual(prev[k], cur[k])) changed.push(k);
    const removed: string[] = [];
    for (const k in prev) if (prev[k] !== undefined && cur[k] === undefined) removed.push(k);
    w.u8(D_OBJ);
    w.varuint(changed.length);
    for (const k of changed) {
      writeString(w, k, table);
      writeDelta(w, prev[k], cur[k], table, depth + 1);
    }
    w.varuint(removed.length);
    for (const k of removed) writeString(w, k, table);
    return;
  }
  if (Array.isArray(prev) && Array.isArray(cur) && prev.length === cur.length && prev.length > 0) {
    let n = 0;
    for (let i = 0; i < cur.length; i++) if (!deepEqual(prev[i], cur[i])) n++;
    if (n * 2 <= cur.length) {
      w.u8(D_ARR);
      w.varuint(n);
      let last = 0;
      for (let i = 0; i < cur.length; i++) {
        if (deepEqual(prev[i], cur[i])) continue;
        w.varuint(i - last);
        last = i;
        writeDelta(w, prev[i], cur[i], table, depth + 1);
      }
      return;
    }
  }
  w.u8(D_SET);
  writeValue(w, cur, table, depth + 1);
}

/** Apply a patch written by writeDelta to `prev`. Never mutates `prev`. */
export function readDelta(r: Reader, prev: unknown, table: StringTable | null, lim: ValueLimits = DEFAULT_LIMITS, depth = 0): unknown {
  if (depth > lim.maxDepth) throw new WireError('Delta nested too deeply');
  const tag = r.u8();
  switch (tag) {
    case D_SET:
      return readValue(r, table, lim, depth + 1);
    case D_ADD: {
      if (typeof prev !== 'number') throw new WireError('Numeric delta on a non-number');
      return prev + r.varint();
    }
    case D_OBJ: {
      if (!isPlainObject(prev)) throw new WireError('Object delta on a non-object');
      const out: Record<string, unknown> = { ...prev };
      const n = count(r, lim);
      for (let i = 0; i < n; i++) {
        const k = readKey(r, table, lim);
        out[k] = readDelta(r, prev[k], table, lim, depth + 1);
      }
      const m = count(r, lim);
      for (let i = 0; i < m; i++) delete out[readKey(r, table, lim)];
      return out;
    }
    case D_ARR: {
      if (!Array.isArray(prev)) throw new WireError('Array delta on a non-array');
      const out = prev.slice();
      const n = count(r, lim);
      let idx = 0;
      for (let i = 0; i < n; i++) {
        idx += r.varuint();
        if (idx >= out.length) throw new WireError('Array delta index out of range');
        out[idx] = readDelta(r, prev[idx], table, lim, depth + 1);
      }
      return out;
    }
    default:
      throw new WireError(`Bad delta tag ${tag}`);
  }
}
