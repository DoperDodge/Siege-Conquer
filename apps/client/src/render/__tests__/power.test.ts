// What the Voltwrights' power looks like on the ground (§15.5, D-CLIENT-62): the edge of the fields their machines run in, how far
// nodes, towers and a Discharge reach, and lines that hurt.
import '@fallpoint/shared';
import { PX_PER_TILE, structureDef, unitDef, type FactionId } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { SF, UF, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import type { PlacementState } from '../../game/state';
import { CORE, RIFLE_A } from '../../input/__tests__/helpers';
import { EntityLayers } from '../entities';
import { OverlayLayer, wireArcs } from '../overlays';
import { artFor, paint, renderSetup, structOf } from './helpers';

const lib = artFor(['core', 'power_node', 'conductor_tower', 'capacitor_bank', 'coil_rover', 'rifleman', 'barracks'], true);
const T = PX_PER_TILE;
const BANK = 90;
const ROVER = 91;

/** A building of yours (or `o.owner`'s) at a tile, for a snapshot. */
function put(v: ViewSnapshot, id: number, def: string, tx: number, ty: number, o: Partial<StructureView> = {}): void {
  const [w, h] = structureDef(def).size;
  const flags = (o.flags ?? 0) | (o.owner ? SF.HOSTILE : SF.OWN);
  v.structures = v.structures.filter((s) => s.id !== id).concat({ ...structOf(v, CORE), id, def, tx, ty, w, h, links: [], ...o, flags });
}
const rover = (v: ViewSnapshot, tx: number, ty: number, o: Partial<UnitView> = {}) => {
  const u = v.units.find((x) => x.id === RIFLE_A)!;
  v.units = v.units.filter((x) => x.id !== ROVER).concat({ ...u, id: ROVER, def: 'coil_rover', x: tx * 4096, y: ty * 4096, charge: 100, ...o });
};
const placing = (def: string, tx: number, ty: number): PlacementState => {
  const [w, h] = structureDef(def).size;
  return { defId: def, rot: 0, lineStart: null, confirm: false, diagonal: false, ghosts: [], linePreview: [], preview: { def, tx, ty, w, h, rot: 0, tiles: new Uint8Array(w * h), ok: true, grid: true, reason: null } };
};

/** One frame of the overlays for a player of that faction, and the marks they are drawn around. */
function open(edit: (v: ViewSnapshot) => void, o: { faction?: FactionId; select?: number[]; hover?: number; grid?: boolean; place?: PlacementState } = {}) {
  const f = renderSetup(lib);
  f.client.info!.players[0].faction = o.faction ?? 'voltwrights';
  f.client.info!.players[1].faction = 'voltwrights';
  f.push(edit);
  f.push(() => {}, 20);
  for (const id of o.select ?? []) f.st.selection.add(id);
  f.st.hover.entityId = o.hover ?? 0;
  f.st.overlays.grid = !!o.grid;
  f.st.placement = o.place ?? null;
  f.rc.cull = { x0: -4000, y0: -4000, x1: 4000, y1: 4000 };
  const [entities, layer] = [new EntityLayers(), new OverlayLayer()];
  entities.draw(f.rc);
  const frame = (ms = 0) => {
    f.frame(ms);
    entities.draw(f.rc);
    layer.draw(f.rc);
    return paint(layer.layer.container);
  };
  return { ...f, frame };
}

/** Pixels of a colour on a circle around (x, y), and how many tell that it goes all the way round. */
function onCircle(p: ReturnType<typeof paint>, x: number, y: number, r: number, color: number): number {
  let n = 0;
  const steps = 72;
  for (let i = 0; i < steps; i++) {
    const [cx, cy] = [Math.round(x + Math.cos((i / steps) * 2 * Math.PI) * r), Math.round(y + Math.sin((i / steps) * 2 * Math.PI) * r)];
    if (p.within(cx - 1, cy - 1, cx + 1, cy + 1, [color])) n++;
  }
  return n / steps;
}

describe('power fields', () => {
  const two = (v: ViewSnapshot) => {
    put(v, 80, 'power_node', 30, 30, { flags: SF.LIVE });
    put(v, 81, 'power_node', 38, 30, { flags: SF.LIVE });
    rover(v, 40, 50);
  };
  const EDGE = [P.sky, P.foam];

  it('have one line around all of them, for whoever runs on a battery and with the Grid overlay', () => {
    for (const how of [{ select: [ROVER] }, { grid: true }]) {
      const p = open(two, how).frame();
      const r = 11.2 * T;
      const y = Math.round(30.5 * T);
      for (const x of [30.5 * T - r, 38.5 * T + r]) expect(p.within(Math.round(x) - 1, y - 3, Math.round(x) + 1, y + 3, EDGE)).toBeGreaterThan(4);
      // Nothing between the two, where each would end by itself.
      for (const x of [30.5 * T + r, 38.5 * T - r]) expect(p.within(Math.round(x) - 2, y - 20, Math.round(x) + 2, y + 20, EDGE)).toBe(0);
    }
  });

  it('nobody else is shown them', () => {
    for (const select of [[], [RIFLE_A]]) expect(open(two, { select }).frame().count(P.sky)).toBe(0);
  });

  it('go round a Coil Rover once it is parked', () => {
    const at = (flags: number) => {
      const f = open((v) => rover(v, 40, 50, { flags: UF.OWN | UF.SELECTABLE | flags }), { select: [ROVER] });
      return onCircle(f.frame(), 40 * T, 50 * T, unitDef('coil_rover').pylon!.radius * T, P.sky);
    };
    expect(at(UF.PYLON)).toBeGreaterThan(0.8);
  });

  it('little lights run along the edge', () => {
    const f = open(two, { select: [ROVER] });
    const foam = () => [...f.frame(100).px].filter(([, c]) => c === P.foam).map(([k]) => k).join(' ');
    const seen = [foam(), foam(), foam()];
    expect(new Set(seen).size).toBe(3);
    expect(seen[0].length).toBeGreaterThan(20);
  });
});

describe('how far a node reaches', () => {
  it('shows with the Grid overlay: one without power has a ring of its own, live ones the edge of the field', () => {
    const at = (flags: number, faction: FactionId = 'voltwrights') => open((v) => put(v, 80, 'power_node', 30, 30, { flags }), { grid: true, faction }).frame();
    const ring = (p: ReturnType<typeof paint>, r: number) => onCircle(p, 30.5 * T, 30.5 * T, r * T, P.sky);
    expect(ring(at(0), 11.2)).toBeGreaterThan(0.8);
    expect(ring(at(SF.LIVE), 11.2)).toBeGreaterThan(0.8);
    expect(ring(at(0, 'plunder'), 7)).toBeGreaterThan(0.8);
    // A dotted ring has about half the pixels of a line.
    expect(at(0).count(P.sky)).toBeLessThan(0.7 * at(SF.LIVE).count(P.sky));
  });

  it('and while it is being placed', () => {
    const ring = (def: string, faction: FactionId, r: number) => {
      const [w, h] = structureDef(def).size;
      return onCircle(open(() => {}, { faction, place: placing(def, 30, 30) }).frame(), (30 + w / 2) * T, (30 + h / 2) * T, r * T, P.sky);
    };
    expect(ring('power_node', 'voltwrights', 11.2)).toBeGreaterThan(0.8);
    expect(ring('power_node', 'plunder', 7)).toBeGreaterThan(0.8);
    expect(ring('conductor_tower', 'voltwrights', 25.6)).toBeGreaterThan(0.8);
  });
});

it('a Conductor Tower claims more ground while the Main Grid has all the power it needs', () => {
  const ring = (satisfaction: number, r: number) => {
    const at = open((v) => void (v.you.power = { gen: 0, demand: 0, stored: 0, cap: 0, satisfaction }), { place: placing('conductor_tower', 30, 30) });
    return onCircle(at.frame(), 31 * T, 31 * T, r * 18 * 0.8 * T, P.aquaLight) > 0.8;
  };
  expect([ring(1000, 1.2), ring(1000, 1), ring(990, 1.2), ring(990, 1)]).toEqual([true, false, false, true]);
});

describe('how far a Discharge goes', () => {
  const seen = (o: Parameters<typeof open>[1], color: number, s: Partial<StructureView> = {}) => {
    const p = open((v) => put(v, BANK, 'capacitor_bank', 30, 30, s), o).frame();
    return onCircle(p, 31.5 * T, 31.5 * T, 8 * T, color) > 0.8;
  };

  it('shows around the bank that is selected, pointed at or being placed', () => {
    expect([seen({ select: [BANK] }, P.mist), seen({ hover: BANK }, P.mist), seen({}, P.mist)]).toEqual([true, true, false]);
    expect(onCircle(open(() => {}, { place: placing('capacitor_bank', 30, 30) }).frame(), 31.5 * T, 31.5 * T, 8 * T, P.mist)).toBeGreaterThan(0.8);
  });

  it('an enemy\'s in red, and none for one that isn\'t finished', () => {
    expect(seen({ hover: BANK }, P.brightRed, { owner: 1 })).toBe(true);
    expect([seen({ select: [BANK] }, P.mist, { state: 'building' }), seen({ select: [BANK] }, P.mist, { state: 'plan' })]).toEqual([false, false]);
  });
});

describe('live wires', () => {
  /** Two seconds of the line between two buildings of one owner: the bright pixels beside it, frame by frame. */
  function wire(o: { a?: string; b?: string; flags?: number; owner?: number; calm?: boolean } = {}) {
    const [a, b] = [o.a ?? 'power_node', o.b ?? 'power_node'];
    const both = { flags: o.flags ?? SF.LIVE, owner: o.owner ?? 0 };
    const f = open((v) => {
      put(v, 80, a, 30, 30, { ...both, links: [81] });
      put(v, 81, b, 40, 36, { ...both, links: [80] });
    });
    f.st.settings = { ...f.st.settings, reduceFlashing: !!o.calm };
    const [ax, ay, bx, by] = [30 + structureDef(a).size[0] / 2, 30 + structureDef(a).size[1] / 2, 40 + structureDef(b).size[0] / 2, 36 + structureDef(b).size[1] / 2].map((t) => t * T);
    const len = Math.hypot(bx - ax, by - ay);
    const spot = (key: string) => {
      const [x, y] = key.split(',').map(Number);
      return { along: ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len / len, off: Math.abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / len };
    };
    return Array.from({ length: 40 }, () => [...f.frame(50).px].filter(([, c]) => c === P.white || c === P.foam).map(([k]) => spot(k)).filter((p) => p.off > 0.8 && p.off < 12));
  }
  const changes = (seen: ReturnType<typeof wire>) => seen.filter((s, i) => i && JSON.stringify(s) !== JSON.stringify(seen[i - 1])).length;

  it('crackle all along the line and close to it, whoever they belong to', () => {
    for (const owner of [0, 1]) {
      const seen = wire({ owner });
      expect(Math.min(...seen.map((s) => s.length))).toBeGreaterThan(8);
      const all = seen.flat();
      expect(Math.max(...all.map((p) => p.off))).toBeLessThan(3.5);
      for (let k = 0; k < 8; k++) expect(all.some((p) => p.along >= k / 8 && p.along < (k + 1) / 8), `${k}`).toBe(true);
      expect(changes(seen)).toBeGreaterThan(15);
    }
  });

  it('a line without power, or one that doesn\'t hurt, is as calm as any other', () => {
    expect(wire({ flags: 0 }).flat()).toEqual([]);
    expect(wire({ b: 'core' }).flat()).toEqual([]);
    expect(wire({ b: 'barracks' }).flat()).toEqual([]);
  });

  it('their arcs keep off both ends, and a very short wire has none', () => {
    const along = (len: number) => {
      const at: number[] = [];
      for (let slot = 0; slot < 300; slot++) wireArcs(0, 0, 0, len, slot, (_x, y0, _y, y1) => at.push(y0, y1));
      return at;
    };
    const at = along(90);
    expect([Math.min(...at) >= 4, Math.min(...at) < 6, Math.max(...at) <= 86, Math.max(...at) > 82]).toEqual([true, true, true, true]);
    expect([along(20).length > 0, along(13).length]).toEqual([true, 0]);
  });

  it('they change twice a second at most with "Reduce flashing"', () => {
    const seen = wire({ calm: true });
    expect(Math.min(...seen.map((s) => s.length))).toBeGreaterThan(8);
    expect(changes(seen)).toBeGreaterThan(1);
    expect(changes(seen)).toBeLessThanOrEqual(4);
  });
});
