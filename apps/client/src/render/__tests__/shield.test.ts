// Shield bubbles (render/shield.ts, §10.2, D-CLIENT-61), drawn by the real pass on a real client and checked pixel by pixel
// (helpers.ts paint).
import '@fallpoint/shared';
import { P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import type { ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { BARRACKS, RIFLE_A } from '../../input/__tests__/helpers';
import { SHIELD_FRAMES, Shields, glassImage, shieldStrength } from '../shield';
import { circleOutline } from '../shapes';
import { artFor, paint, renderSetup, structOf, type Painted, type RenderFixture } from './helpers';

const lib = artFor(['core']);
afterAll(() => lib.destroy());

const GLASS = [P.sky, P.skyLight, P.white];
const PROJECTOR = 70;
/** The middle of a projector on tile (30, 20), and its bubble's radius (px). */
const [CX, CY, R] = [504, 344, 112];

const look = (f: RenderFixture, g: Shields): Painted => {
  g.draw(f.rc);
  return paint(g.layer.container);
};
/** It stands there, finished. */
const projector = (v: ViewSnapshot, owner = 0) => void v.structures.push({ ...structOf(v, BARRACKS), id: PROJECTOR, owner, def: 'shield_projector', tx: 30, ty: 20, w: 3, h: 3 });
/** An Aegis Drone that hovers there instead. */
const drone = (v: ViewSnapshot) => void v.units.push({ ...v.units.find((u) => u.id === RIFLE_A)!, id: PROJECTOR, def: 'aegis_drone', x: CX * 256, y: CY * 256 });
const bubble = (v: ViewSnapshot, left = 100, owner = 0) => void (v.you.shields = [{ id: PROJECTOR, owner, x: CX * 256, y: CY * 256, r: 7, left }]);
const event = (id: string, x: number, y: number, o: object = {}) => ({ t: 'fx', id, x: x * 256, y: y * 256, owner: 0, ...o }) as ViewEvent;
/** With a bubble that has been there for a while. */
function up(left = 100, maker: (v: ViewSnapshot) => void = projector): { f: RenderFixture; g: Shields } {
  const f = renderSetup(lib);
  const g = new Shields();
  f.push((v) => {
    maker(v);
    bubble(v, left);
  }, 20);
  look(f, g);
  f.push();
  f.push();
  return { f, g };
}
const still = (v: ViewSnapshot) => void (v.you.shields = []);
const width = (p: Painted): number => {
  const b = p.box();
  return b ? b.x1 - b.x0 + 1 : 0;
};

describe('the glass of a bubble', () => {
  const share = (img: { w: number; h: number; px: Uint8Array }, from: number, to: number) => {
    let [n, on] = [0, 0];
    for (let y = 0; y < img.h; y++) {
      for (let x = 0; x < img.w; x++) {
        const d = Math.hypot(x - R, y - R);
        if (d < from || d >= to) continue;
        n++;
        if (img.px[y * img.w + x] !== TRANSPARENT) on++;
      }
    }
    return on / n;
  };

  it('is bright along its edge and thins out inwards; what is in it stays in plain view', () => {
    const img = glassImage(R, 3, 0);
    expect([img.w, img.h]).toEqual([2 * R + 1, 2 * R + 1]);
    expect(new Set(img.px)).toEqual(new Set([TRANSPARENT, ...GLASS]));
    expect(share(img, R + 0.5, 2 * R)).toBe(0);
    expect(share(img, R - 1.4, R - 0.6)).toBeGreaterThan(0.95);
    const [edge, next, far] = [share(img, R - 5, R - 2), share(img, R - 10, R - 6), share(img, R - 16, R - 12)];
    expect(edge).toBeGreaterThan(0.35);
    expect(next).toBeLessThan(edge);
    expect(far).toBeLessThan(0.25);
    expect(share(img, 0, 0.8 * R)).toBe(0);
  });

  it('gets thinner with every quarter that is lost', () => {
    expect([100, 80, 75, 55, 50, 30, 25, 5].map(shieldStrength)).toEqual([3, 3, 2, 2, 1, 1, 0, 0]);
    const lit = [0, 1, 2, 3].map((s) => glassImage(R, s, 0).px.reduce((n, c) => n + (c === TRANSPARENT ? 0 : 1), 0));
    for (const s of [1, 2, 3]) expect(lit[s]).toBeGreaterThan(1.2 * lit[s - 1]);
    // The last quarter doesn't catch the light any more.
    expect([0, 1].map((s) => glassImage(R, s, 0).px.includes(P.white))).toEqual([false, true]);
  });

  it('light runs round it', () => {
    for (let k = 0; k < SHIELD_FRAMES; k++) {
      const [a, b] = [glassImage(R, 3, k), glassImage(R, 3, (k + 1) % SHIELD_FRAMES)];
      const changed = a.px.reduce((n, c, i) => n + (c === b.px[i] ? 0 : 1), 0);
      expect(changed, `frame ${k}`).toBeGreaterThan(80);
      expect(changed, `frame ${k}`).toBeLessThan(2500);
    }
  });
});

describe('shield bubbles in the world', () => {
  it('a circle round everything the shield covers, its edge in its owner\'s colour', () => {
    const { f, g } = up();
    const p = look(f, g);
    const o = circleOutline(R);
    const mine = f.rc.ramp(0).indices[2];
    for (let i = 0; i < o.length; i += 2) expect(p.at(CX + o[i], CY + o[i + 1])).toBe(mine);
    expect(p.box()).toEqual({ x0: CX - R, y0: CY - R, x1: CX + R, y1: CY + R });
    expect(p.within(CX - R, CY - R, CX + R, CY + R, GLASS)).toBeGreaterThan(1500);
    f.push((v) => {
      structOf(v, PROJECTOR).owner = 1;
      bubble(v, 100, 1);
    });
    expect(look(f, g).at(CX + R, CY)).toBe(f.rc.ramp(1).indices[2]);
    expect(f.rc.ramp(1).indices[2]).not.toBe(mine);
    f.push(still);
    f.frame(1000);
    expect(look(f, g).count()).toBe(0);
  });

  it('comes up from the middle, a drone\'s as well; one that comes into view is there at once', () => {
    for (const maker of [projector, drone]) {
      const f = renderSetup(lib);
      const g = new Shields();
      f.push(maker);
      expect(look(f, g).count()).toBe(0);
      f.push(bubble);
      const sizes = [width(look(f, g))];
      for (let k = 0; k < 5; k++) {
        f.frame(100);
        sizes.push(width(look(f, g)));
      }
      expect(sizes[0]).toBeGreaterThan(0);
      expect(sizes[0]).toBeLessThan(R);
      for (let k = 1; k < 6; k++) expect(sizes[k]).toBeGreaterThanOrEqual(sizes[k - 1]);
      expect(sizes[1]).toBeLessThan(2 * R - 8);
      expect(sizes[5]).toBe(2 * R + 1);
    }
    expect(width(look(up().f, new Shields()))).toBe(2 * R + 1);
  });

  it('falls in when the shield goes off, and is just gone when it is only out of sight', () => {
    for (const maker of [projector, drone]) {
      const { f, g } = up(100, maker);
      f.push(still);
      const sizes = [width(look(f, g))];
      for (let k = 0; k < 3; k++) {
        f.frame(60);
        sizes.push(width(look(f, g)));
      }
      for (let k = 1; k < 4; k++) expect(sizes[k]).toBeLessThan(sizes[k - 1]);
      f.frame(200);
      expect(look(f, g).count()).toBe(0);
    }
    const b = up();
    b.f.push((v) => {
      still(v);
      v.structures = v.structures.filter((s) => s.id !== PROJECTOR);
    });
    expect(look(b.f, b.g).count()).toBe(0);
  });

  it('after a while nobody looked (the Tactical View was open), nothing plays that is over', () => {
    const { f, g } = up();
    f.push(still);
    f.frame(2000);
    expect(look(f, g).count()).toBe(0);
  });

  it('breaks into shards that fly outwards and fall', () => {
    const { f, g } = up();
    f.push((v) => {
      still(v);
      v.events = [event('shield_break', CX, CY, { r: 7 * 4096 })];
    });
    const first = look(f, g);
    expect(first.count(f.rc.ramp(0).indices[2])).toBe(0);
    expect(g['breaks']).toHaveLength(1);
    expect(first.count()).toBeGreaterThan(200);
    f.frame(300);
    const p = look(f, g);
    let out = 0;
    for (const k of p.px.keys()) {
      const [x, y] = k.split(',').map(Number);
      if (Math.hypot(x - CX, y - CY) > R + 3) out++;
    }
    expect(out).toBeGreaterThan(50);
    expect(p.count(f.rc.ramp(0).indices[2])).toBeGreaterThan(5); // some in its owner's colours
    for (let k = 0; k < 4; k++) {
      f.frame(300);
      look(f, g);
    }
    expect(g.count).toBe(0);
    expect(g['breaks']).toEqual([]);
  });

  it('comes up again when the power is back before it has fallen in', () => {
    const { f, g } = up();
    f.push(still);
    look(f, g);
    f.frame(120);
    expect(width(look(f, g))).toBeLessThan(2 * R - 8);
    f.push(bubble);
    for (let k = 0; k < 3; k++) {
      look(f, g);
      f.frame(200);
    }
    expect(width(look(f, g))).toBe(2 * R + 1);
  });

  it('gets thinner before your eyes', () => {
    const { f, g } = up();
    const lit = [100, 60, 30, 10].map((left) => {
      f.push((v) => bubble(v, left));
      f.st.settings = { ...f.st.settings, reduceFlashing: true }; // (it would flicker)
      const p = look(f, g);
      return p.within(CX - R, CY - R, CX + R, CY + R, GLASS);
    });
    for (let k = 1; k < 4; k++) expect(lit[k]).toBeLessThan(0.9 * lit[k - 1]);
  });

  it('lights up where a shot strikes it, for a moment, and nowhere else', () => {
    const { f, g } = up();
    const near = (p: Painted, x: number, y: number) => p.within(x - 8, y - 14, x + 8, y + 14, [P.white]);
    expect(near(look(f, g), CX + R, CY)).toBe(0);
    f.push((v) => (v.events = [event('shield_hit', CX + R, CY)]));
    const p = look(f, g);
    expect(near(p, CX + R, CY)).toBeGreaterThan(15);
    expect(near(p, CX - R, CY)).toBe(0);
    // Not past its own edge.
    expect(p.box()).toEqual({ x0: CX - R, y0: CY - R, x1: CX + R, y1: CY + R });
    f.frame(500);
    expect(near(look(f, g), CX + R, CY)).toBe(0);
    // Wherever that is on it: the place is told to the nearest pixel.
    f.push((v) => (v.events = [event('shield_hit', CX - 80, CY + 80)]));
    expect(near(look(f, g), CX - 79, CY + 79)).toBeGreaterThan(15);
    f.frame(500);
    // With flashing reduced, in the glass's own colours.
    f.st.settings = { ...f.st.settings, reduceFlashing: true };
    f.push((v) => (v.events = [event('shield_hit', CX + R, CY)]));
    const c = look(f, g);
    expect(near(c, CX + R, CY)).toBe(0);
    expect(c.at(CX + R, CY)).toBe(P.skyLight); // (over its owner's line)
  });

  it('a ripple round what a burst would have hit inside it; a beam\'s hits are none of its business', () => {
    const { f, g } = up();
    const box = (p: Painted, x: number, y: number) => p.within(x - 12, y - 12, x + 12, y + 12);
    f.push((v) => (v.events = [event('shield_hit', CX - 40, CY + 20)]));
    expect(box(look(f, g), CX - 40, CY + 20)).toBeGreaterThan(8);
    f.frame(400);
    expect(box(look(f, g), CX - 40, CY + 20)).toBe(0);
    f.push((v) => (v.events = [event('shield_hit', CX + 200, CY), event('shield_hit', CX, CY + 20, { owner: 1 })]));
    const p = look(f, g);
    expect(box(p, CX + 200, CY)).toBe(0);
    expect(box(p, CX, CY + 20)).toBe(0);
  });

  it('about to break it flickers; not while it charges, and not with flashing reduced', () => {
    const { f, g } = up(15);
    const lit = () => {
      const seen = new Set<boolean>();
      for (let k = 0; k < 40; k++) {
        f.frame(45);
        const p = look(f, g);
        expect(p.count(f.rc.ramp(0).indices[2])).toBeGreaterThan(100); // its edge can always be made out
        seen.add(p.count(P.skyLight) > 50);
      }
      return seen;
    };
    f.push((v) => bubble(v, 20));
    expect(lit()).toEqual(new Set([true]));
    f.push((v) => bubble(v, 15));
    expect(lit()).toEqual(new Set([true, false]));
    lit();
    expect(lit()).toEqual(new Set([true])); // nobody shoots at it any more
    f.push((v) => bubble(v, 10));
    f.st.settings = { ...f.st.settings, reduceFlashing: true };
    expect(lit()).toEqual(new Set([true]));
    f.st.settings = { ...f.st.settings, reduceFlashing: false };
    f.push((v) => bubble(v, 60));
    f.push((v) => bubble(v, 55));
    expect(lit()).toEqual(new Set([true]));
  });

  it('about to break its edge is dotted; with flashing reduced its light goes round slowly', () => {
    const edge = (left: number) => {
      const { f, g } = up(left);
      return look(f, g).count(f.rc.ramp(0).indices[2]);
    };
    expect(edge(25)).toBeLessThan(0.7 * edge(30));
    const turns = (reduceFlashing: boolean) => {
      const { f, g } = up();
      f.st.settings = { ...f.st.settings, reduceFlashing };
      let [n, was] = [0, look(f, g)];
      for (let k = 0; k < 16; k++) {
        f.frame(70);
        const is = look(f, g);
        if (is.px.size !== was.px.size || [...is.px].some(([at, c]) => was.px.get(at) !== c)) n++;
        was = is;
      }
      return n;
    };
    expect(turns(false)).toBe(8);
    expect(turns(true)).toBe(2);
  });

  it('goes with the drone that makes it', () => {
    const f = renderSetup(lib);
    const g = new Shields();
    const at = (x: number) => (v: ViewSnapshot) => {
      v.units = v.units.filter((u) => u.id !== 71);
      v.units.push({ ...v.units.find((u) => u.id === RIFLE_A)!, id: 71, def: 'aegis_drone', x: x * 256, y: 300 * 256 });
      v.you.shields = [{ id: 71, owner: 0, x: x * 256, y: 300 * 256, r: 3, left: 100 }];
    };
    f.push(at(200), 20);
    f.push(at(208));
    f.push(at(216));
    f.frame(20);
    const { x } = f.client.interpolatedPos(71, f.rc.now, { x: 0, y: 0 })!;
    expect(x).toBeLessThan(214);
    expect(look(f, g).box()).toEqual({ x0: Math.round(x) - 48, y0: 252, x1: Math.round(x) + 48, y1: 348 });
  });

  it('costs nothing off the screen, and a new match starts without any', () => {
    const { f, g } = up();
    look(f, g);
    expect(g.count).toBeGreaterThan(1);
    expect(g.count).toBeLessThan(5);
    Object.assign(f.rc.cull, { x0: 0, y0: 0, x1: 300, y1: 200 });
    look(f, g);
    expect(g.count).toBe(0);
    Object.assign(f.rc.cull, { x0: 0, y0: 0, x1: 1024, y1: 1024 });
    g.reset();
    f.push(still);
    expect(look(f, g).count()).toBe(0);
    g.destroy();
  });
});
