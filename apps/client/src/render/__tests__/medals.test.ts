// The medals' pictures: whole, all different, and the glint only ever touches the metal.
import { MEDALS, MEDAL_IDS } from '@fallpoint/shared/data/medals';
import { P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { MEDAL_GLINTS, MEDAL_H, MEDAL_W, medalImage, medalPicture } from '../medals';

const text = (px: Uint8Array): string => [...px].join();

describe('medal pictures', () => {
  it('one of its own for each, on a disc of its metal', () => {
    const seen = new Set<string>();
    const discs: Record<string, number> = { gold: P.yellow, silver: P.mist, bronze: P.orangeLight };
    for (const id of MEDAL_IDS) {
      const m = medalImage(id);
      expect([m.w, m.h, m.px.length]).toEqual([MEDAL_W, MEDAL_H, MEDAL_W * MEDAL_H]);
      const d = medalPicture(id, 'disc');
      expect([d.w, d.h]).toEqual([MEDAL_W, MEDAL_W]);
      expect(text(m.px.slice(-d.px.length))).toBe(text(d.px));
      expect(medalPicture(id, 'disc')).toBe(d);
      expect(text(medalPicture(id, 'whole').px)).toBe(text(m.px));
      seen.add(text(d.px));
      const count = (c: number) => d.px.filter((p) => p === c).length;
      expect(count(discs[MEDALS[id].metal]), id).toBeGreaterThan(20);
      // The sign: dark, more than the outline alone, and never the whole disc.
      const outline = 4 * 5 + 8 * 2;
      expect(count(P.ink), id).toBeGreaterThan(outline + 8);
      expect(count(P.ink), id).toBeLessThan(outline + 45);
      expect(count(TRANSPARENT)).toBe(4 * 8);
    }
    expect(seen.size).toBe(MEDAL_IDS.length);
  });

  it('a glint crosses the disc and leaves outline, sign and ribbon alone', () => {
    const plain = medalImage('conqueror').px;
    const lit = new Set<number>();
    for (let g = 0; g < MEDAL_GLINTS; g++) {
      const px = medalImage('conqueror', g).px;
      let changed = 0;
      px.forEach((p, i) => {
        if (p === plain[i]) return;
        changed++;
        lit.add(i);
        expect(p).toBe(P.white);
        expect([P.paleYellow, P.yellow, P.amber]).toContain(plain[i]);
        expect(i).toBeGreaterThanOrEqual(MEDAL_W * (MEDAL_H - MEDAL_W));
      });
      expect(changed, `glint ${g}`).toBeGreaterThan(0);
    }
    expect(lit.size).toBe(plain.filter((p) => p === P.paleYellow || p === P.yellow || p === P.amber).length);
    expect(text(medalImage('conqueror', MEDAL_GLINTS).px)).toBe(text(plain));
  });
});
