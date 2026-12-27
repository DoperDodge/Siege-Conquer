// Places of yours to reach, marked in the world and in the Tactical View (D-CLIENT-33): an Exile's Derelict Cores and
// its reboot (§13.5), your commander's salvage (§13.4), and where your Core Relaunch comes down (§13.8). Drawn by the
// real passes on a real client, then checked pixel by pixel (helpers.ts paint).
import '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { FOG_SHROUD, FOG_VISIBLE, SF, type StructureView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { aimState } from '../../game/aim';
import { COMMANDER, CORE } from '../../input/__tests__/helpers';
import { AimLayer } from '../aim';
import { BrMarks } from '../brmarks';
import { framePerimeter } from '../shapes';
import { TacticalView } from '../tactical';
import { computeView } from '../view';
import { artFor, paint, renderSetup, structOf, type RenderFixture } from './helpers';

const lib = artFor(['core']);
afterAll(() => lib.destroy());

const TILE = 16;
const SITES = [
  { type: 'derelict_core', tx: 30, ty: 10, w: 4, h: 4 },
  { type: 'derelict_core', tx: 10, ty: 40, w: 4, h: 4 },
];

function derelict(id: number, tx: number, ty: number, def = 'derelict_core', w = 4, h = 4): StructureView {
  return { id, owner: -1, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 500, maxHp: 500, flags: SF.NEUTRAL, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 0, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest' };
}

function fixture(o: Parameters<typeof renderSetup>[1] = {}): RenderFixture {
  const f = renderSetup(lib, o);
  (f.client.info as { sites: unknown }).sites = SITES;
  return f;
}

const exile = (channel = -1) => (v: ViewSnapshot) => {
  v.you.exile = { untilTick: v.tick + 600, channel };
  v.fog = v.fog!.slice().fill(FOG_SHROUD);
};
const commanderAt = (v: ViewSnapshot, tx: number, ty: number) => {
  const u = v.units.find((x) => x.id === COMMANDER)!;
  u.x = (tx * TILE + 8) * 256;
  u.y = (ty * TILE + 8) * 256;
};

describe('Exile and salvage marks (render/brmarks.ts)', () => {
  const draw = (f: RenderFixture) => {
    const m = new BrMarks();
    m.draw(f.rc);
    const p = paint(m.layer.container);
    m.destroy();
    return p;
  };
  /** Box px of a site. */
  const box = (s: { tx: number; ty: number }) => ({ x: s.tx * TILE, y: s.ty * TILE });

  it('nothing without an Exile', () => {
    const f = fixture();
    f.push();
    const p = draw(f);
    expect(p.count(P.aqua) + p.count(P.aquaLight) + p.count(P.brightGreen)).toBe(0);
  });

  it('every open Derelict Core gets brackets and a dotted box round the ground you can reboot from', () => {
    const f = fixture();
    f.push(exile());
    const p = draw(f);
    for (const s of SITES) {
      const { x, y } = box(s);
      // The dotted box: one tile out all round (DERELICT.rangeTiles).
      expect(p.within(x - 16, y - 16, x + 79, y + 79, [P.aqua])).toBe(190);
      expect([p.at(x - 16, y - 16), p.at(x + 79, y + 79)]).toEqual([P.aqua, P.aqua]);
      // Corner brackets hug the footprint.
      expect(p.within(x - 5, y - 5, x + 68, y + 68, [P.aquaLight])).toBeGreaterThan(40);
      expect(p.within(x, y, x + 63, y + 63)).toBe(0); // the Derelict Core itself stays clear
    }
    expect(p.count(P.brightGreen)).toBe(0);
    // One seen to be gone loses its mark.
    f.push((v) => {
      exile()(v);
      v.fog!.fill(FOG_VISIBLE);
      v.structures.push(derelict(70, 10, 40));
    });
    const q = draw(f);
    expect(q.within(30 * TILE - 16, 10 * TILE - 16, 30 * TILE + 79, 10 * TILE + 79)).toBe(0);
    expect(q.within(10 * TILE - 16, 40 * TILE - 16, 10 * TILE + 79, 40 * TILE + 79)).toBeGreaterThan(200);
  });

  it('rebooting: a green frame fills clockwise round the site your commander is at', () => {
    const f = fixture();
    const share = (channel: number) => {
      f.push((v) => {
        exile(channel)(v);
        commanderAt(v, 12, 42);
      });
      return draw(f);
    };
    const near = SITES[1];
    const { x, y } = box(near);
    // Two nested 1-px frames, 4 and 3 px outside the 64 px footprint.
    const total = framePerimeter(72, 72) + framePerimeter(70, 70);
    for (const c of [0, 250, 500, 1000]) {
      const p = share(c);
      const green = p.within(x - 4, y - 4, x + 67, y + 67, [P.brightGreen]);
      expect(Math.abs(green - (total * c) / 1000)).toBeLessThanOrEqual(2);
      expect(green + p.within(x - 4, y - 4, x + 67, y + 67, [P.slate])).toBe(total);
      // The other site keeps its brackets.
      const o = box(SITES[0]);
      expect(p.within(o.x - 5, o.y - 5, o.x + 68, o.y + 68, [P.aquaLight])).toBeGreaterThan(40);
      expect(p.within(o.x - 5, o.y - 5, o.x + 68, o.y + 68, [P.brightGreen])).toBe(0);
    }
    // A quarter: the right half of the top edge and the upper half of the right one.
    const q = share(250);
    expect(q.at(x + 40, y - 4)).toBe(P.brightGreen);
    expect(q.at(x + 67, y + 10)).toBe(P.brightGreen);
    expect(q.at(x + 67, y + 60)).toBe(P.slate);
    expect(q.at(x + 20, y - 4)).toBe(P.slate);
  });

  it('salvage: the same frame round the derelict your commander takes apart', () => {
    const f = fixture();
    f.push((v) => {
      v.structures.push(derelict(71, 20, 20, 'barracks', 2, 3));
      v.you.salvage = { id: 71, progress: 500 };
    });
    const p = draw(f);
    const x = 20 * TILE;
    const y = 20 * TILE;
    const green = p.within(x - 4, y - 4, x + 35, y + 51, [P.brightGreen]);
    const slate = p.within(x - 4, y - 4, x + 35, y + 51, [P.slate]);
    expect(green).toBeGreaterThan(0);
    expect(Math.abs(green - slate)).toBeLessThanOrEqual(4);
    expect(p.within(x, y, x + 31, y + 47)).toBe(0);
    expect(p.count(P.aqua)).toBe(0);
    // Gone from view: no frame.
    f.push((v) => (v.you.salvage = { id: 999, progress: 500 }));
    expect(draw(f).count(P.brightGreen)).toBe(0);
  });

  it('draws nothing off screen', () => {
    const f = fixture();
    f.push(exile());
    f.rc.cull = { x0: 700, y0: 700, x1: 900, y1: 900 };
    expect(draw(f).count(P.aqua)).toBe(0);
  });
});

describe('landing mark (render/aim.ts)', () => {
  const draw = (f: RenderFixture) => {
    const a = new AimLayer();
    a.draw(f.rc);
    const p = paint(a.layer.container);
    a.destroy();
    return p;
  };
  const relaunch = (stage: 'prep' | 'flight', tx = 30, ty = 20) => (v: ViewSnapshot) => {
    v.you.relaunch = { stage, untilTick: v.tick + 100, ticks: 400, tx, ty };
    if (stage === 'flight') structOf(v, CORE).state = 'packed';
  };
  const X = 30 * TILE;
  const Y = 20 * TILE;

  it('keeps the spot marked in aqua as long as the Relaunch runs, with the way there until lift-off', () => {
    const f = fixture();
    f.push();
    expect(draw(f).count()).toBe(0);
    f.push(relaunch('prep'));
    const p = draw(f);
    expect([p.at(X, Y), p.at(X + 63, Y + 63)]).toEqual([P.aqua, P.aqua]); // its footprint
    expect(p.within(X, Y, X + 63, Y + 63)).toBeGreaterThan(1500); // the Core's dithered ghost
    // Dashes from the Core (centre 96, 96) toward it.
    const dashes = p.within(140, 96, X - 20, Y, [P.aqua]);
    expect(dashes).toBeGreaterThan(60);
    f.push(relaunch('flight'));
    const q = draw(f);
    expect(q.at(X, Y)).toBe(P.aqua);
    expect(q.within(140, 96, X - 20, Y, [P.aqua])).toBe(0);
  });

  it('fades while a new spot is aimed, so the two never read as one', () => {
    const f = fixture();
    f.push(relaunch('prep'));
    const alone = draw(f).within(X + 1, Y + 1, X + 62, Y + 62);
    const a = aimState({ kind: 'relaunch', slot: 0, relic: '' });
    Object.assign(a.preview, { has: true, ok: true, tx: 45, ty: 45, x: 47 * TILE, y: 47 * TILE });
    f.st.aim = a;
    f.st.mode = 'aim';
    const p = draw(f);
    const old = p.within(X + 1, Y + 1, X + 62, Y + 62);
    expect(old).toBeLessThan(alone * 0.75);
    expect(p.at(X, Y)).toBe(P.aqua);
    expect(p.at(45 * TILE, 45 * TILE)).toBe(P.white); // the new one, valid
    expect(p.within(45 * TILE + 1, 45 * TILE + 1, 45 * TILE + 62, 45 * TILE + 62)).toBeGreaterThan(old);
  });
});

describe('Tactical View marks (§18.6)', () => {
  const draw = (f: RenderFixture, now?: number) => {
    const t = new TacticalView();
    const { camera, screen, hudScale } = f.st;
    computeView(f.rc.geom, screen.w, screen.h, camera.x, camera.y, camera.zoom, hudScale, camera.tacticalPx);
    if (now !== undefined) f.rc.now = now;
    t.draw(f.rc);
    // Skip the terrain texture (one texel per tile): only the marks.
    const p = paint(t.root.children[1] as Parameters<typeof paint>[0]);
    const g = f.rc.geom;
    t.destroy();
    return { p, at: (tx: number, ty: number) => ({ x: g.originX + tx * g.scale, y: g.originY + ty * g.scale }), k: g.scale };
  };

  it('an Exile sees its Derelict Cores, framed', () => {
    const f = fixture({ zoom: 0 });
    f.push(exile());
    const { p, at, k } = draw(f);
    for (const s of SITES) {
      const a = at(s.tx, s.ty);
      expect(p.at(a.x, a.y)).toBe(P.aqua);
      expect(p.at(a.x + 4 * k - 1, a.y + 4 * k - 1)).toBe(P.aqua);
    }
    f.push((v) => (v.you.exile = null));
    expect(draw(f).p.count(P.aqua)).toBe(0);
  });

  it("a Relaunch: the Core blinks while its thrusters burn, then a blip flies to the framed spot", () => {
    const f = fixture({ zoom: 0 });
    const set = (stage: 'prep' | 'flight', left: number) =>
      f.push((v) => {
        v.you.relaunch = { stage, untilTick: v.tick + left, ticks: 200, tx: 44, ty: 30 };
        const c = structOf(v, CORE);
        c.state = stage === 'flight' ? 'packed' : 'active';
        c.flags = stage === 'prep' ? c.flags | SF.THRUSTERS : (c.flags & ~SF.THRUSTERS) | SF.FLYING;
      });
    set('prep', 100);
    const colors = new Set<number>();
    for (let i = 0; i < 8; i++) {
      const { p, at } = draw(f, 1000 + i * 250);
      const c = at(4, 4);
      colors.add(p.at(c.x, c.y));
      const s = at(44, 30);
      expect(p.at(s.x, s.y)).toBe(P.aqua);
    }
    expect(colors.has(P.orange)).toBe(true);
    expect(colors.size).toBe(2);
    // In flight: nothing at the old spot, a white blip on the way that closes in on the landing.
    const along = (left: number) => {
      set('flight', left);
      const { p, at } = draw(f);
      const c = at(4, 4);
      expect(p.at(c.x, c.y)).toBe(-1);
      const b = p.box(P.white)!;
      const to = at(46, 32);
      return Math.hypot((b.x0 + b.x1) / 2 - to.x, (b.y0 + b.y1) / 2 - to.y);
    };
    const far = along(190);
    expect(along(100)).toBeLessThan(far);
    expect(along(4)).toBeLessThan(8);
  });
});
