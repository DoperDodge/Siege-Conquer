// What an ability puts up in the field (§9.1, §15.6 Raise Rampart) stands there at once; on screen it comes up out of the ground.
import '@fallpoint/shared';
import { SF } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { EntityLayers } from '../entities';
import { RISE_MS, RISE_STEP_MS } from '../rising';
import { artFor, fx, paint, renderSetup } from './helpers';

const lib = artFor(['bastion_copper_wall', 'tank_trap', 'landmine'], true);
afterAll(() => lib.destroy());

/** A row of five in the order in which the match lays it: the middle first, then further and further out. */
const ROW = [20, 19, 21, 18, 22];
const TY = 20;

/** The row has just been laid, or built (`id`), five of the same. Further down in its middle column there is one more. */
function row(def: string, id = 'field_work') {
  const f = renderSetup(lib);
  const layer = new EntityLayers();
  const base = f.client.view!.structures[0];
  f.push((v) => {
    const one = (n: number, tx: number, ty: number) => ({ ...base, id: n, def, tx, ty, w: 1, h: 1, state: 'active' as const, progress: 1000, hp: 350, maxHp: 350, flags: SF.OWN | SF.ACTIVE });
    v.structures = [one(69, ROW[0], TY + 8), ...ROW.map((tx, i) => one(70 + i, tx, TY))];
    v.units = [];
    v.events = ROW.map((tx) => fx(id, tx + 0.5, TY + 0.5));
  });
  let clock = 0;
  layer.track(f.rc);
  /** What is on the screen `ms` after it was laid. */
  const at = (ms: number) => {
    if (ms > clock) f.frame(ms - clock);
    clock = Math.max(clock, ms);
    layer.track(f.rc);
    layer.draw(f.rc);
    return paint(layer.ground.container);
  };
  /** How far each of the five reaches above its tile then (px), and below it. */
  const reach = (ms: number) => {
    const p = at(ms);
    return ROW.map((tx) => {
      const rows = Array.from({ length: 48 }, (_, i) => i - 16).filter((y) => p.within(tx * 16, TY * 16 + y, tx * 16 + 15, TY * 16 + y));
      return { up: 0 - rows[0], below: rows.at(-1)! - 15 };
    });
  };
  return { f, layer, at, reach };
}

describe('field works come up out of the ground', () => {
  it('level with it at first, then higher and higher until they stand', () => {
    const { reach } = row('bastion_copper_wall');
    let last = reach(0);
    expect(last.map((o) => o.up)).toEqual([0, 0, 0, 0, 0]);
    const heights = new Set<number>();
    for (let ms = 10; ms <= RISE_MS + 2 * RISE_STEP_MS; ms += 10) {
      const now = reach(ms);
      now.forEach((o, i) => {
        expect(o.up, `${ms} ms, number ${i}`).toBeGreaterThanOrEqual(last[i].up);
        expect(o.below, `${ms} ms, number ${i}`).toBe(0);
        heights.add(o.up);
      });
      last = now;
    }
    expect(last.map((o) => o.up)).toEqual([8, 8, 8, 8, 8]);
    expect(heights.size).toBeGreaterThan(5);
  });

  it('the middle of the row first, then outwards to both sides', () => {
    const { reach } = row('bastion_copper_wall');
    for (const ms of [40, 80, 120, 160]) {
      const [mid, a, b, c, d] = reach(ms).map((o) => o.up);
      expect([a, c], `${ms} ms`).toEqual([b, d]);
      expect(mid).toBeGreaterThanOrEqual(a);
      expect(a).toBeGreaterThanOrEqual(c);
      if (ms === 80) expect(mid).toBeGreaterThan(c);
    }
    expect(reach(RISE_MS)[0].up).toBe(8);
    expect(reach(RISE_MS + 1)[3].up).toBeLessThan(8);
  });

  it('every row starts in its own middle', () => {
    const { f, layer } = row('bastion_copper_wall');
    f.frame(1000);
    f.push((v) => {
      v.structures = [...v.structures, ...[30, 40].map((tx, i) => ({ ...v.structures[0], id: 80 + i, tx, ty: TY }))];
      // One row ends with the event of the ability that laid it.
      v.events = [fx('field_work', 30.5, TY + 0.5), fx('field_wall', 30.5, TY + 0.5), fx('field_work', 40.5, TY + 0.5)];
    });
    layer.track(f.rc);
    f.frame(100);
    layer.track(f.rc);
    layer.draw(f.rc);
    const p = paint(layer.ground.container);
    const above = (tx: number) => p.within(tx * 16, TY * 16 - 16, tx * 16 + 15, TY * 16 - 1);
    expect(above(30)).toBeGreaterThan(0);
    expect(above(40)).toBe(above(30));
  });

  it('then they look like any others', () => {
    const risen = row('bastion_copper_wall');
    const built = row('bastion_copper_wall', 'build_done');
    const all = [16 * 16, TY * 16 - 16, 24 * 16, TY * 16 + 32] as const;
    const stands = built.at(0).region(...all);
    expect(risen.at(0).region(...all)).not.toBe(stands);
    expect(risen.at(RISE_MS + 2 * RISE_STEP_MS).region(...all)).toBe(stands);
  });

  it('traps do as walls do; a mine is buried, it doesn’t come up', () => {
    const top = (def: string, ms: number) => row(def).reach(ms).map((o) => o.up);
    expect(top('tank_trap', 0)).not.toEqual(top('tank_trap', 1000));
    expect(top('landmine', 0)).toEqual(top('landmine', 1000));
  });

  it('a new match knows nothing of them', () => {
    const { f, layer, reach } = row('bastion_copper_wall');
    f.frame();
    layer.reset();
    expect(reach(0).map((o) => o.up)).toEqual([8, 8, 8, 8, 8]);
  });
});
