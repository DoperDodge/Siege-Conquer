// Mass Drivers on screen (§8.5.7, D-CLIENT-43): bundles in flight, what happens to them, and the lines that show where
// drivers fire, in the world and on the Tactical View.
import { MATERIALS, SUB_PER_TILE } from '@fallpoint/shared';
import { BUNDLE_KEY } from '@fallpoint/shared/art/index';
import { P } from '@fallpoint/shared/data/palette';
import { SF, type ProjectileView, type StructureView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { EffectsLayer } from '../effects';
import { OverlayLayer } from '../overlays';
import { TacticalView } from '../tactical';
import { computeView } from '../view';
import { artFor, fx, paint, renderSetup, type Painted } from './helpers';

const lib = artFor(['mass_driver'], true);
type Edit = (v: ViewSnapshot) => void;

/** A bundle whose middle is at tile (tx, ty). */
const bundle = (tx: number, ty: number, o: Partial<ProjectileView> = {}): ProjectileView => ({ id: 900, owner: 0, weapon: 'bundle_copper', x: tx * SUB_PER_TILE, y: ty * SUB_PER_TILE, dir: 0, arcH: 0, ...o });
const COPPER = [P.peach, P.orangeLight, P.copper];

describe('a bundle in the world', () => {
  function flying(...list: ProjectileView[]) {
    const f = renderSetup(lib);
    const e = new EffectsLayer();
    for (let i = 0; i < 3; i++) {
      f.push((v) => {
        v.projectiles = list;
      });
      e.draw(f.rc, [], 0);
    }
    return { f, e, draw: () => (e.draw(f.rc, [], 0), paint(e.layer.container)) };
  }

  it("is a bale in its material's colours with a strap in its owner's, over its shadow", () => {
    const { f, draw } = flying(bundle(20, 20, { arcH: 40 }));
    const p = draw();
    // The bale, 40 px up.
    expect(p.within(315, 276, 324, 283)).toBeGreaterThan(60);
    expect(p.within(315, 276, 324, 283, COPPER)).toBeGreaterThan(20);
    expect(p.within(315, 276, 324, 283, f.rc.ramp(0).indices.slice(1))).toBeGreaterThan(6);
    // The shadow, and nothing in between.
    expect(p.within(312, 318, 328, 323, [P.night])).toBeGreaterThan(5);
    expect(p.within(300, 285, 340, 317)).toBe(0);
    const foe = flying(bundle(20, 20, { owner: 1 }));
    expect(foe.draw().count(foe.f.rc.ramp(1).indices[2])).toBeGreaterThan(0);
  });

  it('exists for everything that can be sent, and rolls', () => {
    const f = renderSetup(lib);
    for (const m of [...MATERIALS.filter((x) => x !== 'water'), 'gold']) expect(f.rc.frames.frames(BUNDLE_KEY, m), m).toBeGreaterThan(1);
    const g = flying(bundle(20, 20));
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      seen.add(g.draw().region(310, 310, 330, 330));
      g.f.frame(40);
    }
    expect(seen.size).toBeGreaterThan(2);
  });
});

describe('what happens to bundles', () => {
  /** What an event at tile (20, 20) draws in the first moment, in the world. */
  function after(id: string, seen: ProjectileView[] = []): Painted {
    const f = renderSetup(lib);
    const e = new EffectsLayer();
    f.push((v) => void (v.projectiles = seen));
    e.draw(f.rc, [], 0);
    f.push((v) => {
      v.projectiles = [];
      v.events = [fx(id, 20, 20)];
    });
    e.draw(f.rc, [], 0);
    f.frame(120);
    e.draw(f.rc, [], 0);
    return paint(e.layer.container);
  }
  const FLARE = 'fx/flare';

  it('sparks as it is fired, glitters as it is caught, breaks as it falls', () => {
    const f = renderSetup(lib);
    expect(f.rc.frames.frames(FLARE, 'play')).toBeGreaterThan(0);
    const plain = after('something_new').region(300, 280, 340, 340); // the flare of unknown events
    for (const id of ['bundle_out', 'bundle_in', 'bundle_crash', 'bundle_down', 'flak_burst']) {
      const p = after(id);
      expect(p.count(), id).toBeGreaterThan(3);
      expect(p.region(300, 280, 340, 340), id).not.toBe(plain);
    }
    expect(after('bundle_in').within(280, 270, 360, 350, [P.yellow, P.paleYellow, P.amber, P.white])).toBeGreaterThan(2);
  });

  it('bursts up where it was flying, not on the ground under it', () => {
    const near = bundle(20.2, 20, { arcH: 40 });
    for (const id of ['bundle_down', 'flak_burst', 'intercept']) {
      const p = after(id, [near, bundle(40, 40, { id: 901, arcH: 10 })]);
      expect(p.within(290, 255, 350, 300), id).toBeGreaterThan(3);
      expect(p.within(312, 312, 328, 328), id).toBe(0);
    }
  });
});

describe('the lines between drivers', () => {
  const struct = (id: number, tx: number, ty: number, o: Partial<StructureView> = {}): Edit => (v) => {
    v.structures.push({ ...v.structures.find((s) => s.def === 'barracks' && s.owner === 0)!, id, def: 'mass_driver', tx, ty, w: 3, h: 3, ...o });
  };
  const outpost = (id: number, tx: number, ty: number) => struct(id, tx, ty, { gridId: id, flags: SF.OWN | SF.ISOLATED });
  /** One at the Core (8..10, 4..6), one that sends to it from the east on the same row (30..32, 4..6), one from the south. */
  const NETWORK = [struct(70, 8, 4), outpost(80, 30, 4), outpost(81, 8, 40)];
  const place = (f: ReturnType<typeof renderSetup>, tx: number, ty: number) => {
    f.st.placement = {
      defId: 'mass_driver', rot: 0, lineStart: null, confirm: false, diagonal: false, ghosts: [], linePreview: [],
      preview: { def: 'mass_driver', tx, ty, w: 3, h: 3, rot: 0, tiles: new Uint8Array(9), ok: true, grid: true, reason: null },
    };
  };
  function overlay(...edits: Edit[]) {
    const f = renderSetup(lib);
    f.push((v) => {
      for (const e of edits) e(v);
    });
    const o = new OverlayLayer();
    const draw = () => (o.draw(f.rc), paint(o.layer.container));
    /** Pixels of a line on the row or column through the drivers' middles, clear of both. */
    const east = (p: Painted, colors?: number[]) => p.within(12 * 16, 88, 29 * 16, 88, colors);
    const south = (p: Painted, colors?: number[]) => p.within(152, 8 * 16, 152, 39 * 16, colors);
    return { f, draw, east, south };
  }

  it('show with the Grid overlay on, and only then', () => {
    const { f, draw, east, south } = overlay(...NETWORK);
    expect(east(draw())).toBe(0);
    f.st.overlays.grid = true;
    const p = draw();
    const mine = f.rc.ramp(0).indices.slice(2);
    expect(east(p, mine)).toBeGreaterThan(60);
    expect(south(p, mine)).toBeGreaterThan(120);
  });

  it('show for the driver you have selected or point at: its own', () => {
    const { f, draw, east, south } = overlay(...NETWORK);
    f.st.selection.add(80);
    expect(east(draw())).toBeGreaterThan(60);
    expect(south(draw())).toBe(0);
    f.st.selection.clear();
    f.st.hover.entityId = 70; // the one that catches: all that send to it
    expect(east(draw())).toBeGreaterThan(60);
    expect(south(draw())).toBeGreaterThan(120);
  });

  it('run towards the one that catches', () => {
    const { f, draw } = overlay(...NETWORK);
    f.st.overlays.grid = true;
    const row = () => {
      const p = draw();
      return Array.from({ length: 40 }, (_, k) => (p.at(20 * 16 + k, 88) >= 0 ? 1 : 0));
    };
    // The pattern of dashes moves west (to the Core) from one moment to the next.
    const a = row();
    f.frame(100);
    const b = row();
    const shift = (d: number) => a.slice(12, 28).every((v, k) => v === b[k + 12 - d]);
    const moved = [1, 2, 3, 4].filter(shift);
    expect(moved.length).toBeGreaterThan(0);
    expect(shift(-moved[0])).toBe(false);
  });

  it('show what a driver being placed would send or catch, and how far it reaches', () => {
    const { f, draw, east } = overlay(struct(70, 8, 4));
    place(f, 30, 4);
    const p = draw();
    expect(east(p, [P.foam, P.white])).toBeGreaterThan(60);
    // 60 tiles around its middle (31.5, 5.5): the ring crosses the row of the middle at 31.5 − 60 and 31.5 + 60 tiles.
    f.rc.cull = { x0: -2000, y0: -2000, x1: 4000, y1: 4000 };
    const q = draw();
    expect(q.within(504 + 959, 60, 504 + 961, 116, [P.mist])).toBeGreaterThan(3);
    // Nothing to send to yet: towards the Core.
    const g = overlay();
    place(g.f, 30, 4);
    expect(g.f.client.core()).toMatchObject({ tx: 4, ty: 4, w: 4, h: 4 });
    const r = g.draw();
    expect(r.within(9 * 16, 88, 29 * 16, 96, [P.mist])).toBeGreaterThan(60);
    expect(r.within(9 * 16, 80, 29 * 16, 100, [P.foam])).toBe(0);
  });

  function tactical(edit: Edit, set?: (f: ReturnType<typeof renderSetup>) => void) {
    const f = renderSetup(lib, { zoom: 0 });
    f.push((v) => {
      v.units = [];
      edit(v);
    });
    set?.(f);
    const { camera, screen, hudScale } = f.st;
    computeView(f.rc.geom, screen.w, screen.h, camera.x, camera.y, camera.zoom, hudScale, camera.tacticalPx);
    const t = new TacticalView();
    t.draw(f.rc);
    const p = paint(t.root.children[1] as Parameters<typeof paint>[0]);
    t.destroy();
    const g = f.rc.geom;
    return { f, p, k: g.scale, x: (tx: number) => g.originX + Math.floor(tx * g.scale), y: (ty: number) => g.originY + Math.floor(ty * g.scale) };
  }
  const network: Edit = (v) => {
    for (const e of NETWORK) e(v);
  };

  it('show on the Tactical View in the same cases', () => {
    // One dot every four pixels.
    const lineAt = (t: ReturnType<typeof tactical>) => t.p.within(t.x(19), t.y(5.5) - 1, t.x(29), t.y(5.5) + 1);
    expect(lineAt(tactical(network))).toBe(0);
    expect(lineAt(tactical(network, (f) => void (f.st.overlays.grid = true)))).toBeGreaterThan(3);
    expect(lineAt(tactical(network, (f) => void f.st.selection.add(80)))).toBeGreaterThan(3);
    expect(lineAt(tactical(network, (f) => void f.st.selection.add(81)))).toBe(0);
    expect(lineAt(tactical(NETWORK[0], (f) => place(f, 30, 4)))).toBeGreaterThan(3);
  });

  it("show your bundles on the Tactical View, in their owner's colour", () => {
    const t = tactical((v) => {
      v.structures = [];
      v.projectiles = [bundle(20, 30), bundle(50, 30, { id: 901, owner: 1 }), bundle(40, 30, { id: 902, weapon: 'plasma_mortar' })];
    });
    const near = (tx: number, c: number) => t.p.within(t.x(tx) - 4, t.y(30) - 4, t.x(tx) + 4, t.y(30) + 4, [c]);
    expect(near(20, t.f.rc.ramp(0).indices[3])).toBeGreaterThan(0);
    expect(near(50, t.f.rc.ramp(1).indices[3])).toBeGreaterThan(0);
    expect(t.p.within(t.x(40) - 4, t.y(30) - 4, t.x(40) + 4, t.y(30) + 4)).toBe(0);
  });
});
