// A Core going up (blast.ts): the wreck stands while charges run over it, flashes white, crumbles under the fireball.
// Drawn by the real entity and effects passes on a real client, then checked pixel by pixel (helpers.ts paint).
import '@fallpoint/shared';
import { CORE_BLAST_FRAMES, CORE_BLAST_H, CORE_BLAST_W, coreBlastFrame, opaqueBounds } from '@fallpoint/shared/art/index';
import { P } from '@fallpoint/shared/data/palette';
import { afterAll, describe, expect, it } from 'vitest';
import type { FinaleState } from '../../game/finale';
import { CORE_BLAST_MS, CORE_CHARGE_MS, CORE_FLASH_MS, FxClock, blastFrame, wreckCoverage } from '../blast';
import { CORE_BLAST_SHAKE, EffectsLayer } from '../effects';
import { EntityLayers } from '../entities';
import { artFor, fx, paint, renderSetup } from './helpers';

const lib = artFor(['core', 'rifleman'], true);
afterAll(() => lib.destroy());

/** The Core's middle is the tile corner (30, 30): its footprint is 448..511 both ways. */
const AT = 30 * 16;

function rig(settings = {}, events = [fx('core_explosion', 30, 30, 1)]) {
  const r = renderSetup(lib, { settings });
  const entities = new EntityLayers();
  const effects = new EffectsLayer();
  const draw = () => {
    entities.track(r.rc);
    entities.draw(r.rc);
    effects.draw(r.rc, [], 0);
  };
  draw();
  r.push((v) => {
    v.units = [];
    v.structures = [];
    v.events.push(...events);
  });
  draw();
  let age = 0;
  return {
    ...r,
    entities,
    effects,
    /** Go on to `ms` after the event, in frames of at most 16 ms. */
    to(ms: number) {
      while (age < ms) {
        const step = Math.min(16, ms - age);
        age += step;
        r.frame(step);
        draw();
      }
      return { ground: paint(entities.ground.container), over: paint(effects.layer.container) };
    },
  };
}

describe('the art', () => {
  const frames = Array.from({ length: CORE_BLAST_FRAMES }, (_, f) => coreBlastFrame(f));
  const count = (f: number) => frames[f].px.reduce((n, c) => n + (c === 255 ? 0 : 1), 0);

  it('swells past the Core’s footprint, stays inside its canvas and thins out to almost nothing', () => {
    let widest = 0;
    for (const img of frames) {
      const b = opaqueBounds(img)!;
      expect(b.x0).toBeGreaterThan(0);
      expect(b.y0).toBeGreaterThan(0);
      expect(b.x1).toBeLessThan(CORE_BLAST_W);
      expect(b.y1).toBeLessThan(CORE_BLAST_H);
      widest = Math.max(widest, b.x1 - b.x0);
    }
    expect(widest).toBeGreaterThan(64 + 16);
    for (let f = 1; f < 9; f++) expect(count(f)).toBeGreaterThan(count(f - 1));
    expect(count(CORE_BLAST_FRAMES - 1)).toBeLessThan(count(12) / 5);
  });

  it('cools from white to dark red to smoke', () => {
    const share = (f: number, colors: readonly number[]) => frames[f].px.reduce((n, c) => n + (colors.includes(c) ? 1 : 0), 0) / count(f);
    expect(share(0, [P.white, P.paleYellow])).toBeGreaterThan(0.8);
    expect(share(12, [P.amber, P.orange, P.redOrange, P.yellow])).toBeGreaterThan(0.5);
    expect(share(24, [P.night, P.slate, P.plumGrey, P.lavGrey])).toBeGreaterThan(0.9);
  });

  it('is the same every time it is drawn', () => {
    expect(coreBlastFrame(9).px).toEqual(frames[9].px);
  });
});

describe('timing', () => {
  it('the wreck stands until the fireball is over it, then crumbles', () => {
    expect(wreckCoverage(0)).toBe(16);
    expect(wreckCoverage(CORE_CHARGE_MS + 100)).toBe(16);
    let last = 16;
    for (let t = 0; t < 700; t += 10) {
      expect(wreckCoverage(t)).toBeLessThanOrEqual(last);
      last = wreckCoverage(t);
    }
    expect(last).toBe(0);
    expect(blastFrame(CORE_CHARGE_MS - 1)).toBe(-1);
    expect(blastFrame(CORE_CHARGE_MS)).toBe(0);
    expect(blastFrame(CORE_BLAST_MS - 1)).toBe(CORE_BLAST_FRAMES - 1);
    expect(blastFrame(CORE_BLAST_MS + 1)).toBe(-1);
  });

  it('the clock keeps real time, falls behind through a finale, and is back in step for the next match', () => {
    const c = new FxClock();
    c.tick(1000, null);
    c.tick(1016, null);
    expect([c.now, c.dt]).toEqual([1016, 16]);
    const f: FinaleState = { t0: 1016, stage: 'cut', won: true, winner: 0, blast: null };
    for (let t = 1032; t <= 3016; t += 16) c.tick(t, f);
    expect(c.now).toBeLessThan(2000);
    expect(c.dt).toBeLessThan(8);
    c.tick(5016, f);
    expect(c.dt).toBe(100); // a stall never jumps
    c.reset();
    c.tick(5032, null);
    expect(c.now).toBe(5032);
  });
});

describe('on screen', () => {
  it('draws the wreck where the Core stood, white as it blows, then leaves the ground clear', () => {
    const r = rig();
    const charges = r.to(100);
    expect(charges.ground.within(AT - 32, AT - 32, AT + 31, AT + 31)).toBeGreaterThan(3000);
    expect(charges.ground.within(AT - 32, AT - 32, AT + 31, AT + 31, [P.white])).toBeLessThan(400);
    expect(charges.over.count()).toBeGreaterThan(0);
    const flash = r.to(CORE_CHARGE_MS + CORE_FLASH_MS / 2);
    expect(flash.ground.within(AT - 32, AT - 32, AT + 31, AT + 31, [P.white])).toBeGreaterThan(3000);
    const after = r.to(CORE_CHARGE_MS + CORE_FLASH_MS + 20);
    expect(after.ground.within(AT - 32, AT - 32, AT + 31, AT + 31, [P.white])).toBeLessThan(400);
    expect(r.to(CORE_CHARGE_MS + 310).ground.count()).toBe(0);
    // The fireball covers more than the wreck did.
    expect(r.to(CORE_CHARGE_MS + 420).over.within(AT - 48, AT - 48, AT + 47, AT + 47)).toBeGreaterThan(5000);
    expect(r.to(CORE_BLAST_MS + 1200).over.count()).toBe(0);
    expect(r.rc.blasts.list).toHaveLength(0);
  });

  it('never flashes white with flashing reduced', () => {
    const r = rig({ reduceFlashing: true });
    const { ground } = r.to(CORE_CHARGE_MS + CORE_FLASH_MS / 2);
    expect(ground.within(AT - 32, AT - 32, AT + 31, AT + 31)).toBeGreaterThan(3000);
    expect(ground.within(AT - 32, AT - 32, AT + 31, AT + 31, [P.white])).toBeLessThan(400);
  });

  it('shakes the screen as it blows, not before', () => {
    const r = rig();
    r.to(CORE_CHARGE_MS - 20);
    expect(r.st.shake).toBeNull();
    r.to(CORE_CHARGE_MS + 20);
    expect(r.st.shake).toMatchObject({ amp: CORE_BLAST_SHAKE.amp, ms: CORE_BLAST_SHAKE.ms });
  });

  it('shows the end of one that began while another view was open, without its debris', () => {
    const r = renderSetup(lib);
    const effects = new EffectsLayer();
    effects.draw(r.rc, [], 0);
    r.push((v) => v.events.push(fx('core_explosion', 30, 30, 1)));
    r.frame(CORE_CHARGE_MS + 500); // the Tactical View: nothing drawn
    effects.draw(r.rc, [], 0);
    expect(effects.particles.n).toBe(0);
    expect(r.st.shake).toBeNull();
    expect(paint(effects.layer.container).within(AT - 48, AT - 60, AT + 47, AT + 47)).toBeGreaterThan(3000);
  });
});
