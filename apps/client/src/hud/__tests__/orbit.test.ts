// Orbital View HUD text and timing (§4.1, §4.3, §4.4).
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { LETTERBOX_IN_MS, landingCaption, letterboxH, orbitHint, orbitStatus } from '../orbit';
import { INK } from '../panel';
import { textWidth } from '../text';

describe('Orbital View HUD text', () => {
  it('reads the pick state', () => {
    expect(orbitStatus(null)).toEqual({ text: 'NO SPOT PICKED', color: INK.dim });
    expect(orbitStatus({ x: 10, y: 10, locked: false })).toEqual({ text: 'SPOT PICKED', color: INK.info });
    expect(orbitStatus({ x: 10, y: 10, locked: true })).toEqual({ text: 'LOCKED IN', color: INK.good });
  });

  it('captions a rerouted landing in red (§4.3 rule 4)', () => {
    expect(landingCaption(false)).toEqual({ text: 'LANDING', color: INK.white });
    expect(landingCaption(true).text).toContain('REROUTED');
    expect(landingCaption(true).color).toBe(INK.bad);
  });

  it('hint: the fullest wording that fits the space, never more lines than allowed', () => {
    for (const touch of [false, true]) {
      for (const w of [60, 90, 120, 180, 300]) {
        for (const lines of [1, 2, 3, 5, 8]) {
          const out = orbitHint(touch, w, lines);
          expect(out.length).toBeGreaterThan(0);
          expect(out.length).toBeLessThanOrEqual(lines);
          for (const l of out) expect(textWidth(l)).toBeLessThanOrEqual(w);
        }
      }
    }
    const full = orbitHint(false, 400, 6).join(' ');
    expect(full).toContain('CLICK');
    expect(full).toContain('SPACE');
    expect(full).toContain('LOCKED PICKS ARE PLACED FIRST');
    expect(full).toContain('NO PICK');
    const touch = orbitHint(true, 400, 6).join(' ');
    expect(touch).toContain('TAP');
    expect(touch).not.toContain('SPACE');
    expect(orbitHint(false, 400, 1)).toHaveLength(1);
    expect(orbitHint(false, 100, 0)).toEqual([]);
    expect(orbitHint(false, 0, 3)).toEqual([]);
  });

  it('letterbox bars slide in, then hold', () => {
    expect(letterboxH(30, -5)).toBe(0);
    expect(letterboxH(30, 0)).toBe(0);
    expect(letterboxH(30, LETTERBOX_IN_MS)).toBe(30);
    expect(letterboxH(30, 10_000)).toBe(30);
    let last = 0;
    for (let t = 0; t <= LETTERBOX_IN_MS; t += 5) {
      const h = letterboxH(30, t);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(last);
      last = h;
    }
  });
});
