// What abilities and contraband leave in the world for a while (render/gadgets.ts, §15.1, D-CLIENT-54): smoke clouds, ropes
// and ticking mines, drawn by the real pass on a real client and checked pixel by pixel (helpers.ts paint).
import '@fallpoint/shared';
import { P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { UF, type UnitView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { COMMANDER, HARVESTER, RIFLE_A } from '../../input/__tests__/helpers';
import { EntityLayers } from '../entities';
import { CLOUD_FRAMES, Gadgets, cloudImage } from '../gadgets';
import { artFor, fx, paint, renderSetup, type Painted, type RenderFixture } from './helpers';

const lib = artFor(['core', 'barracks', 'rifleman', 'harvester', 'commander_t1'], true);
afterAll(() => lib.destroy());

const TILE = 16;
const px = (t: number) => t * TILE + 8;
const lit = (img: { px: Uint8Array }) => img.px.reduce((n, c) => n + (c !== TRANSPARENT ? 1 : 0), 0);

/** One frame of the gadgets over the units the entity pass drew: the clouds, and what is in the world. */
function look(f: RenderFixture, g: Gadgets): { clouds: Painted; world: Painted } {
  const e = new EntityLayers();
  f.rc.marks.begin();
  e.draw(f.rc);
  g.draw(f.rc);
  e.destroy();
  return { clouds: paint(g.clouds.container), world: paint(g.layer.container) };
}

describe('smoke clouds', () => {
  it('a cloud is a disc of its radius, dense at the rim and thinner inside, that boils without changing much', () => {
    const R = 40;
    const at = (frame: number, level: number) => cloudImage(R, frame, level);
    const full = at(0, 16);
    expect([full.w, full.h]).toEqual([2 * R + 1, 2 * R + 1]);
    const area = Math.PI * R * R;
    /** How much of a ring is covered (from..to of the radius). */
    const cover = (from: number, to: number) => {
      let n = 0;
      let on = 0;
      for (let y = 0; y < full.h; y++) {
        for (let x = 0; x < full.w; x++) {
          const d = Math.hypot(x - R, y - R) / R;
          if (d < from || d > to) continue;
          n++;
          if (full.px[y * full.w + x] !== TRANSPARENT) on++;
        }
      }
      return on / n;
    };
    expect(cover(1.02, 2)).toBe(0);
    expect(cover(0.82, 0.9)).toBeGreaterThan(0.95);
    expect(cover(0, 0.6)).toBeGreaterThan(0.6);
    expect(cover(0, 0.6)).toBeLessThan(0.8);
    expect(lit(at(0, 8))).toBeLessThan(0.6 * lit(full));
    expect(lit(at(0, 0))).toBe(0);
    for (let k = 0; k < CLOUD_FRAMES; k++) {
      const [a, b] = [at(k, 16), at((k + 1) % CLOUD_FRAMES, 16)];
      const changed = a.px.reduce((n, c, i) => n + (c !== b.px[i] ? 1 : 0), 0);
      expect(changed, `frame ${k}`).toBeGreaterThan(0.05 * area);
      expect(changed, `frame ${k}`).toBeLessThan(0.6 * area);
      expect(Math.abs(lit(a) - lit(b)), `frame ${k}`).toBeLessThan(0.05 * area);
    }
  });

  /** One of radius 4 whose point lies near a corner of tile (30, 20). */
  const cloud = (v: ViewSnapshot, ticks: number) => (v.you.clouds = [{ x: 30 * 4096 + 100, y: 20 * 4096 + 4000, r: 4, until: v.tick + ticks }]);
  const R = 4.5 * TILE;

  it('covers the tiles nobody on the ground sees through: a disc round the tile it went off on', () => {
    const f = renderSetup(lib);
    const g = new Gadgets();
    f.push();
    expect(look(f, g).clouds.count()).toBe(0);
    f.push((v) => cloud(v, 200));
    const { clouds: p } = look(f, g);
    const b = p.box()!;
    for (const [got, want] of [[b.x0, px(30) - R], [b.x1, px(30) + R], [b.y0, px(20) - R], [b.y1, px(20) + R]]) expect(Math.abs(got - want)).toBeLessThanOrEqual(6);
    // Thick enough to read as a wall, thin enough to find your own units in it.
    const cover = p.count() / (Math.PI * R * R);
    expect(cover).toBeGreaterThan(0.5);
    expect(cover).toBeLessThan(0.85);
    // It never stands still.
    const before = new Map(p.px);
    f.frame(200);
    const after = look(f, g).clouds.px;
    expect([...after].filter(([k, c]) => before.get(k) !== c).length).toBeGreaterThan(200);
    g.destroy();
  });

  it('billows out from where the bomb went off; one that comes into view is there at once', () => {
    const f = renderSetup(lib);
    const g = new Gadgets();
    f.push((v) => {
      cloud(v, 240);
      v.events = [{ t: 'fx', id: 'smoke_bomb', x: v.you.clouds[0].x, y: v.you.clouds[0].y, owner: 1, r: 4 } as ViewEvent];
    });
    const size = () => {
      const b = look(f, g).clouds.box()!;
      return b.x1 - b.x0;
    };
    const sizes = [size()];
    for (let k = 0; k < 5; k++) {
      f.frame(100);
      sizes.push(size());
    }
    expect(sizes[0]).toBeLessThan(R);
    for (let k = 1; k < 5; k++) expect(sizes[k]).toBeGreaterThanOrEqual(sizes[k - 1] - 4);
    expect(sizes[5]).toBeGreaterThan(2 * R - 12);
    g.destroy();
  });

  it('thins out over its last two seconds and is gone with the sight it blocked', () => {
    const f = renderSetup(lib);
    const g = new Gadgets();
    const at = (ticks: number) => {
      f.push((v) => cloud(v, ticks));
      f.frame(500); // the newest snapshot is what shows
      return look(f, g).clouds.count();
    };
    const full = at(120);
    expect(at(60)).toBeGreaterThan(0.9 * full);
    const [a, b] = [at(30), at(14)];
    expect(a).toBeLessThan(0.9 * full);
    expect(b).toBeLessThan(0.75 * a);
    f.push((v) => (v.you.clouds = []));
    expect(look(f, g).clouds.count()).toBe(0);
    g.destroy();
  });

  it('whatever flies is over the smoke, its shadow and everything on the ground under it', () => {
    const f = renderSetup(lib);
    /** The ship and a rifleman beside it, so many tiles east of the cloud's middle. */
    const layers = (dx: number) => {
      f.push((v) => {
        cloud(v, 200);
        for (const [id, dy] of [[COMMANDER, 0], [RIFLE_A, 1]]) Object.assign(v.units.find((u) => u.id === id)!, { x: (30.5 + dx) * 4096, y: (20.5 + dy) * 4096 });
      });
      f.frame(500);
      const e = new EntityLayers();
      f.rc.marks.begin();
      e.draw(f.rc);
      const b = f.rc.marks.find(COMMANDER)!;
      const at = (l: { container: Parameters<typeof paint>[0] }, y0: number, y1: number) => paint(l.container).within(b.x0, y0, b.x1, y1);
      const out = { high: at(e.high, b.y0, b.y1), air: at(e.air, b.y0, b.y1), shadow: at(e.shadows, b.y0, b.y1 + 12), ground: paint(e.ground.container).within(b.cx - 5, b.cy + 6, b.cx + 6, b.cy + 18), all: paint(e.high.container).count() };
      e.destroy();
      return out;
    };
    for (const dx of [0, -3, 4.5]) {
      const l = layers(dx);
      expect(l.high, `${dx} tiles`).toBeGreaterThan(40);
      expect(l.air, `${dx} tiles`).toBe(0);
      expect(l.all).toBe(l.high);
      expect(l.shadow, `${dx} tiles`).toBeGreaterThan(10);
      expect(l.ground, `${dx} tiles`).toBeGreaterThan(20);
    }
    // Clear of it, the ship is in the world, where fog and night can darken it.
    const l = layers(7);
    expect(l.air).toBeGreaterThan(40);
    expect(l.all).toBe(0);
  });

  it('isn\'t drawn while it is off screen', () => {
    const f = renderSetup(lib);
    const g = new Gadgets();
    f.push((v) => cloud(v, 200));
    f.rc.cull = { x0: 700, y0: 700, x1: 900, y1: 900 };
    expect(look(f, g).clouds.count()).toBe(0);
    g.destroy();
  });
});

describe('ropes', () => {
  const PULLER = 80;
  const PULLED = 81;
  const unit = (v: ViewSnapshot, id: number, owner: number, tx: number, ty: number): UnitView => ({ ...v.units.find((u) => u.id === HARVESTER)!, id, owner, flags: owner ? UF.HOSTILE : UF.OWN, x: px(tx) * 256, y: px(ty) * 256 });
  /** An enemy at (20, 20) hooks your Harvester at (26, 20) and pulls it in. */
  function hooked(o: { cut?: 'from' | 'to' } = {}) {
    const f = renderSetup(lib);
    const g = new Gadgets();
    const step = (tx: number, event = false) => {
      f.push((v) => {
        v.units = v.units.filter((u) => u.id !== PULLER && u.id !== PULLED);
        if (o.cut !== 'from') v.units.push(unit(v, PULLER, 1, 20, 20));
        if (o.cut !== 'to') v.units.push(unit(v, PULLED, 0, tx, 20));
        if (event) v.events = [{ ...fx('hook', 0, 0, 1), x: px(20) * 256, y: px(20) * 256, x2: px(26) * 256, y2: px(20) * 256, cut: o.cut } as ViewEvent];
      });
      return look(f, g).world;
    };
    return { f, g, step };
  }
  /** Somebody else at tile (tx, ty): the rope isn't theirs. */
  const bystander = (v: ViewSnapshot, id: number, owner: number, tx: number, ty: number, flags = 0) => {
    const u = unit(v, id, owner, tx, ty);
    v.units = [{ ...u, flags: u.flags | flags }, ...v.units.filter((x) => x.id !== id)];
  };
  /** Columns of the way between the two that have something on it. */
  const taut = (p: Painted, x0: number, x1: number) => {
    let n = 0;
    for (let x = x0; x <= x1; x++) if (p.within(x, px(20) - 12, x, px(20) + 4)) n++;
    return n / (x1 - x0 + 1);
  };

  it('runs from who pulls to whom they pull, as long as that one comes closer', () => {
    const { f, g, step } = hooked();
    step(26);
    expect(step(26, true).count()).toBeGreaterThan(0); // it shoots out
    let p = step(26);
    for (let k = 1; k <= 14; k++) p = step(26 - k * 0.2);
    // (The world shows a moment ago, so the end is a little farther along.)
    expect(taut(p, px(20) + 8, px(23.2) - 4)).toBeGreaterThan(0.95);
    expect(p.within(px(24.4), 0, px(40), 700)).toBe(0); // the rope is in as far as he is
    for (let k = 0; k < 10; k++) p = step(23.2);
    expect(p.count()).toBe(0); // he isn't pulled any more: off
    f.frame(16);
    expect(look(f, g).world.count()).toBe(0);
    g.destroy();
  });

  it('goes on into the fog at the end that isn\'t seen', () => {
    for (const cut of ['from', 'to'] as const) {
      const { g, step } = hooked({ cut });
      step(26);
      step(26, true);
      step(26);
      const p = step(26);
      expect(taut(p, px(20) + 8, px(26) - 8), cut).toBeGreaterThan(0.95);
      let q = p;
      for (let k = 0; k < 12; k++) q = step(26);
      expect(q.count(), cut).toBe(0);
      g.destroy();
    }
  });

  it('has a hook at its end; between two who touch there is no room for any', () => {
    const { g, step } = hooked();
    step(26);
    step(26, true);
    for (let k = 1; k <= 4; k++) step(26 - k);
    const p = step(21.5);
    const b = p.box()!;
    // The line is two pixels high with its shadow, the hook five, all of it at the far end.
    const high = (x0: number, x1: number) => {
      let n = 0;
      for (let y = b.y0; y <= b.y1; y++) if (p.within(x0, y, x1, y)) n++;
      return n;
    };
    expect([high(b.x0, b.x1 - 6), high(b.x1 - 4, b.x1)]).toEqual([2, 5]);
    // Still being pulled, but the last half tile is all hook.
    for (const tx of [21.2, 20.9, 20.7, 20.6, 20.5, 20.4]) step(tx);
    expect([step(20.3).count(), g['ropes'].length]).toEqual([0, 1]);
    g.destroy();
  });

  it('holds on to the one it was shot at, whoever else is about', () => {
    const f = renderSetup(lib);
    const g = new Gadgets();
    const step = (tx: number, event = false) => {
      f.push((v) => {
        v.units = v.units.filter((u) => u.id !== PULLER && u.id !== PULLED);
        v.units.push(unit(v, PULLER, 1, 20, 20), unit(v, PULLED, 0, tx, 20));
        bystander(v, 82, 0, 26, 20, UF.INSIDE); // aboard something, and still listed where it got in
        bystander(v, 83, 1, 26, 20.2); // a comrade of the puller's
        if (event) v.events = [{ ...fx('hook', 0, 0, 1), x: px(20) * 256, y: px(20) * 256, x2: px(26) * 256 + 200, y2: px(20) * 256 } as ViewEvent];
      });
      return look(f, g).world;
    };
    step(26);
    step(26, true);
    let p = step(26);
    for (let k = 1; k <= 14; k++) p = step(26 - k * 0.2);
    expect(taut(p, px(20) + 8, px(23.2) - 4)).toBeGreaterThan(0.95);
    expect(p.within(px(24.4), 0, px(40), 700)).toBe(0);
    g.destroy();
  });

  it('where it goes into the fog it ends, though somebody walks about there', () => {
    for (const cut of ['from', 'to'] as const) {
      const { f, g } = hooked({ cut });
      const [end, side] = cut === 'to' ? [26, 0] : [20, 1];
      const step = (dy: number, event = false) => {
        f.push((v) => {
          v.units = v.units.filter((u) => u.id !== PULLER && u.id !== PULLED);
          v.units.push(cut === 'to' ? unit(v, PULLER, 1, 20, 20) : unit(v, PULLED, 0, 26, 20));
          bystander(v, 84, side, end, 20 + dy);
          if (event) v.events = [{ ...fx('hook', 0, 0, 1), x: px(20) * 256, y: px(20) * 256, x2: px(26) * 256, y2: px(20) * 256, cut } as ViewEvent];
        });
        return look(f, g).world;
      };
      step(0);
      step(0, true);
      for (const dy of [2, 4, 6]) step(dy);
      const p = step(8); // after 200 ms: gone by now it would be too quick to be seen
      expect(taut(p, px(20) + 8, px(26) - 8), cut).toBeGreaterThan(0.95);
      expect(p.box()!.y1, cut).toBeLessThan(px(20) + 8);
      g.destroy();
    }
  });

  it('is gone with either of them, for good', () => {
    for (const gone of [PULLER, PULLED]) {
      const { f, g, step } = hooked();
      step(26);
      step(26, true);
      expect(step(25).count()).toBeGreaterThan(0);
      f.push((v) => (v.units = v.units.filter((u) => u.id !== gone)));
      expect(look(f, g).world.count(), `${gone}`).toBe(0);
      expect(step(24).count(), `${gone}`).toBe(0);
      expect(g['ropes']).toHaveLength(0);
      g.destroy();
    }
  });

  it('nothing without the two of them, and nothing left over in a new match', () => {
    const { f, g, step } = hooked();
    step(26, true);
    g.reset();
    f.frame(16);
    expect(look(f, g).world.count()).toBe(0);
    g.destroy();
  });
});

describe('sticky mines', () => {
  /** The lights on a mined Harvester at (20, 20), every 25 ms for so long after it was first seen. */
  function watch(ms: number): { on: boolean[]; elsewhere: number } {
    const f = renderSetup(lib);
    const g = new Gadgets();
    const mine = (v: ViewSnapshot) => {
      const u = v.units.find((x) => x.id === HARVESTER)!;
      Object.assign(u, { x: px(20) * 256, y: px(20) * 256, flags: u.flags | UF.MINED });
    };
    f.push(mine);
    f.push(mine);
    const on: boolean[] = [];
    let elsewhere = 0;
    for (let t = 0; t < ms; t += 25) {
      const { world: p } = look(f, g);
      on.push(p.within(px(20) - 10, px(20) - 14, px(20) + 10, px(20) + 10, [P.brightRed]) > 0);
      elsewhere = Math.max(elsewhere, p.count() - p.within(px(20) - 10, px(20) - 14, px(20) + 10, px(20) + 10));
      f.frame(25);
    }
    g.destroy();
    return { on, elsewhere };
  }
  const blinks = (on: boolean[]) => on.reduce((n, x, i) => n + (i && x && !on[i - 1] ? 1 : 0), 0);

  it('blink on the vehicle, faster and faster until they go off', () => {
    const { on, elsewhere } = watch(5000);
    expect(elsewhere).toBe(0);
    const sec = (k: number) => blinks(on.slice(k * 40, (k + 1) * 40 + 1));
    expect(sec(0)).toBeGreaterThanOrEqual(1);
    expect(sec(0)).toBeLessThanOrEqual(2);
    expect(sec(3)).toBeGreaterThan(sec(0));
    expect(sec(4)).toBeGreaterThan(sec(3));
  });

  it('sit in the middle of what they are stuck on; aboard something they aren\'t seen', () => {
    const f = renderSetup(lib);
    const g = new Gadgets();
    const mine = (id: number, more = 0) => f.push((v) => v.units.forEach((u) => (u.flags = u.id === id ? u.flags | UF.MINED | more : u.flags & ~UF.MINED)));
    for (const id of [HARVESTER, COMMANDER]) {
      mine(id);
      const b = look(f, g).world.box()!;
      const m = f.rc.marks.find(id)!;
      expect(Math.abs(b.x0 + b.x1 - (m.x0 + m.x1)), `${id}`).toBeLessThanOrEqual(3);
      expect(Math.abs(b.y0 + b.y1 - (m.y0 + m.y1)), `${id}`).toBeLessThanOrEqual(5);
    }
    mine(HARVESTER, UF.INSIDE);
    expect(look(f, g).world.count()).toBe(0);
    g.destroy();
  });

  it('are gone from a vehicle that has none, and start slowly on the next one', () => {
    const f = renderSetup(lib);
    const g = new Gadgets();
    const mine = (on: boolean) => f.push((v) => {
      const u = v.units.find((x) => x.id === HARVESTER)!;
      u.flags = on ? u.flags | UF.MINED : u.flags & ~UF.MINED;
    });
    mine(true);
    expect(look(f, g).world.count()).toBeGreaterThan(8);
    f.frame(4900);
    look(f, g);
    mine(false);
    expect(look(f, g).world.count()).toBe(0);
    mine(true);
    const on: boolean[] = [];
    for (let t = 0; t < 1000; t += 25) {
      on.push(look(f, g).world.count(P.brightRed) > 0);
      f.frame(25);
    }
    expect(blinks(on)).toBeLessThanOrEqual(2);
    expect(f.client.units.has(RIFLE_A)).toBe(true);
    g.destroy();
  });
});
