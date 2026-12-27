// What abilities, contraband and a theft look like in the world (§15.1, D-CLIENT-54): the reticle while one is aimed,
// what Q would take, and the frame that fills while your ship is at it. Drawn by the real passes on a real client, over
// the units the entity pass drew, then checked pixel by pixel (helpers.ts paint).
import '@fallpoint/shared';
import { contrabandDef, factionDef, unitDef } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { UF, type GhostView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { aimCheck, aimState, type AimTarget } from '../../game/aim';
import { COMMANDER, ENEMY, HARVESTER } from '../../input/__tests__/helpers';
import { AimLayer, aimAccent } from '../aim';
import { BrMarks } from '../brmarks';
import { EffectsLayer } from '../effects';
import { EntityLayers } from '../entities';
import { framePerimeter } from '../shapes';
import { artFor, fx, paint, renderSetup, type Painted, type RenderFixture } from './helpers';

const lib = artFor(['core', 'barracks', 'refinery', 'rifleman', 'harvester', 'commander_t1'], true);
afterAll(() => lib.destroy());

const TILE = 16;
const px = (t: number) => t * TILE + 8;
/** An enemy Refinery's id in these tests. */
const REFINERY = 70;

const ability = (def: string, units: number[] = [2]): AimTarget => ({ kind: 'ability', slot: 0, relic: '', ability: unitDef(def).abilities[0], units });
const piece = (id: string): AimTarget => ({ kind: 'contraband', slot: 0, relic: '', ability: contrabandDef(id)! });

const put = (v: ViewSnapshot, id: number, tx: number, ty: number, o: object = {}) => Object.assign(v.units.find((u) => u.id === id)!, { x: px(tx) * 256, y: px(ty) * 256, ...o });
const FOE = { owner: 1, flags: UF.HOSTILE };
const refinery = (v: ViewSnapshot, tx: number, ty: number) => v.structures.push({ ...v.structures.find((s) => s.id === 60)!, id: REFINERY, def: 'refinery', tx, ty, w: 3, h: 3 });

/** Paint one layer over a frame of the entity pass. */
function over(f: RenderFixture, layer: { draw(ctx: RenderFixture['rc']): void; destroy(): void; layer: { container: Parameters<typeof paint>[0] } }): Painted {
  const e = new EntityLayers();
  f.rc.marks.begin();
  e.draw(f.rc);
  layer.draw(f.rc);
  const p = paint(layer.layer.container);
  layer.destroy();
  e.destroy();
  return p;
}
/** The box an entity was drawn in, both ends included. */
function box(f: RenderFixture, id: number) {
  const m = f.rc.marks.items.slice(0, f.rc.marks.n).find((x) => x.id === id)!;
  return { x0: m.x0, y0: m.y0, x1: m.x1 - 1, y1: m.y1 - 1 };
}
/** The four corners of a box that is `out` px bigger all round. */
const corners = (p: Painted, b: ReturnType<typeof box>, out: number) => [p.at(b.x0 - out, b.y0 - out), p.at(b.x1 + out, b.y0 - out), p.at(b.x0 - out, b.y1 + out), p.at(b.x1 + out, b.y1 + out)];
const four = (c: number) => [c, c, c, c];

describe('the reticle of an ability (render/aim.ts)', () => {
  /** Aim at a tile's middle and paint what the aim pass draws. */
  function aim(f: RenderFixture, t: AimTarget, tx: number, ty: number): Painted {
    f.st.aim = aimState(t);
    f.st.mode = 'aim';
    aimCheck(f.client, f.st.aim, px(tx), px(ty), f.st.aim.preview, 8);
    return over(f, new AimLayer());
  }

  it('is orange when it does harm, and pale when not', () => {
    expect(aimAccent(ability('kraken'))).toBe(P.orange);
    expect(aimAccent(ability('cutthroat'))).toBe(P.orange);
    expect(aimAccent(piece('sticky_mine'))).toBe(P.orange);
    expect(aimAccent(piece('smoke_bomb'))).toBe(P.mist);
  });

  it('is yellow on one of yours that it does some good (§15.5)', () => {
    expect(aimAccent({ kind: 'ship', relic: '', ability: factionDef('voltwrights').commander.signature })).toBe(P.yellow);
    expect(aimAccent({ kind: 'ship', relic: '', ability: factionDef('bulwark').commander.signature })).toBe(P.mist);
  });

  it('puts brackets round everybody a Grapple would catch, and nobody else', () => {
    const f = renderSetup(lib);
    f.push((v) => {
      put(v, ENEMY, 30, 20);
      put(v, HARVESTER, 32, 21, FOE);
      put(v, 3, 31, 22); // one of yours in the middle of it
    });
    f.frame(500);
    const p = aim(f, ability('kraken'), 31, 20);
    expect(f.st.aim!.preview).toMatchObject({ ok: true, hits: [ENEMY, HARVESTER] });
    for (const id of [ENEMY, HARVESTER]) expect(corners(p, box(f, id), 2), `unit ${id}`).toEqual(four(P.orange));
    expect(corners(p, box(f, 3), 2)).not.toContain(P.orange);
  });

  it('puts them round a building you only remember', () => {
    const f = renderSetup(lib);
    f.push((v) => (v.ghosts = [{ id: 71, owner: 1, def: 'refinery', tx: 30, ty: 20, w: 3, h: 3, hp: 1, maxHp: 1, state: 'active', seenTick: 1, stale: false } as GhostView]));
    const p = aim(f, ability('cutthroat'), 31, 21);
    expect(f.st.aim!.preview.hits).toEqual([71]);
    expect(corners(p, { x0: 480, y0: 320, x1: 527, y1: 367 }, 2)).toEqual(four(P.orange));
  });

  it('shows how far your ship throws, in red once that is too far', () => {
    const f = renderSetup(lib);
    f.push((v) => {
      put(v, COMMANDER, 20, 20);
      put(v, HARVESTER, 25, 20, FOE);
    });
    f.frame(500);
    /** Pixels of a circle round the ship. */
    const reach = (p: Painted, tiles: number, c: number) => [p.at(px(20) + tiles * TILE, px(20)), p.at(px(20) - tiles * TILE, px(20))].every((x) => x === c);
    expect(reach(aim(f, piece('smoke_bomb'), 26, 20), 12, P.mist)).toBe(true);
    expect(reach(aim(f, piece('smoke_bomb'), 40, 20), 12, P.red)).toBe(true);
    expect(reach(aim(f, piece('sticky_mine'), 25, 20), 6, P.orange)).toBe(true);
    // Units walk to wherever they are sent: no circle for theirs.
    const p = aim(f, ability('scrapjack'), 25, 20);
    expect(f.st.aim!.preview.ok).toBe(true);
    for (const r of [6, 12]) expect(p.at(px(20) + r * TILE, px(20))).toBe(-1);
  });

  it('shows the reach before anything is picked: with a finger, that is how you see where to fly', () => {
    const f = renderSetup(lib);
    f.push((v) => put(v, COMMANDER, 20, 20));
    f.frame(500);
    f.st.aim = aimState(piece('sticky_mine'), { x: NaN, y: NaN });
    f.st.mode = 'aim';
    aimCheck(f.client, f.st.aim, NaN, NaN, f.st.aim.preview, 8);
    const p = over(f, new AimLayer());
    expect(p.at(px(20) + 6 * TILE, px(20))).toBe(P.orange);
    expect(p.count()).toBe(p.count(P.orange)); // nothing but the circle
  });
});

describe('Smash & Grab in the world (render/brmarks.ts)', () => {
  const marks = (f: RenderFixture) => over(f, new BrMarks());

  it('what Q would take is bracketed, with the key over it', () => {
    const f = renderSetup(lib);
    const at = (edit: (v: ViewSnapshot) => void = () => {}) => {
      f.push((v) => {
        put(v, COMMANDER, 20, 20);
        if (!v.structures.some((s) => s.id === REFINERY)) refinery(v, 21, 19);
        edit(v);
      });
      f.frame(500);
      return marks(f);
    };
    const b = { x0: 21 * TILE, y0: 19 * TILE, x1: 24 * TILE - 1, y1: 22 * TILE - 1 };
    const lit = (p: Painted) => p.within(b.x0 - 5, b.y0 - 5, b.x1 + 5, b.y1 + 5, [P.yellow]);
    const p = at();
    expect(lit(p)).toBeGreaterThan(40);
    expect(p.within(b.x0, b.y0, b.x1, b.y1)).toBe(0); // the place itself stays clear
    // The Q: yellow on ink, over the middle of the roof.
    const q = p.within(b.x0, b.y0 - 24, b.x1, b.y0 - 6, [P.ink]);
    expect(q).toBeGreaterThan(30);
    expect(p.within(b.x0, b.y0 - 24, b.x1, b.y0 - 6, [P.yellow])).toBeGreaterThan(12);
    // Not while it recharges, nor while your ship is at it already.
    expect(lit(at((v) => (v.you.abilities = { ...v.you.abilities, signature: 100 })))).toBe(0);
    expect(lit(at((v) => {
      v.you.abilities = { ...v.you.abilities, signature: 0 };
      v.you.channel = { ability: 'smash_and_grab', id: REFINERY, progress: 0 };
    }))).toBe(0);
  });

  it('a Harvester is bracketed where it shows', () => {
    const f = renderSetup(lib);
    f.push((v) => {
      put(v, COMMANDER, 20, 20);
      put(v, HARVESTER, 21, 20, FOE);
    });
    f.frame(500);
    const p = marks(f);
    const b = box(f, HARVESTER);
    const near = p.within(b.x0 - 4, b.y0 - 4, b.x1 + 4, b.y1 + 4, [P.yellow]);
    expect(near).toBeGreaterThan(20);
    expect(p.count(P.yellow) - near).toBeLessThan(30); // the rest is the key over it
  });

  it('under way, a green frame fills round the place, or round the Harvester', () => {
    const f = renderSetup(lib);
    const at = (id: number, progress: number) => {
      f.push((v) => {
        put(v, COMMANDER, 20, 20);
        put(v, HARVESTER, 21, 20, FOE);
        if (!v.structures.some((s) => s.id === REFINERY)) refinery(v, 21, 19);
        v.you.channel = { ability: 'smash_and_grab', id, progress };
      });
      f.frame(500);
      return marks(f);
    };
    const frame = (p: Painted, b: ReturnType<typeof box>) => [P.brightGreen, P.slate].map((c) => p.within(b.x0 - 4, b.y0 - 4, b.x1 + 4, b.y1 + 4, [c]));
    const size = (b: ReturnType<typeof box>) => framePerimeter(b.x1 - b.x0 + 9, b.y1 - b.y0 + 9) + framePerimeter(b.x1 - b.x0 + 7, b.y1 - b.y0 + 7);
    const place = { x0: 21 * TILE, y0: 19 * TILE, x1: 24 * TILE - 1, y1: 22 * TILE - 1 };
    for (const id of [REFINERY, HARVESTER]) {
      for (const progress of [0, 500, 1000]) {
        const p = at(id, progress);
        const b = id === REFINERY ? place : box(f, id);
        const [green, slate] = frame(p, b);
        expect(green + slate, `${id} at ${progress}`).toBe(size(b));
        expect(Math.abs(green - (size(b) * progress) / 1000), `${id} at ${progress}`).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe('abilities going off (render/effects.ts)', () => {
  const GOLD = [P.yellow, P.paleYellow, P.amber];
  const AT = { x: 20 * TILE, y: 20 * TILE };
  /** What it looks like so long after an event at tile corner (20, 20). */
  function after(id: string, ms: number, r?: number): Painted {
    const f = renderSetup(lib);
    const e = new EffectsLayer();
    f.push((v) => (v.events = [{ ...fx(id, 20, 20, 1), r } as ViewEvent]));
    e.draw(f.rc, [], 0);
    for (let t = 0; t < ms; t += 20) {
      f.frame(20);
      e.draw(f.rc, [], 0);
    }
    const p = paint(e.layer.container);
    e.destroy();
    return p;
  }
  const near = (p: Painted, r: number, colors?: readonly number[]) => p.within(AT.x - r, AT.y - r, AT.x + r, AT.y + r, colors);
  /** The farthest pixel from the spot. */
  const reach = (p: Painted) => Math.max(0, ...[...p.px.keys()].map((k) => k.split(',').map(Number)).map(([x, y]) => Math.hypot(x - AT.x, y - AT.y)));

  it('gold flies when cash is taken, most of all in a Heist', () => {
    const [heist, grab, bribe] = ['heist', 'smash_and_grab', 'informant'].map((id) => near(after(id, 100), 40, GOLD));
    expect(bribe).toBeGreaterThan(3);
    expect(grab).toBeGreaterThan(bribe);
    expect(heist).toBeGreaterThan(1.5 * grab);
  });

  it('a Grapple closes in on its spot', () => {
    const [a, b, c] = [20, 140, 260].map((ms) => reach(after('grapple', ms, 3)));
    expect(a).toBeGreaterThan(40); // from the edge of what it catches, 3 tiles
    expect(b).toBeLessThan(a - 8);
    expect(c).toBeLessThan(b - 8);
    expect(after('grapple', 460, 3).count()).toBe(0);
  });

  it('a harpoon bites in sparks and splinters, a mine sticks with a spark, a smoke bomb goes up in smoke', () => {
    const SPARK = [P.white, P.paleYellow, P.yellow];
    const GREY = [P.slate, P.plumGrey, P.lavGrey, P.steel, P.mist];
    const harpoon = after('harpoon', 60);
    expect(near(harpoon, 30, SPARK)).toBeGreaterThan(2);
    expect(near(harpoon, 30, [P.night, P.slate, P.steel, P.plumGrey])).toBeGreaterThan(2);
    expect(near(after('sticky_mine', 60), 30, SPARK)).toBeGreaterThan(2);
    const smoke = after('smoke_bomb', 100);
    expect(near(smoke, 30, GREY)).toBeGreaterThan(20);
    expect(smoke.count()).toBe(near(smoke, 40, GREY));
  });

  it('a hook is only a rope (render/gadgets.ts), nothing goes off', () => {
    expect(after('hook', 40).count()).toBe(0);
  });

  it('gold streams into a ship at a theft, for whoever sees it', () => {
    const f = renderSetup(lib);
    const e = new EffectsLayer();
    const SHIP = 80;
    const steal = (on: boolean, frames: number) => {
      for (let i = 0; i < frames; i++) {
        f.push((v) => {
          const ship = v.units.find((u) => u.id === SHIP) ?? { ...v.units.find((u) => u.id === COMMANDER)!, id: SHIP, owner: 1, x: px(30) * 256, y: px(30) * 256 };
          if (!v.units.includes(ship)) v.units.push(ship);
          ship.flags = UF.HOSTILE | UF.COMMANDER | UF.AIR | (on ? UF.CHANNELING : 0);
        });
        e.draw(f.rc, [], 0);
      }
      return paint(e.layer.container);
    };
    expect(steal(false, 20).count()).toBe(0);
    const p = steal(true, 20);
    expect(p.within(px(30) - 32, px(30) - 40, px(30) + 32, px(30) + 32, GOLD)).toBeGreaterThan(4);
    expect(p.count()).toBe(p.within(px(30) - 32, px(30) - 40, px(30) + 32, px(30) + 32, GOLD)); // none at your own ship
    // Every coin is on its way to the ship.
    const { n, x, y, vx, vy } = e.particles;
    const lift = f.rc.art.unit('commander_t1')!.altitude;
    for (let i = 0; i < n; i++) expect((px(30) - x[i]) * vx[i] + (px(30) - lift - y[i]) * vy[i]).toBeGreaterThan(0);
    expect(steal(false, 20).count()).toBe(0);
    e.destroy();
  });
});
