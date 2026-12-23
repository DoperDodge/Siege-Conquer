// Overlay helpers (§9.1 Build Area edge, §19.3 brackets, weapon ranges).
import '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { allStructureDefs, allUnitDefs } from '@fallpoint/shared';
import { SF } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import type { PlacementState } from '../../game/state';
import { OverlayLayer, bracketColor, bracketLen, buildAreaEdges, weaponRangePx } from '../overlays';
import { artFor, paint, renderSetup } from './helpers';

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

describe('the Grid overlay', () => {
  it('outlines what is cut off from the Main Grid, not what has no use for it', () => {
    const amber = (def: string, w: number) => {
      const f = renderSetup(artFor([def], true));
      f.push((v) => void v.structures.push({ ...v.structures.find((s) => s.def === 'barracks' && s.owner === 0)!, id: 80, def, tx: 30, ty: 30, w, h: w, gridId: 80, flags: SF.OWN | SF.ISOLATED }));
      f.st.overlays.grid = true;
      f.st.settings.reduceFlashing = true; // no blinking
      f.rc.cull = { x0: -4000, y0: -4000, x1: 4000, y1: 4000 };
      const o = new OverlayLayer();
      o.draw(f.rc);
      return paint(o.layer.container).within(30 * 16, 30 * 16, (30 + w) * 16 - 1, (30 + w) * 16 - 1, [P.amber]);
    };
    for (const [def, w] of [['depot', 2], ['power_node', 1]] as const) expect(amber(def, w), def).toBeGreaterThan(20);
    for (const [def, w] of [['derrick', 2], ['copper_wall', 1], ['core_tower', 2]] as const) expect(amber(def, w), def).toBe(0);
  });
});

describe('how far a building being placed will reach', () => {
  const lib = artFor(['spark', 'core_tower'], true);
  const size = (def: string) => (def === 'core_tower' ? 2 : 1);
  /** Pixels in `color` left of the building at (30, 30), on the row of its middle, `r` tiles from its edge or middle. */
  function ring(def: string, r: number, color: number, how: 'preview' | 'plans') {
    const f = renderSetup(lib);
    f.push(() => {});
    const w = size(def);
    const pl: PlacementState = { defId: def, rot: 0, lineStart: null, confirm: how === 'plans', diagonal: false, ghosts: [], preview: null, linePreview: [] };
    if (how === 'preview') pl.preview = { def, tx: 30, ty: 30, w, h: w, rot: 0, tiles: new Uint8Array(w * w), ok: true, grid: true, reason: null };
    else pl.ghosts.push({ def, tx: 40, ty: 40, rot: 0 }, { def, tx: 30, ty: 30, rot: 0 });
    f.st.placement = pl;
    f.rc.cull = { x0: -4000, y0: -4000, x1: 4000, y1: 4000 };
    const o = new OverlayLayer();
    o.draw(f.rc);
    const p = paint(o.layer.container);
    const x = Math.round((def === 'core_tower' ? 31 : 30) * 16 - r * 16);
    return p.within(x - 1, 30 * 16, x + 1, 30 * 16 + w * 16, [color]);
  }
  const coreR = () => renderSetup(lib).client.info!.coreRadius;

  it('shows for the one under the cursor, on phones for the newest plan', () => {
    for (const how of ['preview', 'plans'] as const) {
      expect(ring('spark', 5, P.mist, how), how).toBeGreaterThan(5);
      expect(ring('core_tower', coreR() * 0.8, P.aquaLight, how), how).toBeGreaterThan(5);
    }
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
