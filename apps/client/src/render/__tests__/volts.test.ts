// Electricity that goes off, and what it does while it lasts (§15.5, D-CLIENT-62): the wave of a Discharge, the bolt of an Overcharge,
// the shock of a live wire, sparks from whatever an EMP has knocked out and from whatever is overcharged.
import '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { SF, STATUS_BITS, UF, type StructureView, type UnitView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { BARRACKS, COMMANDER, HARVESTER, RIFLE_A } from '../../input/__tests__/helpers';
import { CACHE_SHAKE, EffectsLayer } from '../effects';
import { artFor, fx, paint, renderSetup, structOf } from './helpers';

const lib = artFor(['core', 'barracks', 'rifleman', 'harvester', 'commander_t1', 'tesla_tank'], true);
afterAll(() => lib.destroy());

const VOLTS: number[] = [P.white, P.foam, P.skyLight, P.sky, P.aquaLight];
/** Pixels of these colours and of all others, and how far the farthest is from a place (px). */
function around(p: ReturnType<typeof paint>, x: number, y: number) {
  const all = [...p.px].map(([k, c]) => ({ at: k.split(',').map(Number), c }));
  return { n: all.length, volts: all.every(({ c }) => VOLTS.includes(c)), far: Math.max(0, ...all.map(({ at }) => Math.hypot(at[0] - x, at[1] - y))) };
}
/** Something happens; then the picture so many ms after it. */
function play(ev: ViewEvent, edit: (v: ViewSnapshot) => void = () => {}, cull = { x0: -4000, y0: -4000, x1: 4000, y1: 4000 }) {
  const f = renderSetup(lib);
  const e = new EffectsLayer();
  f.rc.cull = cull;
  f.push((v) => {
    edit(v);
    v.events = [ev];
  });
  e.draw(f.rc, [], 0);
  let t = 0;
  return {
    f,
    at: (ms: number) => {
      for (; t < ms; t += 20) {
        f.frame(20);
        e.draw(f.rc, [], 0);
      }
      return paint(e.layer.container);
    },
  };
}

describe('what goes off', () => {
  it('a Discharge: a wave with lightning in it runs out as far as it knocks things out, and the ground shakes', () => {
    const { f, at } = play({ ...fx('discharge', 20, 20), r: 8 } as ViewEvent);
    const seen = [60, 200, 400].map((ms) => around(at(ms), 320, 320));
    expect(seen.every((s) => s.volts && s.n > 100)).toBe(true);
    expect(seen[0].far).toBeLessThan(90);
    expect(seen[1].far).toBeGreaterThan(seen[0].far + 20);
    expect(seen[2].far).toBeGreaterThan(8 * 16 - 12);
    expect(Math.max(...seen.map((s) => s.far))).toBeLessThan(8 * 16 + 8);
    expect(around(at(1500), 320, 320).n).toBe(0);
    expect(f.st.shake).toMatchObject(CACHE_SHAKE);
  });

  it('its wave runs through your view though the bank is beyond its edge', () => {
    const { at } = play({ ...fx('discharge', 20, 20), r: 8 } as ViewEvent, undefined, { x0: 420, y0: 250, x1: 600, y1: 400 });
    expect(at(380).within(420, 250, 600, 400)).toBeGreaterThan(20);
  });

  it('an Overcharge: a bolt from the ship to what it speeds up', () => {
    const cast = (ship: boolean) => play(fx('overcharge', 20, 20), (v) => {
      const u = v.units.find((x) => x.id === COMMANDER)!;
      Object.assign(u, { x: 10 * 4096, y: 20 * 4096 });
      if (!ship) v.units = v.units.filter((x) => x !== u);
    });
    const { at } = cast(true);
    const now = at(40);
    expect(around(now, 320, 320).volts).toBe(true);
    for (const x of [190, 230, 270]) expect(now.within(x, 290, x + 20, 336), `${x}`).toBeGreaterThan(5);
    expect(now.within(300, 300, 340, 340)).toBeGreaterThan(20);
    expect(at(500).within(160, 280, 280, 340)).toBe(0);
    // Out of an ally's ship that you don't see comes nothing.
    expect(cast(false).at(40).within(0, 0, 280, 1000)).toBe(0);
  });

  it('a live wire: a shock on whoever touches it', () => {
    const p = around(play(fx('live_wire', 20, 20)).at(60), 320, 320);
    expect([p.volts, p.n > 12, p.far < 24]).toEqual([true, true, true]);
  });

  it('a Tesla Tank that has grounded itself strikes sparks; it isn\'t a fortress coming to stand', () => {
    const { f, at } = play(fx('set_up', 20, 20), (v) => Object.assign(v.units.find((u) => u.id === RIFLE_A)!, { def: 'tesla_tank', x: 20 * 4096, y: 20 * 4096 }));
    const p = around(at(60), 320, 320);
    expect([p.volts, p.n > 3, p.far < 24]).toEqual([true, true, true]);
    expect(f.st.shake).toBeNull();
  });
});

describe('what lasts', () => {
  const EMP = [P.white, P.paleYellow, P.yellow];
  const bit = (id: (typeof STATUS_BITS)[number]) => 1 << STATUS_BITS.indexOf(id);
  /** A second of it: how many pixels in colours of an EMP and of an Overcharge there are at the Harvester, the Barracks and elsewhere, at most. */
  function second(unit: Partial<UnitView>, building: Partial<StructureView>, calm = false) {
    const f = renderSetup(lib);
    f.st.settings = { ...f.st.settings, reduceFlashing: calm };
    const e = new EffectsLayer();
    const most = { unit: [0, 0], building: [0, 0], else: 0 };
    let sum = 0;
    for (let i = 0; i < 20; i++) {
      f.push((v) => {
        Object.assign(v.units.find((u) => u.id === HARVESTER)!, unit);
        Object.assign(structOf(v, BARRACKS), building);
      });
      e.draw(f.rc, [], 0);
      const p = paint(e.layer.container);
      const at = { unit: [14 * 16 - 18, 12 * 16 - 34, 14 * 16 + 18, 12 * 16 + 20], building: [16 * 16 - 8, 4 * 16 - 24, 18 * 16 + 8, 7 * 16 + 10] } as const;
      let n = p.count();
      sum += n;
      for (const k of ['unit', 'building'] as const) {
        const [x0, y0, x1, y1] = at[k];
        [EMP, VOLTS].forEach((colors, c) => (most[k][c] = Math.max(most[k][c], p.within(x0, y0, x1, y1, colors.slice(1)))));
        n -= p.within(x0, y0, x1, y1);
      }
      most.else = Math.max(most.else, n);
    }
    e.destroy();
    return { ...most, sum };
  }

  it('sparks fly from what an EMP has knocked out, others rise from what is overcharged, none from the rest', () => {
    const none = second({}, {});
    expect(none).toEqual({ unit: [0, 0], building: [0, 0], else: 0, sum: 0 });
    const emp = second({ status: bit('emp') }, { flags: SF.OWN | SF.DISABLED });
    expect([emp.unit[0] > 5, emp.building[0] > 9, emp.unit[1], emp.building[1], emp.else]).toEqual([true, true, 0, 0, 0]);
    const over = second({ status: bit('overcharged') }, { flags: SF.OWN | SF.OVERCHARGED });
    expect([over.unit[1] > 8, over.building[1] > 16, over.unit[0], over.building[0], over.else]).toEqual([true, true, 0, 0, 0]);
  });

  it('no arcs flash up on it with "Reduce flashing", the sparks do', () => {
    const [flashes, calm] = [false, true].map((c) => second({ status: bit('emp') }, { flags: SF.OWN | SF.DISABLED }, c).sum);
    expect(calm).toBeGreaterThan(30);
    expect(calm).toBeLessThan(0.6 * flashes);
  });

  it('none from a unit that is inside something', () => {
    expect(second({ status: bit('emp') | bit('overcharged'), flags: UF.OWN | UF.INSIDE }, {}).unit).toEqual([0, 0]);
  });
});
