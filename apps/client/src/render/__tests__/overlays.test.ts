// Overlay helpers (§9.1 Build Area edge, §19.3 brackets, weapon ranges).
import '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { allStructureDefs, allUnitDefs } from '@fallpoint/shared';
import { SF, UF, type StructureView, type UnitView } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import type { PlacementState } from '../../game/state';
import { CORE, RIFLE_A } from '../../input/__tests__/helpers';
import { EntityLayers } from '../entities';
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
  const lib = artFor(['spark', 'core_tower', 'shield_projector'], true);
  const size = (def: string) => ({ core_tower: 2, shield_projector: 3 })[def] ?? 1;
  /** Pixels in `color` left of the building at (30, 30), on the row of its middle, `r` tiles from its edge (a turret) or its middle. */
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
    const x = Math.round((def === 'spark' ? 30 : 30 + w / 2) * 16 - r * 16);
    return p.within(x - 1, 30 * 16, x + 1, 30 * 16 + w * 16, [color]);
  }
  const coreR = () => renderSetup(lib).client.info!.coreRadius;

  it('shows for the one under the cursor, on phones for the newest plan', () => {
    for (const how of ['preview', 'plans'] as const) {
      expect(ring('spark', 5, P.mist, how), how).toBeGreaterThan(5);
      expect(ring('core_tower', coreR() * 0.8, P.aquaLight, how), how).toBeGreaterThan(5);
      expect(ring('shield_projector', 7, P.skyLight, how), how).toBeGreaterThan(5);
    }
  });

  it('a Shield Projector\'s also when it is pointed at, unless its bubble is up and shows it (D-CLIENT-61)', () => {
    const shown = (o: Partial<StructureView>, pointed = true) => {
      const f = renderSetup(lib);
      f.push((v) => void v.structures.push({ ...v.structures.find((s) => s.id === CORE)!, id: 80, def: 'shield_projector', tx: 30, ty: 30, w: 3, h: 3, ...o }));
      if (pointed) f.st.hover.entityId = 80;
      const [e, layer] = [new EntityLayers(), new OverlayLayer()];
      e.draw(f.rc);
      layer.draw(f.rc);
      const p = paint(layer.layer.container);
      layer.destroy();
      e.destroy();
      const x = 31.5 * 16 - 7 * 16;
      return p.within(x - 1, 31 * 16, x + 1, 32 * 16, [P.skyLight]) > 5;
    };
    expect([shown({ shield: -500 }), shown({ shield: 2500 }), shown({ shield: -500, owner: 1 })]).toEqual([true, true, true]);
    expect([shown({ shield: 2500, flags: SF.SHIELD }), shown({ shield: -500 }, false)]).toEqual([false, false]);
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

describe('how full a building or a transport is (§11.9, D-CLIENT-58)', () => {
  const lib = artFor(['keep', 'skylifter', 'rifleman'], true);
  const ID = 80;
  /** The row of pips over the thing with this id, from left to right: '#' = taken, '.' = free; '' = there is none. Over a battery it is 2 px higher. */
  function pips(o: { keep?: Partial<StructureView>; lifter?: number; men?: string[]; pointed?: boolean; charge?: number }): string {
    const f = renderSetup(lib);
    f.client.info!.players.push({ ...f.client.info!.players[1], id: 2, team: f.client.info!.players[0].team });
    f.push((v) => {
      const man = v.units.find((u) => u.id === RIFLE_A)!;
      if (o.keep) v.structures.push({ ...v.structures.find((s) => s.id === CORE)!, id: ID, def: 'keep', owner: 0, tx: 30, ty: 30, w: 3, h: 3, holder: -1, men: 0, ...o.keep });
      else v.units.push({ ...man, id: ID, def: 'skylifter', owner: o.lifter!, x: 31.5 * 4096, y: 31.5 * 4096, charge: o.charge ?? -1 });
      v.units.push(...(o.men ?? []).map((def, i): UnitView => ({ ...man, id: 90 + i, def, inside: ID, flags: UF.OWN | UF.INSIDE })));
    }, 20);
    f.push(undefined, 2);
    if (o.pointed) f.st.hover.entityId = ID;
    else if (o.pointed === undefined) f.st.selection.add(ID);
    const [e, layer] = [new EntityLayers(), new OverlayLayer()];
    e.draw(f.rc);
    layer.draw(f.rc);
    const m = f.rc.marks.items.slice(0, f.rc.marks.n).find((x) => x.id === ID)!;
    const p = paint(layer.layer.container);
    layer.destroy();
    e.destroy();
    // The row sits on the health bar, two px high, framed in ink.
    const up = o.charge === undefined ? 0 : 2;
    const row = (y: number) => Array.from({ length: 64 }, (_, i) => p.at(Math.round(m.cx) - 32 + i, Math.round(m.y0) + y - up)).map((c) => (c === P.white ? '#' : c === P.slate ? '.' : c === P.ink ? '|' : ' ')).join('').trim();
    expect(row(-5)).toBe(row(-6));
    if (row(-6)) expect([row(-7), row(-4).length >= row(-6).length]).toEqual(['|'.repeat(row(-6).length), true]);
    return row(-6).replaceAll('##', '#').replaceAll('..', '.').replaceAll('|', '');
  }

  it('one pip for everybody there is room for, filled for each who is in it', () => {
    expect(pips({ keep: { men: 3 } })).toBe('###.......');
    expect(pips({ keep: { men: 0 } })).toBe('..........');
    expect(pips({ keep: { men: 10 } })).toBe('##########');
    expect(pips({ lifter: 0, men: ['rifleman', 'rifleman'] })).toBe('##......');
    expect(pips({ lifter: 0, men: ['rifleman', 'rifleman'], charge: 80 })).toBe('##......');
  });

  it('only when it is selected or pointed at, and only of your side or nobody\'s', () => {
    expect(pips({ keep: { men: 3 }, pointed: true })).toBe('###.......');
    // One that is damaged has its bar, no more.
    for (const hp of [2000, 1000]) expect(pips({ keep: { men: 3, hp, maxHp: 2000 }, pointed: false })).toBe('');
    expect(pips({ keep: { men: 2, owner: 2 } })).toBe('##........');
    expect(pips({ keep: { owner: -1 } })).toBe('..........');
    expect(pips({ keep: { owner: 1, flags: SF.MANNED } })).toBe('');
    expect(pips({ keep: { owner: -1, holder: 1, flags: SF.MANNED } })).toBe('');
    expect(pips({ lifter: 2 })).toBe('');
  });
});

describe('how close an Arclight\'s comrades have to be (D-FAC-43)', () => {
  const lib = artFor(['arclight', 'coil_rover', 'rifleman'], true);
  const ID = 80;
  /** Is its ring there, 3 tiles around it? */
  function ring(def: string, o: { owner?: number; pointed?: boolean; selected?: number[] }): boolean {
    const f = renderSetup(lib);
    f.push((v) => v.units.push({ ...v.units.find((u) => u.id === RIFLE_A)!, id: ID, def, owner: o.owner ?? 0, x: 31.5 * 4096, y: 31.5 * 4096 }), 20);
    f.push(undefined, 2);
    f.frame(500);
    if (o.pointed) f.st.hover.entityId = ID;
    for (const id of o.selected ?? []) f.st.selection.add(id);
    const [e, layer] = [new EntityLayers(), new OverlayLayer()];
    e.draw(f.rc);
    layer.draw(f.rc);
    const p = paint(layer.layer.container);
    layer.destroy();
    e.destroy();
    const [x, y] = [31.5 * 16 - 3 * 16, 31.5 * 16];
    const lit = p.within(x - 1, y - 16, x + 2, y + 16, [P.foam]);
    expect(lit).toBeLessThan(25); // of 33: it is dotted
    return lit > 5;
  }

  it('shows when it is pointed at, or the only one selected', () => {
    expect([ring('arclight', { pointed: true }), ring('arclight', { selected: [ID] })]).toEqual([true, true]);
    // Not in a group, nor round anybody else, nor an enemy's.
    expect([ring('arclight', {}), ring('arclight', { selected: [ID, RIFLE_A] }), ring('arclight', { selected: [RIFLE_A] })]).toEqual([false, false, false]);
    expect([ring('coil_rover', { pointed: true }), ring('arclight', { pointed: true, owner: 1 })]).toEqual([false, false]);
  });
});

describe('how much is left in a battery (§15.5, D-CLIENT-65)', () => {
  const lib = artFor(['tesla_tank', 'rifleman'], true);
  const ID = 80;
  /**
   * The bar on top of the health bar of a unit: from left to right '#' = lit, '.' = not, in its frame; which colour is lit, and the
   * frame's; '' = there is none.
   */
  function bar(charge: number, o: { how?: 'selected' | 'pointed'; hp?: number; at?: number; calm?: boolean } = {}): [string, number, number] {
    const f = renderSetup(lib);
    f.st.settings = { ...f.st.settings, reduceFlashing: !!o.calm };
    f.push((v) => v.units.push({ ...v.units.find((u) => u.id === RIFLE_A)!, id: ID, def: 'tesla_tank', x: 31.5 * 4096, y: 31.5 * 4096, hp: o.hp ?? 750, maxHp: 750, charge }), 20);
    f.push(undefined, 2);
    f.frame(500 + (o.at ?? 0));
    if (o.how === 'pointed') f.st.hover.entityId = ID;
    else if (o.how) f.st.selection.add(ID);
    const [e, layer] = [new EntityLayers(), new OverlayLayer()];
    e.draw(f.rc);
    layer.draw(f.rc);
    const m = f.rc.marks.items.slice(0, f.rc.marks.n).find((x) => x.id === ID)!;
    const p = paint(layer.layer.container);
    layer.destroy();
    e.destroy();
    const w = Math.max(6, Math.min(16, m.x1 - m.x0));
    const [x, y] = [Math.round(m.cx - w / 2), Math.round(m.y0) - 5];
    const frame = p.at(x - 1, y);
    if (frame < 0 || p.at(x - 1, y - 1) !== frame || p.at(x + w, y) !== frame) return ['', -1, -1];
    expect([p.at(x + w, y - 1), p.at(x - 1, y + 1), p.at(x + w + 1, y)]).toEqual([frame, frame, frame]); // with the knob of a battery
    const row = Array.from({ length: w }, (_, i) => p.at(x + i, y));
    const lit = row.find((c) => c !== P.ink) ?? -1;
    return [row.map((c) => (c === lit ? '#' : c === P.ink ? '.' : '?')).join(''), lit, frame];
  }
  const share = (s: string) => Math.round((100 * [...s].filter((c) => c === '#').length) / s.length);

  it('shows over a unit that is selected or pointed at', () => {
    for (const how of ['selected', 'pointed'] as const) {
      expect(bar(100, { how })).toEqual(['#'.repeat(16), P.sky, P.ink]);
      const [row, color] = bar(50, { how });
      expect([share(row), row.startsWith('#'), color]).toEqual([50, true, P.sky]);
    }
    expect(bar(1, { how: 'selected' })[0]).toMatch(/^#\.+$/); // never quite empty before it is
    expect(bar(-1, { how: 'selected' })[0]).toBe('');
  });

  it('over any that is running low', () => {
    expect(bar(26)[0]).toBe('');
    expect(bar(26, { hp: 300 })[0]).toBe(''); // (a damaged one has its health bar, no more)
    for (const hp of [750, 300]) {
      const [row, color, frame] = bar(25, { hp });
      expect([share(row), color, frame]).toEqual([25, P.amber, P.ink]);
    }
  });

  it('an empty one blinks in red, or is just red with "Reduce flashing"', () => {
    const over = (calm: boolean) => Array.from({ length: 10 }, (_, i) => bar(0, { at: i * 100, calm }));
    expect(over(false).every(([row]) => row === '.'.repeat(16))).toBe(true);
    expect(new Set(over(false).map(([, , frame]) => frame))).toEqual(new Set([P.brightRed, P.ink]));
    expect(new Set(over(true).map(([, , frame]) => frame))).toEqual(new Set([P.brightRed]));
  });
});
