// A Core Relaunch in the world (§13.8): thruster glow during the prep, lift-off (the landing in reverse), the pod over
// the landing spot, the Core unfolding on touchdown, and nothing of it left on the ground in between. Drawn by the real
// passes on a real client, then checked pixel by pixel (helpers.ts paint).
import '@fallpoint/shared';
import { POD_DESCENT_TICKS } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { SF, type StructureView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { CORE } from '../../input/__tests__/helpers';
import { EffectsLayer, GLOW_REACH, thrusterFlameImage, thrusterGlowImage } from '../effects';
import { EntityLayers, UNFOLD_TICKS } from '../entities';
import { FOLD_TICKS, LIFT_TICKS, LandingFx, POD_FADE, POD_START_ALT, liftPath, podCoverage } from '../landing';
import { OverlayLayer } from '../overlays';
import { artFor, fx, paint, renderSetup, structOf } from './helpers';

const lib = artFor(['core', 'barracks', 'rifleman', 'commander_t1', 'harvester'], true);
afterAll(() => lib.destroy());

/** The fixture's Core: 4×4 tiles at (4, 4), so 64..127 px, centre (96, 96). */
const X0 = 64;
const X1 = 127;
const C = 96;

const flying = (v: ViewSnapshot) => {
  const s = structOf(v, CORE);
  s.state = 'packed';
  s.flags |= SF.FLYING;
};
const burning = (v: ViewSnapshot) => (structOf(v, CORE).flags |= SF.THRUSTERS);
const event = (id: string, tx = 6, ty = 6, owner = 0) => (v: ViewSnapshot) => v.events.push(fx(id, tx, ty, owner));
const all = (...edits: ((v: ViewSnapshot) => unknown)[]) => (v: ViewSnapshot) => edits.forEach((e) => e(v));

describe('lift-off and descent paths', () => {
  it('stays on the ground while the Core folds, then climbs faster and faster to the top', () => {
    expect(liftPath(100, 100)).toBe(1);
    expect(liftPath(100 + FOLD_TICKS, 100)).toBe(1);
    let last = 1;
    let step = 0;
    for (let t = 100 + FOLD_TICKS + 1; t <= 100 + LIFT_TICKS; t++) {
      const y = liftPath(t, 100);
      expect(last - y).toBeGreaterThan(step);
      step = last - y;
      last = y;
    }
    expect(last).toBe(0);
    expect(liftPath(100 + LIFT_TICKS + 5, 100)).toBe(0);
  });

  it('dithers the pod in and out at the top of its path only', () => {
    expect(podCoverage(0)).toBe(4);
    expect(podCoverage(POD_FADE * 0.5)).toBe(8);
    expect(podCoverage(POD_FADE * 0.9)).toBe(12);
    expect(podCoverage(POD_FADE)).toBe(16);
    expect(podCoverage(1)).toBe(16);
    expect(podCoverage(-1)).toBe(4);
  });
});

describe('relaunch pods (LandingFx)', () => {
  it('lift-off: the Core folds on its footprint, then its pod climbs away and is gone', () => {
    const f = renderSetup(lib);
    const land = new LandingFx();
    f.push(all(flying, event('core_launch')));
    land.track(f.rc);
    expect(land.podCount).toBe(1);
    // Folding: the Core's own sheet, inside its footprint and overhang, nothing in the sky yet.
    land.draw(f.rc);
    const folding = paint(land.layer.container).box()!;
    expect(folding.x0).toBeGreaterThanOrEqual(X0 - 8);
    expect(folding.x1).toBeLessThanOrEqual(X1 + 8);
    const heights: number[] = [];
    for (let i = 0; i < LIFT_TICKS + 4; i++) {
      f.push(flying);
      land.track(f.rc);
      if (!land.podCount) break;
      land.draw(f.rc);
      heights.push(paint(land.layer.container).box()!.y0);
    }
    expect(land.podCount).toBe(0);
    // It climbs past the landing's starting height and never sinks once it has left the ground.
    expect(Math.min(...heights)).toBeLessThanOrEqual(C - POD_START_ALT + 8);
    const climb = heights.slice(FOLD_TICKS + 4);
    for (let i = 1; i < climb.length; i++) expect(climb[i]).toBeLessThanOrEqual(climb[i - 1] + 6); // ±flames and frame sizes
    // Its last flames burn out within half a second.
    for (let i = 0; i < 6; i++) {
      f.frame(90);
      land.draw(f.rc);
    }
    expect(paint(land.layer.container).count()).toBe(0);
    land.destroy();
  });

  it('descent: the pod comes down on the announced spot until the Core is on the ground', () => {
    const f = renderSetup(lib);
    const land = new LandingFx();
    f.push(all(flying, event('core_fall', 30, 20)));
    land.track(f.rc);
    expect(land.podCount).toBe(1);
    let last = -Infinity;
    for (let i = 0; i < POD_DESCENT_TICKS; i++) {
      f.push(flying);
      land.track(f.rc);
      land.draw(f.rc);
      expect(land.podCount).toBe(1);
      if (i % 10 === 9) {
        const b = paint(land.layer.container).box()!;
        const bottom = b.y1;
        expect(bottom).toBeGreaterThanOrEqual(20 * 16 - 1); // its shadow marks the spot on the ground
        expect(b.y0).toBeGreaterThan(last); // the pod itself keeps coming down
        last = b.y0;
      }
    }
    expect(last).toBeGreaterThan(20 * 16 - 60);
    f.push(event('core_land', 30, 20));
    land.track(f.rc);
    expect(land.podCount).toBe(0);
    land.destroy();
  });

  it("another player's touchdown leaves this pod in the sky; one that never lands is dropped soon after it was due", () => {
    const f = renderSetup(lib);
    const land = new LandingFx();
    f.push(event('core_fall', 30, 20, 1));
    land.track(f.rc);
    f.push(event('core_land', 50, 50, 0));
    land.track(f.rc);
    expect(land.podCount).toBe(1);
    f.push(undefined, POD_DESCENT_TICKS);
    f.frame(50);
    land.track(f.rc);
    expect(land.podCount).toBe(1); // late by a moment: still coming
    f.push(undefined, 20);
    f.frame(50);
    land.track(f.rc);
    expect(land.podCount).toBe(0);
    // A new match forgets them all.
    f.push(event('core_launch'));
    land.track(f.rc);
    land.reset();
    expect(land.podCount).toBe(0);
    land.destroy();
  });
});

describe('the Core itself', () => {
  const drawn = (e: EntityLayers, rc: Parameters<EntityLayers['draw']>[0]) => {
    e.draw(rc);
    return paint(e.ground.container);
  };
  const core = (e: EntityLayers, rc: Parameters<EntityLayers['draw']>[0]) => drawn(e, rc).region(X0, X0, X1, X1);

  it('is not on the ground while it flies: no sprite and nothing to select', () => {
    const f = renderSetup(lib);
    const e = new EntityLayers();
    expect(drawn(e, f.rc).at(C, C)).toBeGreaterThanOrEqual(0);
    expect(f.rc.marks.items.slice(0, f.rc.marks.n).some((m) => m.id === CORE)).toBe(true);
    f.push(flying);
    expect(drawn(e, f.rc).at(C, C)).toBe(-1);
    expect(f.rc.marks.items.slice(0, f.rc.marks.n).some((m) => m.id === CORE)).toBe(false);
    e.destroy();
  });

  it('unfolds where it touches down (and after a reboot), then stands as before', () => {
    for (const id of ['core_land', 'core_reboot']) {
      const f = renderSetup(lib);
      const e = new EntityLayers();
      const idle = new Set([core(e, f.rc)]);
      for (let i = 0; i < 40; i++) {
        f.push();
        idle.add(core(e, f.rc));
      }
      f.push(event(id));
      e.track(f.rc);
      expect(idle.has(core(e, f.rc))).toBe(false);
      const seen = new Set<string>();
      for (let i = 0; i < UNFOLD_TICKS - 2; i++) {
        f.push();
        e.track(f.rc);
        seen.add(core(e, f.rc));
      }
      expect([...seen].filter((s) => !idle.has(s)).length).toBeGreaterThanOrEqual(4); // the last frames are the finished Core
      f.push(undefined, 10);
      f.frame(200);
      expect(idle.has(core(e, f.rc))).toBe(true);
      e.destroy();
    }
  });

  it('ignores a touchdown with no Core of that footprint in view', () => {
    const f = renderSetup(lib);
    const e = new EntityLayers();
    const before = core(e, f.rc);
    f.push(event('core_land', 40, 40, 1));
    e.track(f.rc);
    expect(core(e, f.rc)).toBe(before);
    e.destroy();
  });

  it('pulls no laser links along while it flies', () => {
    const link = (v: ViewSnapshot) => {
      const a = structOf(v, CORE) as StructureView & { links: number[] };
      const b = v.structures.find((s) => s.def === 'barracks' && s.owner === 0) as StructureView & { links: number[] };
      a.links = [b.id];
      b.links = [CORE];
    };
    // Between the Core (centre 96, 96) and the barracks (tiles 16..17 × 4..6, centre 272, 88): halfway, x 184.
    const beam = (edit: (v: ViewSnapshot) => unknown) => {
      const f = renderSetup(lib);
      f.st.overlays.grid = true;
      const o = new OverlayLayer();
      f.push(all(link, edit));
      o.draw(f.rc);
      const n = paint(o.layer.container).within(140, 80, 239, 103);
      o.destroy();
      return n;
    };
    expect(beam(() => {})).toBeGreaterThan(40);
    expect(beam(flying)).toBe(0);
  });
});

describe('thruster glow (§13.8 "visible to anyone who can see it")', () => {
  it('is a dithered halo round the footprint, hottest at its edge, flickering between three densities', () => {
    const half = 32;
    const r = half + GLOW_REACH;
    const sizes = [0, 1, 2].map((k) => {
      const img = thrusterGlowImage(half, k);
      expect([img.w, img.h]).toEqual([2 * r, 2 * r]);
      expect(img.px[0]).toBeGreaterThan(200); // a corner is outside the halo (transparent)
      const row = (y: number) => Array.from(img.px.slice(y * img.w + r - half, y * img.w + r + half)).filter((c) => c < 64).length;
      expect(row(GLOW_REACH - 2)).toBeGreaterThan(row(2)); // thins outward
      return img.px.filter((c) => c < 64).length;
    });
    expect(sizes[1]).toBeGreaterThan(sizes[0]);
    expect(sizes[2]).toBeLessThan(sizes[0]);
  });

  it('has three different flames licking down from the nozzle', () => {
    const f = [0, 1, 2].map((k) => thrusterFlameImage(k));
    for (const i of f) {
      expect([i.w, i.h]).toEqual([5, 9]);
      expect(i.px[2]).toBe(P.white); // white-hot at the nozzle
    }
    expect(new Set(f.map((i) => i.px.join())).size).toBe(3);
  });

  it('burns on the ground round a Core as long as its thrusters do, for its owner and for others', () => {
    const f = renderSetup(lib);
    const e = new EffectsLayer();
    const halo = () => {
      e.draw(f.rc, [], 0);
      return paint(e.decals.container).within(X0, X0 - GLOW_REACH, X1, X0 - 1, [P.amber, P.orange, P.redOrange]);
    };
    f.push();
    expect(halo()).toBe(0);
    f.push(burning);
    expect(halo()).toBeGreaterThan(100);
    // Flames under the front edge, over the ground.
    expect(paint(e.layer.container).box()!.y1).toBeGreaterThan(X1);
    // An enemy's Core glows the same.
    f.push(
      all(burning, (v) => {
        structOf(v, CORE).owner = 1;
      }),
    );
    expect(halo()).toBeGreaterThan(100);
    f.push((v) => (structOf(v, CORE).flags &= ~SF.THRUSTERS));
    expect(halo()).toBe(0);
    e.destroy();
  });

  it('holds still with reduced flashing', () => {
    const count = (reduce: boolean) => {
      const f = renderSetup(lib, { settings: { reduceFlashing: reduce } });
      const e = new EffectsLayer();
      const seen = new Set<number>();
      for (let i = 0; i < 12; i++) {
        f.push(burning);
        f.frame(70);
        e.draw(f.rc, [], 0);
        seen.add(paint(e.decals.container).count());
      }
      e.destroy();
      return seen.size;
    };
    expect(count(false)).toBeGreaterThan(1);
    expect(count(true)).toBe(1);
  });
});
