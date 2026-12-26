// What the client works out about Mass Drivers (§8.5.7, D-CLIENT-43): the lines from sender to catcher, and what a
// selected one says.
import '@fallpoint/shared';
import { MASS_DRIVER, structureDef } from '@fallpoint/shared';
import { SF, type OutpostView, type StructureView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { BARRACKS, CORE, setup } from '../../input/__tests__/helpers';
import { driverLines, driverState, holdings } from '../drivers';
import type { PlacementState } from '../state';

const MAIN = 1;
type Edit = (v: ViewSnapshot) => void;

function open(...edits: Edit[]) {
  const f = setup();
  const v = { ...f.client.view!, tick: 3, you: { ...f.client.view!.you } } as ViewSnapshot;
  v.structures = v.structures.slice();
  for (const e of edits) e(v);
  f.transport.views.emit(v);
  return f;
}
const add = (id: number, def: string, tx: number, ty: number, o: Partial<StructureView> = {}): Edit => (v) => {
  const [w, h] = structureDef(def).size;
  v.structures.push({ ...v.structures.find((s) => s.id === BARRACKS)!, id, def, tx, ty, w, h, ...o });
};
const driver = (id: number, tx: number, ty: number, o: Partial<StructureView> = {}) => add(id, 'mass_driver', tx, ty, o);
/** On an isolated Grid of its own. */
const far = (id: number, tx: number, ty: number, o: Partial<StructureView> = {}) => driver(id, tx, ty, { gridId: id, flags: SF.OWN | SF.ISOLATED, ...o });
const room = (cap: number): Edit => (v) => void (v.you.storageCap = cap * 1000);
const holds = (...list: OutpostView[]): Edit => (v) => void (v.you.outposts = list);

/** The lines, their ends in tiles (a driver's middle is 1.5 tiles in). */
const lines = (f: ReturnType<typeof open>, pl: PlacementState | null = null) =>
  driverLines(f.client, pl).map((l) => ({ from: [l.x0 / 16 - 1.5, l.y0 / 16 - 1.5], to: [l.x1 / 16 - 1.5, l.y1 / 16 - 1.5], ids: l.ids, link: l.link }));

function placing(f: ReturnType<typeof open>, tx: number, ty: number, o: { ok?: boolean; def?: string; ghosts?: PlacementState['ghosts'] } = {}): PlacementState {
  const def = o.def ?? 'mass_driver';
  const [w, h] = structureDef(def).size;
  const preview = { def, tx, ty, w, h, rot: 0, tiles: new Uint8Array(w * h), ok: o.ok ?? true, grid: true, reason: null };
  return { defId: def, rot: 0, lineStart: null, confirm: false, diagonal: false, ghosts: o.ghosts ?? [], preview, linePreview: [] };
}

describe('driverLines', () => {
  it('runs from every driver that sends to the one that catches', () => {
    const f = open(driver(70, 8, 4), far(80, 40, 10), far(81, 60, 50));
    expect(lines(f)).toEqual([
      { from: [40, 10], to: [8, 4], ids: [80, 70], link: true },
      { from: [60, 50], to: [40, 10], ids: [81, 80], link: true },
    ]);
  });

  it('shows no shots of a driver that is off, has no power, or belongs to somebody else', () => {
    const base = driver(70, 8, 4);
    expect(lines(open(base, far(80, 40, 10, { satisfaction: 0 })))).toEqual([]);
    expect(lines(open(base, far(80, 40, 10, { flags: SF.OWN | SF.ISOLATED | SF.OFF })))).toEqual([]);
    expect(lines(open(base, far(80, 40, 10, { state: 'building', gridId: 0 })))).toEqual([]);
    expect(lines(open(base, far(80, 40, 10, { owner: 1, flags: SF.HOSTILE })))).toEqual([]);
    expect(lines(open(driver(70, 8, 4, { satisfaction: 0 }), far(80, 40, 10)))).toEqual([]);
  });

  it('shows what one being placed would send or catch, as if all that is planned stood and had power', () => {
    // At an outpost, with one at the base.
    let f = open(driver(70, 8, 4, { satisfaction: 0 }));
    expect(lines(f, placing(f, 40, 10))).toEqual([{ from: [40, 10], to: [8, 4], ids: [-1, 70], link: true }]);
    // At the base (touching the Core), with one at an outpost and one of the plans out there.
    f = open(far(80, 40, 10), driver(81, 50, 40, { state: 'plan', gridId: 0, progress: 0 }));
    expect(lines(f, placing(f, 8, 4))).toEqual([
      { from: [40, 10], to: [8, 4], ids: [80, -1], link: true },
      { from: [50, 40], to: [8, 4], ids: [81, -1], link: true },
    ]);
    // Phones: the plans you haven't confirmed yet count too.
    f = open();
    const pl = placing(f, 40, 10, { ghosts: [{ def: 'mass_driver', tx: 8, ty: 4, rot: 0 }] });
    expect(lines(f, pl)).toEqual([{ from: [40, 10], to: [8, 4], ids: [-2, -1], link: true }]);
  });

  it('points a lone one towards your Core, as far as a shot goes', () => {
    const f = open();
    const near = driverLines(f.client, placing(f, 40, 4));
    expect(near).toEqual([{ x0: 41.5 * 16, y0: 5.5 * 16, x1: 6 * 16, y1: 6 * 16, ids: [-1, 0], link: false }]);
    const [l] = driverLines(f.client, placing(f, 61, 61));
    expect(Math.hypot(l.x1 - l.x0, l.y1 - l.y0) / 16).toBeCloseTo(MASS_DRIVER.range, 1);
    expect((l.y1 - l.y0) / (l.x1 - l.x0)).toBeCloseTo((6 - 62.5) / (6 - 62.5), 2);
    // Beside the Core there is nothing to point at.
    expect(driverLines(f.client, placing(f, 8, 4))).toEqual([]);
  });

  it('has nothing to say about other buildings, or a spot where it can\'t stand', () => {
    const f = open(driver(70, 8, 4), far(80, 40, 10));
    const standing = lines(f);
    expect(lines(f, placing(f, 30, 30, { def: 'barracks' }))).toEqual(standing);
    expect(lines(f, placing(f, 30, 30, { ok: false }))).toEqual(standing);
    expect(standing).toHaveLength(1);
  });

  it('is quiet while your Core is in the air', () => {
    const f = open(driver(70, 8, 4), far(80, 40, 10), (v) => {
      v.structures = v.structures.map((s) => (s.id === CORE ? { ...s, state: 'packed', gridId: 0 } : s));
    });
    expect(lines(f)).toEqual([]);
    expect(driverLines(f.client, placing(f, 30, 30))).toEqual([]);
  });
});

describe('driverState: what a selected driver is doing', () => {
  const state = (id: number, ...edits: Edit[]) => {
    const f = open(...edits);
    return driverState(f.client, f.client.structures.get(id)!);
  };

  it('catches on the Main Grid', () => {
    expect(state(70, driver(70, 8, 4))).toEqual({ k: 'catch', from: 0 });
    expect(state(70, driver(70, 8, 4), far(80, 40, 10), far(81, 30, 40))).toEqual({ k: 'catch', from: 2 });
  });

  it('sends from an outpost: what its Grid has most of, a full bundle or how far along one is', () => {
    const at = (items: OutpostView['items'], ...more: Edit[]) => state(80, driver(70, 8, 4), far(80, 40, 10), holds({ gridId: 80, items }, { gridId: 5, items: { gold: 90 } }), room(500), ...more);
    expect(at({ iron: 25, copper: 12, water: 90 })).toEqual({ k: 'send', home: true, mat: 'iron', have: 25, full: false });
    expect(at({ iron: 25, gold: 50 })).toEqual({ k: 'send', home: true, mat: 'gold', have: 50, full: false });
    expect(at({ water: 90 })).toEqual({ k: 'send', home: true, mat: null, have: 0, full: false });
    expect(at({})).toEqual({ k: 'send', home: true, mat: null, have: 0, full: false });
    // It keeps a bundle's worth of what a generator out there burns.
    const burner = add(82, 'combustion_generator', 43, 10, { gridId: 80, flags: SF.OWN | SF.ISOLATED });
    expect(at({ coal: 60, iron: 25 }, burner)).toMatchObject({ mat: 'iron', have: 25 });
    expect(at({ coal: 70 }, burner)).toMatchObject({ mat: 'coal', have: 30 });
    // By way of another outpost.
    expect(state(81, driver(70, 8, 4), far(80, 40, 10), far(81, 60, 50), holds({ gridId: 81, items: { iron: 41 } }))).toEqual({ k: 'send', home: false, mat: 'iron', have: 41, full: false });
  });

  it('says when your base has no room for what it would send', () => {
    const at = (items: OutpostView['items'], iron: number) =>
      state(80, driver(70, 8, 4), far(80, 40, 10), holds({ gridId: 80, items }), room(500), (v) => void (v.you.materials = { ...v.you.materials, iron: iron * 1000 }));
    expect(at({ iron: 50, copper: 45 }, 460)).toMatchObject({ mat: 'iron', have: 50, full: false });
    expect(at({ iron: 50, copper: 45 }, 461)).toMatchObject({ mat: 'copper', have: 45, full: false });
    expect(at({ iron: 50, copper: 30 }, 461)).toMatchObject({ mat: 'iron', have: 50, full: true });
    expect(at({ iron: 30, copper: 20 }, 461)).toMatchObject({ mat: 'copper', have: 20, full: false });
  });

  it('says when there is nowhere to send to', () => {
    expect(state(80, far(80, 40, 10))).toEqual({ k: 'none' });
    expect(state(80, driver(70, 8, 4, { satisfaction: 0 }), far(80, 40, 10))).toEqual({ k: 'none' });
  });

  it('is null for one without power or not built yet, for other buildings, and for those of others', () => {
    expect(state(80, driver(70, 8, 4), far(80, 40, 10, { satisfaction: 0 }))).toBeNull();
    expect(state(80, driver(70, 8, 4), driver(80, 40, 10, { state: 'building', gridId: 0 }))).toBeNull();
    expect(state(80, driver(80, 40, 10, { owner: 1, flags: SF.HOSTILE }))).toBeNull();
    expect(state(BARRACKS)).toBeNull();
  });
});

describe('holdings: what an isolated Grid of yours holds', () => {
  it('lists the most plentiful first, for every building on that Grid', () => {
    const f = open(add(90, 'depot', 40, 10, { gridId: 90, flags: SF.OWN | SF.ISOLATED }), holds({ gridId: 90, items: { copper: 30, iron: 120, gold: 7 } }));
    expect(holdings(f.client, f.client.structures.get(90)!)).toEqual([['iron', 120], ['copper', 30], ['gold', 7]]);
    expect(holdings(f.client, f.client.structures.get(BARRACKS)!)).toEqual([]);
    expect(f.client.structures.get(BARRACKS)!.gridId).toBe(MAIN);
  });
});
