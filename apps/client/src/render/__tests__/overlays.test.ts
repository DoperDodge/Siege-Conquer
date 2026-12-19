// Overlay helpers (§9.1 Build Area edge, §19.3 brackets, weapon ranges).
import '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { allStructureDefs, allUnitDefs } from '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { bracketColor, bracketLen, buildAreaEdges, weaponRangePx } from '../overlays';

/** Pixels covered by edge runs. */
function edgePixels(e: Int32Array): Set<string> {
  const s = new Set<string>();
  for (let i = 0; i < e.length; i += 4) for (let k = 0; k < e[i + 2]; k++) s.add(e[i + 3] ? `${e[i]},${e[i + 1] + k}` : `${e[i] + k},${e[i + 1]}`);
  return s;
}

describe('buildAreaEdges', () => {
  it('outlines a single tile on its inside edge pixels', () => {
    const W = 3;
    const H = 3;
    const a = new Uint8Array(9);
    a[4] = 1; // tile (1, 1) = px 16..31
    const px = edgePixels(buildAreaEdges(a, W, H));
    expect(px.size).toBe(60); // 16×16 ring
    expect(px.has('16,16') && px.has('31,16') && px.has('16,31') && px.has('31,31')).toBe(true);
    expect(px.has('15,16') || px.has('32,16') || px.has('24,24')).toBe(false);
  });

  it('merges runs along rows / columns and outlines the map border of a full area', () => {
    const W = 4;
    const H = 2;
    const e = buildAreaEdges(new Uint8Array(W * H).fill(1), W, H);
    // One run per side.
    expect(e.length / 4).toBe(4);
    const px = edgePixels(e);
    expect(px.has('0,0') && px.has('63,0') && px.has('0,31') && px.has('63,31')).toBe(true);
  });

  it('returns nothing for an empty area', () => {
    expect(buildAreaEdges(new Uint8Array(16), 4, 4).length).toBe(0);
  });
});

describe('selection marks', () => {
  it('uses short corners on tiny boxes and relation colors', () => {
    expect(bracketLen(6, 10)).toBe(2);
    expect(bracketLen(16, 16)).toBe(3);
    expect(bracketColor('own', true)).toBe(P.white);
    expect(bracketColor('enemy', true)).toBe(P.brightRed);
    expect(bracketColor('ally', false)).toBe(P.blue);
    expect(bracketColor('neutral', true)).toBe(P.yellow);
  });

  it('reads weapon ranges in world px from unit weapons and structure turrets', () => {
    const u = allUnitDefs().find((d) => d.weapons.length > 0)!;
    const max = Math.max(...u.weapons.map((w) => w.range));
    expect(weaponRangePx(u.id, false).max).toBe(Math.round(max * 16));
    const t = allStructureDefs().find((d) => d.turret)!;
    expect(weaponRangePx(t.id, true).max).toBe(Math.round(t.turret!.range * 16));
    expect(weaponRangePx('no_such_def', false)).toEqual({ max: 0, min: 0 });
  });
});
