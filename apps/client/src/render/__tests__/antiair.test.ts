// Fighting aircraft (D-CLIENT-68): guns flash where their barrels end, hits are up where the target flies, flak bursts in the
// air, and an Arclight's lightning comes out of its glass, fed by its comrades (D-FAC-43).
import '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { STATUS_BITS, UF, type UnitView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { RIFLE_A } from '../../input/__tests__/helpers';
import { artFor, paint, play, renderSetup } from './helpers';
import { EffectsLayer } from '../effects';

const lib = artFor(['core', 'barracks', 'rifleman', 'harvester', 'commander_t1', 'rook', 'arclight', 'gunship', 'stormcrow', 'gun_buggy', 'battle_tank', 'coil_rover', 'arc_trooper', 'linesman', 'lancer_sentinel'], true);
afterAll(() => lib.destroy());

const PX = 256;
const [X, Y] = [320, 320];
type Spec = [def: string, x: number, y: number, o?: Partial<UnitView>];
/** Units put there, in native px; everything else of the fixture is far away. */
const stand = (...list: Spec[]) => (v: ViewSnapshot) => {
  const proto = v.units.find((u) => u.id === RIFLE_A)!;
  list.forEach(([def, x, y, o], i) => v.units.push({ ...proto, id: 90 + i, def, x: x * PX, y: y * PX, flags: UF.OWN, charge: 50, ...o }));
};
const shot = (id: string, x2: number, y2: number, o: Partial<ViewEvent> = {}): ViewEvent => ({ t: 'fx', id, x: X * PX, y: Y * PX, x2: x2 * PX, y2: y2 * PX, owner: 0, ...o }) as ViewEvent;
const at = (id: string, x: number, y: number, o: Partial<ViewEvent> = {}): ViewEvent => ({ t: 'fx', id, x: x * PX, y: y * PX, owner: 0, ...o }) as ViewEvent;
/** How high aircraft of that kind fly above the ground, px. */
const alt = (def: string) => lib.sheet(`u/${def}`)!.meta!.altitude as number;
const bit = (id: (typeof STATUS_BITS)[number]) => 1 << STATUS_BITS.indexOf(id);
/** How high above the ground what is lit from x0 to x1 is, on average, px. */
const height = (p: ReturnType<typeof paint>, x0: number, x1: number, colors?: number[]) => {
  const ys = [...p.px].filter(([, c]) => !colors || colors.includes(c)).map(([k]) => k.split(',').map(Number)).filter(([x, y]) => x >= x0 && x <= x1 && Math.abs(y - Y) <= 24).map(([, y]) => y);
  return Y - ys.reduce((s, y) => s + y, 0) / ys.length;
};
const mid = (b: { x0: number; y0: number; x1: number; y1: number } | null) => b && [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

describe('the flash of a gun', () => {
  const FLASH: number[] = [P.yellow, P.paleYellow];
  const flash = (weapon: string, x2: number, y2: number) => {
    const p = play(lib, shot(weapon, x2, y2)).at(0);
    // (Near the gun: where a ray hits it sparks as well.)
    const px = [...p.px].filter(([, c]) => FLASH.includes(c)).map(([k]) => k.split(',').map(Number)).filter(([x, y]) => Math.hypot(x - X, y - Y) < 40);
    expect(px.length).toBeGreaterThan(3);
    return mid({ x0: Math.min(...px.map((q) => q[0])), y0: Math.min(...px.map((q) => q[1])), x1: Math.max(...px.map((q) => q[0])), y1: Math.max(...px.map((q) => q[1])) })!;
  };

  it.each([['rook', 'rook_flak'], ['battle_tank', 'cannon'], ['lancer_sentinel', 'lance']])('of a %s is where its barrel ends, whichever way it fires', (def, weapon) => {
    const { muzzleF: f, muzzleR: r, muzzleZ: z } = lib.sheet(`u/${def}#turret`)!.meta as Record<string, number>;
    expect(Math.abs(r)).toBe(def === 'lancer_sentinel' ? 4 : 0); // (on its arm)
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const [x, y] = flash(weapon, X + 100 * dx, Y + 100 * dy);
      expect(Math.abs(x - (X + dx * f - dy * r)), `x ${dx},${dy}: ${x}`).toBeLessThanOrEqual(1.5);
      expect(Math.abs(y - (Y + dy * f + dx * r - z)), `y ${dx},${dy}: ${y}`).toBeLessThanOrEqual(1.5);
    }
  });

  it('of a Rocket Trooper is in front of the man', () => {
    expect(flash('rocket', X + 100, Y).map(Math.round)).toEqual([X + 5, Y]);
  });
});

describe('a hit on something that flies', () => {
  const T = X + 100;
  /** What sparks at the target: how far above the place it stands or hovers over, px (null: nothing there). */
  const hit = (weapon: string, ...units: Spec[]) => {
    const p = play(lib, shot(weapon, T, Y), stand(...units)).at(0);
    const px = [...p.px.keys()].map((k) => k.split(',').map(Number)).filter(([x, y]) => x >= T - 2 && x <= T + 2 && Math.abs(y - Y) <= 24);
    return px.length ? Y - (Math.min(...px.map((q) => q[1])) + Math.max(...px.map((q) => q[1]))) / 2 : null;
  };

  it('is up there, by lightning, a ray or bullets; one on the ground stays on it', () => {
    for (const weapon of ['arc_lamp', 'pulse', 'jeep_mg']) {
      for (const def of ['gunship', 'stormcrow']) expect(Math.abs(hit(weapon, [def, T, Y])! - alt(def)), `${weapon} ${def}`).toBeLessThanOrEqual(2);
      if (weapon !== 'arc_lamp') expect(Math.abs(hit(weapon, ['gun_buggy', T, Y])!), weapon).toBeLessThanOrEqual(1);
    }
    // Whoever is meant is who stands or hovers at that very place, not whoever is over it.
    expect(Math.abs(hit('pulse', ['gun_buggy', T, Y], ['gunship', T + 3, Y])!)).toBeLessThanOrEqual(1);
    // What can't hit aircraft doesn't.
    expect(Math.abs(hit('buggy_mg', ['gunship', T, Y])!)).toBeLessThanOrEqual(1);
  });

  it('also when it was its last: then it is where it has just been', () => {
    const f = renderSetup(lib);
    const e = new EffectsLayer();
    f.push(stand(['gunship', T, Y]));
    e.draw(f.rc, [], 0);
    f.push((v) => {
      v.units = v.units.filter((u) => u.id !== 90);
      v.events = [shot('pulse', T, Y)];
    });
    e.draw(f.rc, [], 0);
    const p = paint(e.layer.container);
    expect(p.within(T - 2, Y - alt('gunship') - 1, T + 2, Y - alt('gunship') + 1)).toBeGreaterThan(0);
    expect(p.within(T - 2, Y + 2, T + 2, Y + 12)).toBe(0);
  });

  it('lightning jumps from one to the next up there too', () => {
    const up = alt('gunship');
    const [A, B, LOW_A, LOW_B]: Spec[] = [['gunship', X, Y], ['gunship', T, Y], ['gun_buggy', X, Y], ['gun_buggy', T, Y]];
    const jump = (o: Partial<ViewEvent>, units: Spec[], ends: number[]) => {
      const p = play(lib, at('chain', X, Y, { x2: T * PX, y2: Y * PX, ...o } as Partial<ViewEvent>), stand(...units)).at(0);
      expect(p.within(X + 20, Y - up - 5, T - 20, Y + 5)).toBeGreaterThan(40);
      // (The line itself: where it strikes there is a flash, 6 px wide to each side.)
      [height(p, X, X + 4), height(p, T - 11, T - 7)].forEach((h, i) => expect(Math.abs(h - ends[i]), `${JSON.stringify(o)} ${units.map(([d]) => d)} ${i}: ${h}`).toBeLessThanOrEqual(1.5));
    };
    jump({}, [A, B], [up, up]);
    jump({}, [LOW_A, LOW_B], [0, 0]);
    jump({}, [LOW_A, B], [0, up]);
    // Out of the fog, or into it: as high as at the end that is seen.
    jump({ cut: 'from' } as Partial<ViewEvent>, [B], [up, up]);
    jump({ cut: 'to' } as Partial<ViewEvent>, [A], [up, up]);
  });

  it('a rocket goes off on it, a shell on the ground', () => {
    const where = (id: string, ...units: Spec[]) => mid(play(lib, at(id, T, Y), stand(...units)).at(0).box())![1] - Y;
    expect(Math.abs(where('impact', ['gunship', T, Y]) + alt('gunship'))).toBeLessThanOrEqual(2);
    expect(Math.abs(where('impact', ['gun_buggy', T, Y]))).toBeLessThanOrEqual(2);
    expect(Math.abs(where('impact'))).toBeLessThanOrEqual(2);
  });
});

describe('flak', () => {
  it('flies up there, over its shadow; a shell for the ground stays low', () => {
    const fly = (weapon: string) => {
      const pr = { id: 7, owner: 0, weapon, x: X * PX, y: Y * PX, dir: 0, arcH: 0 };
      const { f, at: look } = play(lib, [], (v) => (v.projectiles = [pr]));
      f.push((v) => (v.projectiles = [pr]), 20);
      return look(500);
    };
    const flak = fly('rook_flak');
    expect(flak.within(X - 4, Y - 11, X + 4, Y - 4)).toBeGreaterThan(0);
    expect([flak.at(X, Y), flak.count()]).toEqual([P.night, flak.within(X - 4, Y - 11, X + 4, Y - 4) + 1]);
    const shell = fly('cannon');
    expect(shell.within(X - 4, Y - 3, X + 4, Y + 3)).toBe(shell.count());
  });

  it('bursts in a puff of smoke up there, and leaves no mark on the ground', () => {
    const up = alt('gunship');
    const marks = (...ev: ViewEvent[]) => play(lib, ev).ground().count();
    const none = marks(); // (a crater under the Core)
    const burst = play(lib, at('air_burst', X, Y, { r: 4096 } as Partial<ViewEvent>), stand(['gunship', X, Y]));
    const DARK: number[] = [P.ink, P.night, P.slate];
    const dark = (ms: number) => burst.at(ms).count() && burst.at(ms).within(X - 20, Y - up - 20, X + 20, Y - up + 20, DARK);
    // A flash, by then a dark cloud; it thins out and is soon gone.
    expect([dark(0), burst.at(0).count() > 20, Math.abs(mid(burst.at(0).box())![1] - (Y - up)) <= 8]).toEqual([0, true, true]);
    expect(burst.ground().count()).toBe(none);
    const thick = dark(200);
    expect(thick).toBeGreaterThan(50);
    const thin = dark(420);
    expect([thin > 5, thin < thick / 2, burst.at(700).count()]).toEqual([true, true, 0]);
    // Many go off around the target: it can still be seen in the middle of them.
    const many = [...Array(12)].map(() => at('air_burst', X, Y, { r: 4096 } as Partial<ViewEvent>));
    const p = play(lib, many, stand(['gunship', X, Y])).at(260);
    const sides = [[-20, -6, -8, 6], [8, -6, 20, 6], [-6, -20, 6, -8], [-6, 8, 6, 20]].map(([x0, y0, x1, y1]) => p.within(X + x0, Y - up + y0, X + x1, Y - up + y1, DARK) > 10);
    expect(sides).toEqual([true, true, true, true]);
    expect(p.within(X - 1, Y - up - 1, X + 1, Y - up + 1)).toBe(0);
    // A spark on the target, whatever stands under it; on one that has got away or is gone already at the height of most of them.
    const spark = (...units: Spec[]) => height(play(lib, at('air_burst', X, Y, { r: 4096 } as Partial<ViewEvent>), stand(...units)).at(0), X - 3, X + 3, [P.yellow]);
    expect([spark(['gun_buggy', X, Y], ['stormcrow', X + 3, Y]), spark(), spark(['gun_buggy', X, Y])]).toEqual([alt('stormcrow'), 7, 7]);
    expect(marks(at('boom', X, Y, { r: 4096 } as Partial<ViewEvent>))).toBeGreaterThan(none + 20);
  });
});

describe('an Arclight', () => {
  const LIGHT: number[] = [P.white, P.foam, P.aquaLight, P.skyLight, P.aqua];
  const lamp: Spec = ['arclight', X, Y];
  const target: Spec = ['gunship', X + 100, Y, { owner: 1, flags: UF.HOSTILE | UF.AIR }];
  /** How much light there is half way between the lamp and a place to the west of it. */
  const between = (x: number, ...units: Spec[]) => {
    const z = Math.round(lib.sheet('u/arclight#turret')!.meta!.muzzleZ as number);
    const p = play(lib, shot('arc_lamp', X + 100, Y), stand(lamp, target, ...units)).at(0);
    const m = Math.round((X + x) / 2);
    return p.within(m - 6, Y - z - 6, m + 6, Y + 6, LIGHT);
  };

  it('strikes from its glass, without the flash of a gun', () => {
    const [f, z] = ['muzzleF', 'muzzleZ'].map((k) => Math.round(lib.sheet('u/arclight#turret')!.meta![k] as number));
    const p = play(lib, shot('arc_lamp', X + 100, Y), stand(lamp, target)).at(0);
    expect(p.within(X + f - 2, Y - z - 2, X + f + 2, Y - z + 2, LIGHT)).toBeGreaterThan(5);
    expect(p.count(P.yellow) + p.count(P.paleYellow)).toBe(0);
    expect(p.box()!.y1).toBeLessThan(Y);
  });

  it('whoever makes it stronger feeds it: an arc from each of them as it strikes', () => {
    const W = X - 40;
    expect(between(W)).toBe(0);
    for (const def of ['coil_rover', 'arc_trooper', 'stormcrow']) expect(between(W, [def, W, Y]), def).toBeGreaterThan(5);
    // Nobody else does: no gun, its own kind, too far away, aboard something, knocked out, empty, somebody else's.
    const others: [string, Spec][] = [
      ['a Linesman', ['linesman', W, Y]],
      ['another Arclight', ['arclight', W, Y]],
      ['too far', ['coil_rover', X - 50, Y]],
      ['inside', ['arc_trooper', W, Y, { inside: 5 }]],
      ['EMP', ['coil_rover', W, Y, { status: bit('emp') }]],
      ['empty', ['coil_rover', W, Y, { status: bit('drained') }]],
      ["an enemy's", ['coil_rover', W, Y, { owner: 1, flags: UF.HOSTILE }]],
    ];
    for (const [who, u] of others) expect(between(W, u), who).toBe(0);
    // Whoever hovers right above it isn't the one that is fed.
    const p = play(lib, shot('arc_lamp', X + 100, Y), stand(['stormcrow', X, Y], lamp, target, ['coil_rover', W, Y])).at(0);
    expect(p.within(X - 26, Y - 12, X - 14, Y + 6, LIGHT)).toBeGreaterThan(5);
  });

  it('the arcs go from where they are, in the air or on the ground, up to the glass', () => {
    const z = lib.sheet('u/arclight#turret')!.meta!.muzzleZ as number;
    for (const [def, from] of [['coil_rover', 3], ['stormcrow', alt('stormcrow')]] as const) {
      const ends: number[][] = [];
      for (const W of [X - 36, X - 38, X - 40, X - 42]) {
        const p = play(lib, shot('arc_lamp', X + 100, Y), stand(lamp, target, [def, W, Y])).at(0);
        ends.push([height(p, W, W + 3, LIGHT), height(p, X - 12, X - 7, LIGHT)]);
      }
      const [start, end] = [0, 1].map((i) => ends.reduce((s, e) => s + e[i], 0) / ends.length);
      expect(Math.abs(start - from), `${def} from ${start}`).toBeLessThanOrEqual(1);
      expect(Math.abs(end - z), `${def} to ${end}`).toBeLessThanOrEqual(1.5);
    }
  });

  it('five at most, the nearest: more don\'t help either', () => {
    const ring = [...Array(8).keys()].map((i): Spec => ['coil_rover', X - 24 - 2 * i, Y - 40 + 11 * i]);
    const p = play(lib, shot('arc_lamp', X + 100, Y), stand(lamp, target, ...ring)).at(0);
    const lit = ring.map(([, x, y]) => p.within(x - 4, y - 7, x + 3, y + 1, LIGHT) > 0);
    expect(lit).toEqual([false, true, true, true, true, true, false, false]);
  });
});
