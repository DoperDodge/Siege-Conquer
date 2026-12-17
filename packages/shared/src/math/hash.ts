/**
 * Incremental 32-bit checksum over integers (§21.3: checksum every 100 ticks).
 * Numbers beyond int32 are folded as two 32-bit halves so large milli-unit values hash exactly.
 */
export class Checksum {
  private h = 0x811c9dc5;

  add(n: number): this {
    if (n >= -2147483648 && n <= 2147483647 && Number.isInteger(n)) {
      this.mix(n | 0);
    } else if (Number.isFinite(n)) {
      const neg = n < 0;
      const a = Math.floor(Math.abs(n));
      this.mix(neg ? 1 : 0);
      this.mix(a % 4294967296 | 0);
      this.mix(Math.floor(a / 4294967296) | 0);
    } else {
      this.mix(0x7fc00000);
    }
    return this;
  }

  addBool(b: boolean): this {
    return this.add(b ? 1 : 0);
  }

  addString(s: string): this {
    for (let i = 0; i < s.length; i++) this.mix(s.charCodeAt(i));
    return this;
  }

  private mix(v: number): void {
    let h = this.h;
    for (let i = 0; i < 4; i++) {
      h ^= (v >>> (i * 8)) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
    this.h = h >>> 0;
  }

  value(): number {
    return this.h >>> 0;
  }
}
