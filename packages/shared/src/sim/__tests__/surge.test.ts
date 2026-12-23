// Overcharge Surges (docs/IDEAS.md #1, D-BR-32) and the map's sites: Derricks that are shot down go back to nobody.
import { describe, expect, it } from 'vitest';
import { ECON, SURGE } from '../../data/constants';
import { structureRole } from '../../data/registry';
import { MILLI, SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { buildView } from '../../net/view';
import { damageEntity } from '../damage';
import { surgesOn } from '../royale/surge';
import { defaultSettings } from '../settings';
import type { Sim } from '../sim';
import { canCaptureStructure } from '../systems/behavior';
import type { SimEvent, Structure, World } from '../types';
import { removeStructure, spawnUnit } from '../world';
import { core, placeUnit, run, testSim, weaponsFree, type TestSimOptions } from './helpers';

const T = TICK_RATE;
const derricks = (w: World): Structure[] => [...w.structures.values()].filter((s) => structureRole(s.def) === 'derrick');
const GONE = 999_999;
const hit = (w: World, s: Structure, dmg: number, by: number) => damageEntity(w, s, dmg, { type: 'explosive', trueDamage: true, attackerId: GONE, attackerOwner: by });

/** Three players and the map's four Derricks, 10 s of grace. */
function setup(opts: TestSimOptions = {}) {
  const sim = testSim({ factions: ['bulwark', 'voltwrights', 'cipher'], keepNeutrals: true, ...opts, settings: { graceSec: 10, ...opts.settings } });
  return { sim, w: sim.world, wells: derricks(sim.world) };
}

/** Step through the tick of a second after touchdown (`before`: up to it), with everything that happened on the way. */
function until(sim: Sim, sec: number, before = false): SimEvent[] {
  const out: SimEvent[] = [];
  const w = sim.world;
  while (w.tick < w.touchdownTick + sec * T - (before ? 1 : 0)) out.push(...sim.step());
  return out;
}

const FREE = 10; // Weapons Free, in match seconds
const CALL = FREE + SURGE.firstSec;
const START = CALL + SURGE.warnSec;
const END = START + SURGE.lastSec;

describe('the map\'s sites', () => {
  function held(by = 1) {
    const s = setup();
    weaponsFree(s.w);
    const well = s.wells[0];
    well.owner = by;
    return { ...s, well };
  }

  it('a Derrick that is shot down goes back to nobody: it stands, half intact, and the next Engineer can have it', () => {
    const { sim, w, well } = held();
    const lost = w.players[1].stats.structuresLost;
    const razed = w.players[0].stats.structuresKilled;
    hit(w, well, well.maxHp, 0);
    const events = sim.step();
    expect(w.structures.get(well.id)).toBe(well);
    expect(well).toMatchObject({ owner: -1, derelict: false, state: 'active', hp: well.maxHp / 2, capture: null });
    expect([w.players[1].stats.structuresLost - lost, w.players[0].stats.structuresKilled - razed]).toEqual([1, 1]);
    expect(events).toContainEqual(expect.objectContaining({ t: 'vox', to: 1, line: 'Structure lost.' }));
    expect(events).toContainEqual(expect.objectContaining({ t: 'kill', killer: 0, victim: 1, what: 'derrick' }));
    expect([...w.pickups.values()]).toEqual([]);
    expect(canCaptureStructure(w, 2, well)).toBe(true);
    const cash = w.players[1].stats.cashEarned;
    const other = w.players[2].stats.cashEarned;
    run(sim, T);
    expect(w.players[1].stats.cashEarned - cash).toBe(w.players[2].stats.cashEarned - other); // it pays nobody
    const eng = spawnUnit(w, 'engineer', 2, 0, 0);
    placeUnit(eng, well.tx - 1, well.ty);
    sim.command(2, { t: 'capture', units: [eng.id], target: well.id });
    run(sim, T);
    expect(well.owner).toBe(2);
    expect(canCaptureStructure(w, 0, well)).toBe(false); // half intact: it takes some shooting first
  });

  it('nobody\'s Derrick can\'t be shot away either', () => {
    const { sim, w, well } = held(-1);
    hit(w, well, well.maxHp, 0);
    sim.step();
    expect(w.structures.get(well.id)).toMatchObject({ owner: -1, hp: 1 });
  });

  it('a fallen player\'s Derrick goes back to the map, too', () => {
    const { sim, w, well } = held();
    w.players[1].exileUsed = true;
    hit(w, core(sim, 1), 99_999, 0);
    sim.step();
    expect(w.players[1].alive).toBe(false);
    expect(well).toMatchObject({ owner: -1, derelict: false, hp: well.maxHp });
  });
});

describe('Overcharge Surges', () => {
  it('everybody hears of one 30 s ahead, 3:00 after Weapons Free and every 4:00 from then on', () => {
    const { sim, w, wells } = setup();
    expect(until(sim, CALL - 1).filter((e) => e.t === 'vox' && e.line === 'Power surge detected.')).toEqual([]);
    expect(w.surge).toBeNull();
    const events = until(sim, CALL);
    const g = w.surge!;
    expect(wells.map((s) => s.id)).toContain(g.site);
    const at = w.structures.get(g.site)!;
    expect([g.from - w.touchdownTick, g.until - w.touchdownTick]).toEqual([START * T, END * T]);
    expect(events.filter((e) => e.t === 'vox' && e.line === 'Power surge detected.').map((e) => (e as { to: number }).to)).toEqual([-1]);
    for (const p of w.players) expect(events).toContainEqual({ t: 'alert', to: p.id, kind: 'surge', x: at.x, y: at.y });
    until(sim, END - 1);
    expect(w.surge).toBe(g);
    until(sim, END + 1);
    expect(w.surge).toBeNull();
    until(sim, CALL + SURGE.everySec);
    expect(w.surge?.from).toBe(w.tick + SURGE.warnSec * T);
  });

  it('any of the Derricks can be next, except the last one', () => {
    const { sim, w, wells } = setup();
    until(sim, CALL);
    const seen = [w.surge!.site];
    for (let i = 0; i < 40; i++) {
      w.timers.surgeNext = w.tick + 1;
      sim.step();
      seen.push(w.surge!.site);
    }
    expect(seen.filter((id, i) => id === seen[i - 1])).toEqual([]);
    expect([...new Set(seen)].sort()).toEqual(wells.map((s) => s.id).sort());
  });

  it('pays its owner five times as much for 90 s, and the others the usual', () => {
    const { sim, w, wells } = setup();
    until(sim, CALL);
    const hot = w.structures.get(w.surge!.site)!;
    const cold = wells.find((s) => s !== hot)!;
    until(sim, CALL + 1, true);
    hot.owner = 1;
    cold.owner = 2;
    // Compared with P0, who has no Derrick.
    const more = (pid: number): number => (w.players[pid].stats.cashEarned - w.players[0].stats.cashEarned) / MILLI;
    const zero = [more(1), more(2)];
    const got = () => [more(1) - zero[0], more(2) - zero[1]].map((v) => v / ECON.derrickPerSec); // in seconds of the usual pay
    const warned = SURGE.warnSec - 1;
    until(sim, START, true);
    expect(got()).toEqual([warned, warned]);
    until(sim, END, true);
    expect(got()).toEqual([warned + SURGE.lastSec * SURGE.payMult, warned + SURGE.lastSec]);
    until(sim, END + 10, true);
    expect(got()).toEqual([warned + SURGE.lastSec * SURGE.payMult + 10, warned + SURGE.lastSec + 10]);
  });

  it('whoever takes the Derrick during the surge gets the rest of it', () => {
    const { sim, w } = setup();
    until(sim, START + 30, true);
    const hot = w.structures.get(w.surge!.site)!;
    const zero = w.players[2].stats.cashEarned - w.players[0].stats.cashEarned;
    hot.owner = 2;
    until(sim, END, true);
    expect((w.players[2].stats.cashEarned - w.players[0].stats.cashEarned - zero) / MILLI).toBe((SURGE.lastSec - 30) * SURGE.payMult * ECON.derrickPerSec);
  });

  it('comes to the only Derrick there is time after time, and to none without one', () => {
    const { sim, w, wells } = setup();
    for (const s of wells.slice(1)) removeStructure(w, s);
    until(sim, CALL);
    expect(w.surge?.site).toBe(wells[0].id);
    until(sim, CALL + SURGE.everySec);
    expect(w.surge?.site).toBe(wells[0].id);
    const none = testSim({ settings: { graceSec: 10 } });
    expect(until(none, CALL + 1).some((e) => e.t === 'alert' && e.kind === 'surge')).toBe(false);
    expect(none.world.surge).toBeNull();
  });

  it('can be switched off in the lobby, and belongs to the modes with the battle-royale extras', () => {
    const on = (o: Parameters<typeof defaultSettings>[0]) => surgesOn(defaultSettings(o));
    expect([on({}), on({ mode: 'squads' }), on({ surges: false }), on({ mode: 'classic' }), on({ mode: 'duel' })]).toEqual([true, true, false, false, false]);
    const { sim, w } = setup({ settings: { graceSec: 10, surges: false } });
    until(sim, CALL + 1);
    expect(w.surge).toBeNull();
  });

  it('is on everybody\'s map: where and when, but not whose the Derrick is', () => {
    const { sim, w } = setup();
    until(sim, CALL);
    const s = w.structures.get(w.surge!.site)!;
    s.owner = 1;
    for (const tv of w.vision) tv.explored.fill(0);
    sim.step();
    const view = buildView(w, 0);
    expect(view.you.surge).toEqual({ tx: s.tx, ty: s.ty, w: 2, h: 2, from: w.surge!.from, until: w.surge!.until });
    expect(view.structures.some((q) => q.id === s.id)).toBe(false);
    expect(s.x).toBe((s.tx + 1) * SUB_PER_TILE);
    until(sim, END + 1);
    expect(buildView(w, 0).you.surge).toBeNull();
  });
});
