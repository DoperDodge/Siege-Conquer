// Binary wire primitives (§22.2): a growable little-endian Writer and a bounds-checked Reader.
// Integers are LEB128 varints (zigzag for signed values) and must be safe integers: |v| < 2^52 for
// signed, 0..2^53−1 for unsigned. Strings are UTF-8 with a varuint byte length. `packages/shared` has
// no DOM or Node typings, so UTF-8 is coded by hand (TextEncoder isn't in the ES2022 lib).

/** Malformed or out-of-range wire data. Decoding untrusted input throws only this. */
export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WireError';
  }
}

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
/** Default cap for one string on the wire (bytes). */
export const MAX_STRING_BYTES = 1 << 16;

export class Writer {
  private buf: Uint8Array;
  private dv: DataView;
  pos = 0;

  constructor(capacity = 256) {
    this.buf = new Uint8Array(Math.max(16, capacity));
    this.dv = new DataView(this.buf.buffer);
  }

  private ensure(n: number): void {
    const need = this.pos + n;
    if (need <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.dv = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  u16(v: number): void {
    this.ensure(2);
    this.dv.setUint16(this.pos, v & 0xffff, true);
    this.pos += 2;
  }

  u32(v: number): void {
    this.ensure(4);
    this.dv.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.dv.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  varuint(v: number): void {
    if (!(v >= 0 && v <= MAX_SAFE && Math.floor(v) === v)) throw new WireError(`varuint out of range: ${v}`);
    this.ensure(8);
    const buf = this.buf;
    if (v < 0x80000000) {
      while (v >= 0x80) {
        buf[this.pos++] = (v & 0x7f) | 0x80;
        v >>>= 7;
      }
      buf[this.pos++] = v;
      return;
    }
    while (v >= 0x80) {
      buf[this.pos++] = (v % 0x80) | 0x80;
      v = Math.floor(v / 0x80);
    }
    buf[this.pos++] = v;
  }

  /** Zigzag signed varint: 0 → 0, −1 → 1, 1 → 2, −2 → 3 … */
  varint(v: number): void {
    this.varuint(v < 0 ? -2 * v - 1 : 2 * v);
  }

  bool(v: boolean): void {
    this.u8(v ? 1 : 0);
  }

  str(s: string): void {
    const n = utf8Length(s);
    this.varuint(n);
    this.ensure(n);
    if (n === s.length) {
      for (let i = 0; i < n; i++) this.buf[this.pos++] = s.charCodeAt(i);
      return;
    }
    this.pos = utf8Write(s, this.buf, this.pos);
  }

  /** Length-prefixed bytes. */
  bytes(b: Uint8Array): void {
    this.varuint(b.length);
    this.raw(b);
  }

  /** Bytes without a length prefix. */
  raw(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  /** A copy of the written bytes (the writer can be reused after `reset`). */
  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }

  reset(): void {
    this.pos = 0;
  }
}

export class Reader {
  pos = 0;
  private readonly dv: DataView;

  constructor(readonly buf: Uint8Array) {
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get remaining(): number {
    return this.buf.length - this.pos;
  }

  get done(): boolean {
    return this.pos >= this.buf.length;
  }

  private need(n: number): void {
    if (this.pos + n > this.buf.length) throw new WireError('Unexpected end of data');
  }

  u8(): number {
    this.need(1);
    return this.buf[this.pos++];
  }

  u16(): number {
    this.need(2);
    const v = this.dv.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.dv.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  varuint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 8; i++) {
      this.need(1);
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) {
        if (result > MAX_SAFE) throw new WireError('varuint too large');
        return result;
      }
      mul *= 0x80;
    }
    throw new WireError('varuint too long');
  }

  varint(): number {
    const z = this.varuint();
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
  }

  bool(): boolean {
    const v = this.u8();
    if (v > 1) throw new WireError(`Bad boolean: ${v}`);
    return v === 1;
  }

  str(maxBytes = MAX_STRING_BYTES): string {
    const n = this.varuint();
    if (n > maxBytes) throw new WireError(`String too long: ${n} bytes`);
    this.need(n);
    const s = utf8Read(this.buf, this.pos, n);
    this.pos += n;
    return s;
  }

  /** Length-prefixed bytes (a copy). */
  bytes(maxLen = this.remaining): Uint8Array {
    const n = this.varuint();
    if (n > maxLen) throw new WireError(`Byte string too long: ${n}`);
    return this.raw(n);
  }

  /** `n` bytes without a length prefix (a copy). */
  raw(n: number): Uint8Array {
    this.need(n);
    const out = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** A view of the next `n` bytes (no copy). */
  view(n: number): Uint8Array {
    this.need(n);
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

// ------------------------------------------------------------------------------------------ UTF-8
/** UTF-8 byte length of `s`. Lone surrogates count as U+FFFD (3 bytes), like TextEncoder. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && isLow(s.charCodeAt(i + 1))) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function isLow(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

function utf8Write(s: string, buf: Uint8Array, pos: number): number {
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c < 0x80) {
      buf[pos++] = c;
      continue;
    }
    if (c < 0x800) {
      buf[pos++] = 0xc0 | (c >> 6);
      buf[pos++] = 0x80 | (c & 0x3f);
      continue;
    }
    if (c >= 0xd800 && c <= 0xdfff) {
      const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (c <= 0xdbff && isLow(d)) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        buf[pos++] = 0xf0 | (cp >> 18);
        buf[pos++] = 0x80 | ((cp >> 12) & 0x3f);
        buf[pos++] = 0x80 | ((cp >> 6) & 0x3f);
        buf[pos++] = 0x80 | (cp & 0x3f);
        i++;
        continue;
      }
      c = 0xfffd; // lone surrogate
    }
    buf[pos++] = 0xe0 | (c >> 12);
    buf[pos++] = 0x80 | ((c >> 6) & 0x3f);
    buf[pos++] = 0x80 | (c & 0x3f);
  }
  return pos;
}

/** Decode UTF-8; invalid sequences become U+FFFD. */
function utf8Read(buf: Uint8Array, start: number, n: number): string {
  const end = start + n;
  let ascii = true;
  for (let i = start; i < end; i++) {
    if (buf[i] >= 0x80) {
      ascii = false;
      break;
    }
  }
  const codes: number[] = [];
  let out = '';
  const flush = () => {
    out += String.fromCharCode.apply(null, codes);
    codes.length = 0;
  };
  if (ascii) {
    for (let i = start; i < end; i++) {
      codes.push(buf[i]);
      if (codes.length >= 4096) flush();
    }
    flush();
    return out;
  }
  let i = start;
  while (i < end) {
    const b0 = buf[i];
    let cp = 0xfffd;
    let len = 1;
    if (b0 < 0x80) cp = b0;
    else if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < end && cont(buf[i + 1])) {
      cp = ((b0 & 0x1f) << 6) | (buf[i + 1] & 0x3f);
      len = 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < end && cont(buf[i + 1]) && cont(buf[i + 2])) {
      const v = ((b0 & 0x0f) << 12) | ((buf[i + 1] & 0x3f) << 6) | (buf[i + 2] & 0x3f);
      if (v >= 0x800 && (v < 0xd800 || v > 0xdfff)) {
        cp = v;
        len = 3;
      }
    } else if (b0 >= 0xf0 && b0 <= 0xf4 && i + 3 < end && cont(buf[i + 1]) && cont(buf[i + 2]) && cont(buf[i + 3])) {
      const v = ((b0 & 0x07) << 18) | ((buf[i + 1] & 0x3f) << 12) | ((buf[i + 2] & 0x3f) << 6) | (buf[i + 3] & 0x3f);
      if (v >= 0x10000 && v <= 0x10ffff) {
        cp = v;
        len = 4;
      }
    }
    if (cp >= 0x10000) {
      const m = cp - 0x10000;
      codes.push(0xd800 + (m >> 10), 0xdc00 + (m & 0x3ff));
    } else codes.push(cp);
    i += len;
    if (codes.length >= 4096) flush();
  }
  flush();
  return out;
}

function cont(b: number): boolean {
  return (b & 0xc0) === 0x80;
}
