// Grace Veils (render/veil.ts, §5.1): the band of static, its texture, the last 30 seconds and the shards.
import '@fallpoint/shared';
import { P, PLAYER_RAMPS } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { SHATTER_MS, VEIL_BAND, VEIL_CELL, VEIL_FRAMES, VEIL_MASKS, shardAt, veilAtlas, veilCells, veilDot, veilLook, veilPixel, veilRing } from '../veil';

const RADII = [18 * 16, 36 * 16]; // S and XL maps

describe('the band of static', () => {
  it('lies just inside the radius, dense at its edge and thinning inward', () => {
    const r = RADII[0];
    const lit = new Array<number>(VEIL_BAND).fill(0);
    let n = 0;
    for (let x = 0; x < 400; x++) {
      for (let y = 0; y < 40; y++) {
        const depth = Math.floor(r + 0.5 - Math.hypot(x, y));
        const on = [0, 1, 2].some((m) => veilPixel(x, y, r, m, 0));
        if (depth < 0 || depth >= VEIL_BAND) expect(on).toBe(false);
        else if (on) lit[depth]++;
        if (depth === 0) n++;
      }
    }
    expect(lit[0]).toBeGreaterThan(n * 0.7); // an edge one can see
    expect(lit[0]).toBeGreaterThan(lit[2]);
    expect(lit[2]).toBeGreaterThan(lit[6]);
  });

  it('is covered by its cells, and no cell is empty', () => {
    for (const r of RADII) {
      const cells = veilCells(r);
      const has = new Set<number>();
      for (let i = 0; i < cells.length; i += 2) has.add(cells[i] * 1000 + cells[i + 1]);
      expect(has.size).toBe(cells.length / 2);
      const used = new Set<number>();
      for (let y = -r; y <= r; y++) {
        for (let x = -r; x <= r; x++) {
          const depth = Math.floor(r + 0.5 - Math.hypot(x, y));
          if (depth >= 0 && depth < VEIL_BAND) used.add(Math.floor(x / VEIL_CELL) * 1000 + Math.floor(y / VEIL_CELL));
        }
      }
      expect([...used].sort()).toEqual([...has].sort());
      // Memory: a couple of megabytes on the biggest map.
      const { w, h } = veilAtlas(r, cells);
      expect(w * h * 4).toBeLessThan(8_000_000);
      expect(Math.max(w, h)).toBeLessThanOrEqual(4096);
    }
  });

  it('is white in its texture (the colours are tints), different in every frame, and sits where the cells say', () => {
    const r = RADII[0];
    const cells = veilCells(r);
    const img = veilAtlas(r, cells);
    const at = (i: number, x: number, y: number) => img.px[(Math.floor(i / 16) * VEIL_CELL + y) * img.w + (i % 16) * VEIL_CELL + x];
    const c = 10;
    const [cx, cy] = [cells[c * 2] * VEIL_CELL, cells[c * 2 + 1] * VEIL_CELL];
    const seen = new Set<string>();
    for (let f = 0; f < VEIL_FRAMES; f++) {
      for (let m = 0; m < VEIL_MASKS; m++) {
        let row = '';
        for (let y = 0; y < VEIL_CELL; y++) {
          for (let x = 0; x < VEIL_CELL; x++) {
            const on = at((c * VEIL_FRAMES + f) * VEIL_MASKS + m, x, y);
            expect(on === P.white).toBe(veilPixel(cx + x, cy + y, r, m, f));
            row += on === P.white ? 1 : 0;
          }
        }
        seen.add(row);
      }
    }
    expect(seen.size).toBe(VEIL_FRAMES * VEIL_MASKS);
  });
});

describe('the last 30 seconds (§3.1)', () => {
  const off = (ticksLeft: number, calm = false) => {
    let n = 0;
    for (let k = 0; k < 400; k++) if (veilLook(ticksLeft, k * 90, 1, calm) === 'off') n++;
    return n / 400;
  };

  it('cut the veil out more and more often', () => {
    expect(off(31 * 20)).toBe(0);
    expect(off(29 * 20)).toBeGreaterThan(0.05);
    expect(off(29 * 20)).toBeLessThan(0.25);
    expect(off(20)).toBeGreaterThan(0.35);
    expect(off(20)).toBeLessThan(0.65);
  });

  it('only thin it out with flashing reduced', () => {
    expect(off(20, true)).toBe(0);
    expect(veilLook(20, 0, 1, true)).toBe('thin');
    expect(veilLook(40 * 20, 0, 1, true)).toBe('full');
  });
});

describe('the shards', () => {
  it('fly outward and fall, fade through the owner’s colours and are gone in time', () => {
    const ramp = PLAYER_RAMPS[1];
    const s = { dx: 0, dy: 0, color: -1, size: 1 };
    let outward = 0;
    const colors = new Set<number>();
    for (let i = 0; i < 300; i++) {
      shardAt(i, 288, 0, 300, ramp, s);
      if (s.dx > -VEIL_BAND) outward++;
      for (let ms = 0; ms <= SHATTER_MS; ms += 50) {
        shardAt(i, 288, 0, ms, ramp, s);
        if (s.color >= 0) colors.add(s.color);
      }
      expect(s.color).toBe(-1); // none outlives the effect
      const early = shardAt(i, 288, 0, 0, ramp, { ...s });
      expect(early.color).toBe(P.white);
      expect(Math.abs(early.dx)).toBeLessThan(VEIL_BAND);
    }
    expect(outward).toBe(300);
    expect([...colors].sort()).toEqual([P.white, ...ramp.indices.slice(1)].sort());
  });
});

describe('the ring on a map', () => {
  it('is static in the owner’s colours with gaps, moves, and goes with the veil', () => {
    const ramp = PLAYER_RAMPS[2];
    const draw = (now: number, left = 200 * 20) => {
      const dots: string[] = [];
      veilRing(54, 2, left, now, false, ramp, (x, y, c) => {
        expect(Math.abs(Math.hypot(x, y) - 54)).toBeLessThan(1);
        expect([P.white, ...ramp.indices]).toContain(c);
        dots.push(`${x},${y},${c}`);
      });
      return dots;
    };
    const a = draw(0);
    expect(a.length).toBeGreaterThan(150);
    expect(a.length).toBeLessThan(300);
    expect(draw(100)).toEqual(a);
    expect(draw(300)).not.toEqual(a);
    let gone = 0;
    for (let k = 0; k < 40; k++) if (!draw(k * 90, 20).length) gone++;
    expect(gone).toBeGreaterThan(5);
    expect([0, 1, 2, 3].every((i) => veilDot(i, 0, 1, true) === veilDot(i, 600, 1, true))).toBe(true); // calm: slower
  });
});
