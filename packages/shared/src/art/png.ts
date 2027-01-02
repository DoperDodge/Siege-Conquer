// Minimal PNG codec for the art tools (§19.5 pipeline): RGBA8 encoder and an 8-bit decoder (color types
// 0/2/3/4/6, indexed also at 1/2/4 bits; no interlace). DOM-free and dependency-free: the caller injects
// zlib deflate/inflate (node:zlib in the CLIs, CompressionStream or similar in a browser).

export type ZlibFn = (data: Uint8Array) => Uint8Array;

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length, seed = 0xffffffff): number {
  let c = seed;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c >>> 0;
}

function u32(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  out.set(u32(data.length), 0);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = (crc32(out, 4, 8 + data.length) ^ 0xffffffff) >>> 0;
  out.set(u32(crc), 8 + data.length);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Encode RGBA8 pixels (row-major, 4 bytes per pixel) as a PNG file. */
export function encodePNG(rgba: Uint8Array, w: number, h: number, deflate: ZlibFn): Uint8Array {
  const raw = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none (pixel art compresses well without filters)
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  }
  const ihdr = new Uint8Array([...u32(w), ...u32(h), 8, 6, 0, 0, 0]);
  return concat([new Uint8Array(SIGNATURE), chunk('IHDR', ihdr), chunk('IDAT', deflate(raw)), chunk('IEND', new Uint8Array(0))]);
}

export interface DecodedPNG {
  w: number;
  h: number;
  /** RGBA8, row-major. */
  rgba: Uint8Array;
  colorType: number;
  bitDepth: number;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode a PNG into RGBA8. Throws on unsupported formats (16-bit, interlaced). */
export function decodePNG(file: Uint8Array, inflate: ZlibFn): DecodedPNG {
  for (let i = 0; i < 8; i++) if (file[i] !== SIGNATURE[i]) throw new Error('Not a PNG file');
  let p = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (p < file.length) {
    const len = ((file[p] << 24) | (file[p + 1] << 16) | (file[p + 2] << 8) | file[p + 3]) >>> 0;
    const type = String.fromCharCode(file[p + 4], file[p + 5], file[p + 6], file[p + 7]);
    const data = file.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
      h = ((data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7]) >>> 0;
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = data.slice();
    else if (type === 'tRNS') trns = data.slice();
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (interlace !== 0) throw new Error('Interlaced PNGs are not supported');
  if (bitDepth !== 8 && !(colorType === 3 && bitDepth < 8)) throw new Error(`Unsupported PNG bit depth ${bitDepth}`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported PNG color type ${colorType}`);
  const bpp = Math.max(1, (channels * bitDepth) >> 3);
  const stride = Math.ceil((w * channels * bitDepth) / 8);
  const raw = inflate(concat(idat));
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0;
      const b = y > 0 ? px[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[dst - stride + x - bpp] : 0;
      const v = raw[src + x];
      let r: number;
      switch (ft) {
        case 0:
          r = v;
          break;
        case 1:
          r = v + a;
          break;
        case 2:
          r = v + b;
          break;
        case 3:
          r = v + ((a + b) >> 1);
          break;
        case 4:
          r = v + paeth(a, b, c);
          break;
        default:
          throw new Error(`Bad PNG filter ${ft}`);
      }
      px[dst + x] = r & 0xff;
    }
  }
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const row = y * stride;
      if (colorType === 3) {
        const bitsPerPx = bitDepth;
        const bit = x * bitsPerPx;
        const idx = (px[row + (bit >> 3)] >> (8 - bitsPerPx - (bit & 7))) & ((1 << bitsPerPx) - 1);
        rgba[o] = palette ? palette[idx * 3] : 0;
        rgba[o + 1] = palette ? palette[idx * 3 + 1] : 0;
        rgba[o + 2] = palette ? palette[idx * 3 + 2] : 0;
        rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else if (colorType === 6) {
        rgba.set(px.subarray(row + x * 4, row + x * 4 + 4), o);
      } else if (colorType === 2) {
        rgba[o] = px[row + x * 3];
        rgba[o + 1] = px[row + x * 3 + 1];
        rgba[o + 2] = px[row + x * 3 + 2];
        const transparent = trns && trns.length >= 6 && trns[1] === rgba[o] && trns[3] === rgba[o + 1] && trns[5] === rgba[o + 2];
        rgba[o + 3] = transparent ? 0 : 255;
      } else if (colorType === 0) {
        const g = px[row + x];
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
        rgba[o + 3] = trns && trns.length >= 2 && trns[1] === g ? 0 : 255;
      } else {
        const g = px[row + x * 2];
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
        rgba[o + 3] = px[row + x * 2 + 1];
      }
    }
  }
  return { w, h, rgba, colorType, bitDepth };
}
