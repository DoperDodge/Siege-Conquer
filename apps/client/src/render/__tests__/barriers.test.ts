// Energy Barrier beams on screen (§10.1, D-CLIENT-42): the curtain in the world, the line on the Tactical View, and the
// beams a planned emitter would hold.
import { SUB_PER_TILE } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { previewPlacement } from '@fallpoint/shared/net/placement';
import type { BeamView, StructureView, UnitView, ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { EntityLayers } from '../entities';
import { OverlayLayer } from '../overlays';
import { TacticalView } from '../tactical';
import { computeView } from '../view';
import { artFor, paint, renderSetup, type Painted } from './helpers';

const lib = artFor(['energy_barrier', 'battle_tank'], true);
const S = SUB_PER_TILE;
const mid = (t: number) => t * S + S / 2;
const beam = (x0: number, y0: number, x1: number, y1: number, o: Partial<BeamView> = {}): BeamView => ({ owner: 0, x0: mid(x0), y0: mid(y0), x1: mid(x1), y1: mid(y1), since: 0, ...o });
/** Emitters on (10,10) and (14,10): px 168 to 231, the ground line at y = 168. */
const EAST = beam(10, 10, 14, 10);
/** Emitters on (10,10) and (10,14). */
const SOUTH = beam(10, 10, 10, 14);
const RAILS = [159, 163, 166];

function world(...list: BeamView[]) {
  const f = renderSetup(lib);
  const unit: UnitView = f.client.view!.units.find((u) => u.owner === 1)!;
  const e = new EntityLayers();
  const show = (edit: (v: ViewSnapshot) => void, ticks = 1) =>
    f.push((v) => {
      v.units = [];
      v.structures = [];
      edit(v);
    }, ticks);
  const draw = (): Painted => {
    e.track(f.rc);
    e.draw(f.rc);
    return paint(e.ground.container);
  };
  const beams = (l: BeamView[], events: ViewEvent[] = []) =>
    show((v) => {
      v.you.beams = l;
      v.events = events;
    });
  beams(list);
  return { ...f, unit, show, draw, beams };
}

const down = (b: BeamView): ViewEvent => ({ t: 'fx', id: 'beam_down', x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, owner: b.owner }) as ViewEvent;
const height = (p: Painted): number => {
  const b = p.box();
  return b ? b.y1 - b.y0 + 1 : 0;
};

describe('a beam in the world', () => {
  it("is a curtain in its owner's colours between emitters west and east of each other", () => {
    const f = world(EAST);
    const p = f.draw();
    expect(p.box()).toEqual({ x0: 168, y0: 159, x1: 231, y1: 167 });
    expect(p.within(168, 159, 231, 159)).toBe(64); // an unbroken upper edge
    const colors = (q: Painted) => new Set(q.px.values());
    for (const c of colors(p)) expect([P.white, ...f.rc.ramp(0).indices]).toContain(c);
    f.beams([{ ...EAST, owner: 1 }]);
    for (const c of colors(f.draw())) expect([P.white, ...f.rc.ramp(1).indices]).toContain(c);
  });

  it('is a narrow strip, seen edge-on, between emitters north and south of each other', () => {
    const p = world(SOUTH).draw();
    expect(p.box()).toEqual({ x0: 166, y0: 162, x1: 170, y1: 225 });
    expect(p.within(168, 162, 168, 225)).toBe(64);
  });

  it('ends where your sight ends', () => {
    expect(world({ ...EAST, x0: 11 * S, x1: 13 * S }).draw().box()).toMatchObject({ x0: 176, x1: 207 });
    expect(world({ ...SOUTH, y0: 12 * S }).draw().box()).toMatchObject({ y0: 186, y1: 225 });
  });

  it('stands in front of what is behind it and behind what is in front of it', () => {
    const tank = (y: number) => {
      const f = world(EAST);
      const at = { ...f.unit, owner: 1, def: 'battle_tank', x: 200 * 256, y: y * 256 };
      f.show((v) => {
        v.you.beams = [EAST];
        v.units = [at];
      });
      const p = f.draw();
      const body = [...f.rc.ramp(1).indices, P.ink];
      expect(p.within(190, y - 8, 210, y + 8, body)).toBeGreaterThan(20); // it is there
      return RAILS.map((r) => p.within(168, r, 231, r, body));
    };
    expect(tank(162)).toEqual([0, 0, 0]);
    expect(tank(174)[2]).toBeGreaterThan(4);
  });

  it('sends pulses along that run on from piece to piece, wherever the visible part starts', () => {
    const whites = (p: Painted) => {
      const out: number[] = [];
      for (let x = 168; x <= 231; x++) if (p.at(x, RAILS[0]) === P.white) out.push(x);
      return out;
    };
    const f = world(EAST, { ...EAST, y0: mid(20), y1: mid(20), x0: 11 * S });
    const all = whites(f.draw());
    expect(all.length).toBeGreaterThanOrEqual(4);
    expect(new Set(all.map((x) => x % 24)).size).toBe(2); // two pixels wide, 24 px apart
    const cut = f.draw();
    for (let x = 176; x <= 231; x++) expect(cut.at(x, RAILS[0] + 160)).toBe(cut.at(x, RAILS[0]));
    f.frame(250);
    expect(whites(f.draw())).not.toEqual(all); // they move
  });

  it('shoots up from the ground when it rises', () => {
    const f = world();
    const since = f.client.view!.tick + 1;
    const b = { ...EAST, since };
    const seen: number[] = [];
    for (let i = 0; i < 14; i++) {
      f.beams([b]);
      seen.push(height(f.draw()));
    }
    expect(seen).toEqual([...seen].sort((x, y) => x - y)); // it only grows
    expect(seen[0]).toBeLessThan(9);
    expect(seen.some((h) => h > 0 && h < 9)).toBe(true);
    expect(seen[13]).toBe(9);
  });

  it('fizzles out when it drops, and is gone at once when it only goes out of sight', () => {
    const f = world(EAST, SOUTH);
    const full = f.draw().count();
    f.beams([SOUTH], [down(EAST)]);
    const left = f.draw();
    const only = world(SOUTH).draw().count();
    expect(left.count()).toBeLessThan(full);
    expect(left.count()).toBeGreaterThan(only + 20);
    f.frame(400);
    expect(f.draw().count()).toBeLessThan(only + 5);
    f.beams([]);
    expect(f.draw().count()).toBe(0);
  });
});

describe('beams on the Tactical View', () => {
  it("are lines in their owner's colour from emitter to emitter", () => {
    const f = renderSetup(lib, { zoom: 0 });
    const lines = (list: BeamView[]) => {
      f.push((v) => {
        v.units = [];
        v.structures = [];
        v.you.beams = list;
        // (Nobody's ground: no outline round it.)
        v.you.buildable = null;
        v.you.buildableVersion = 99;
      });
      const t = new TacticalView();
      const { camera, screen, hudScale } = f.st;
      computeView(f.rc.geom, screen.w, screen.h, camera.x, camera.y, camera.zoom, hudScale, camera.tacticalPx);
      t.draw(f.rc);
      const p = paint(t.root.children[1] as Parameters<typeof paint>[0]);
      t.destroy();
      return p;
    };
    const g = f.rc.geom;
    const p = lines([EAST, { ...SOUTH, owner: 1 }]);
    const x = (t: number) => g.originX + Math.floor((t + 0.5) * g.scale);
    const y = (t: number) => g.originY + Math.floor((t + 0.5) * g.scale);
    expect(p.at(x(12), y(10))).toBe(f.rc.ramp(0).indices[3]);
    expect(p.at(x(10), y(12))).toBe(f.rc.ramp(1).indices[3]);
    expect(p.at(x(15), y(10))).toBe(-1);
    expect(lines([]).count()).toBe(0);
  });
});

describe('placing an emitter', () => {
  const post = (id: number, tx: number, ty: number, o: Partial<StructureView> = {}) => (v: ViewSnapshot) => {
    v.structures.push({ ...v.structures.find((s) => s.def === 'barracks' && s.owner === 0)!, id, def: 'energy_barrier', tx, ty, w: 1, h: 1, ...o });
  };
  function placing(tx: number, ty: number, ...posts: ((v: ViewSnapshot) => void)[]) {
    const f = renderSetup(lib);
    f.push((v) => {
      for (const p of posts) p(v);
    });
    const preview = previewPlacement(f.client.info!, f.client.view!, 'energy_barrier', tx, ty, 0);
    expect(preview.ok).toBe(true);
    f.st.placement = { defId: 'energy_barrier', rot: 0, lineStart: null, confirm: false, diagonal: false, ghosts: [], preview, linePreview: [] };
    const o = new OverlayLayer();
    const draw = () => {
      o.draw(f.rc);
      return paint(o.layer.container);
    };
    return { f, draw };
  }
  const mine = (f: ReturnType<typeof placing>['f']) => f.rc.ramp(0).indices.slice(2);

  it('shows the beam it would hold with an emitter in line', () => {
    const { f, draw } = placing(34, 30, post(80, 30, 30));
    const p = draw();
    // Between the two tiles, above the ground line (y = 30.5 tiles).
    expect(p.within(31 * 16, 30 * 16 - 1, 34 * 16 - 1, 30 * 16 + 7, mine(f))).toBeGreaterThan(60);
    expect(p.within(35 * 16 + 2, 30 * 16, 41 * 16, 30 * 16 + 15, mine(f))).toBe(0);
  });

  it('shows how far a second one may stand while there is none', () => {
    const { f, draw } = placing(34, 30);
    const p = draw();
    const row = (x0: number, x1: number) => p.within(x0 * 16, 30 * 16 + 8, x1 * 16 - 1, 30 * 16 + 8, [P.mist]);
    expect(row(35, 41)).toBeGreaterThan(20);
    expect(row(28, 34)).toBeGreaterThan(20);
    expect(p.within(43 * 16, 30 * 16, 50 * 16, 31 * 16, [P.mist])).toBe(0);
    expect(p.within(35 * 16, 30 * 16 - 1, 41 * 16 - 1, 30 * 16 + 7, mine(f))).toBe(0);
  });

  it('shows the beams between plans you have not confirmed yet', () => {
    const { f, draw } = placing(34, 34);
    f.st.placement!.ghosts = [{ def: 'energy_barrier', tx: 30, ty: 34, rot: 0 }, { def: 'energy_barrier', tx: 30, ty: 30, rot: 0 }];
    const p = draw();
    expect(p.within(31 * 16, 34 * 16 - 1, 34 * 16 - 1, 34 * 16 + 7, mine(f))).toBeGreaterThan(60);
    expect(p.within(30 * 16 + 6, 31 * 16, 30 * 16 + 10, 34 * 16 - 1, mine(f))).toBeGreaterThan(60);
  });
});
