// Enemy aircraft (D-AI-35): a bot whose faction has a unit that hits nothing but aircraft builds it against those it has seen, and
// takes it along. And no army counts for anything in a fight against something it can't shoot at.
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS } from '../../data/ai';
import { registerFaction, unitDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { placeBuilt } from '../../sim/systems/construction';
import type { Unit } from '../../sim/types';
import { madeUp, placeUnit, PLAIN, rich, run, see, wire } from '../../sim/__tests__/helpers';
import { costOf, strength, strengthOn } from '../army';
import { army, peek, send, war } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;
const THINK = BOT_LEVELS.normal.thinkTicks;

/** A bot with a base (`lab`: with everything for tier 2), and two enemies far away. */
const setup = (faction: FactionId, lab = true) => {
  const b = war('normal', [faction, PLAIN, PLAIN]);
  const { sim, w, hx, hy } = b;
  rich(w, 0);
  const p = w.players[0];
  for (const [i, id] of ['barracks', 'war_factory', ...(lab ? ['comms_array', 'tech_lab'] : [])].entries()) wire(w, placeBuilt(w, id, 0, hx - 12 + i * 6, hy + 8));
  run(sim, 1);
  p.supplyCap = 120;
  p.supplyUsed = 20;
  return { ...b, bot: peek(b.bot), p };
};
type Setup = ReturnType<typeof setup>;
/** What a unit would cost the bot ($): Bulwark pays 10% more for everything. */
const price = ({ w, p }: Setup, def: string): number => costOf(w, p, def) / 1000;

/** It has a look. */
const look = ({ w, bot, p }: Setup): void => {
  see(w);
  bot.perceive(w, p);
};

/** `n` units of an enemy that it sees, out in the open. */
const spot = (s: Setup, def: string, n: number, pid = 1): Unit[] => {
  const foes = army(s.sim, pid, def, n, 120, 50 + 15 * pid);
  army(s.sim, 0, 'engineer', 1, 118, 50 + 15 * pid);
  look(s);
  return foes;
};

/** The next `n` units it would build in a category, each of them standing in the army when it picks the next one. */
const picks = ({ sim, w, p, bot, hx, hy }: Setup, cat: string, n: number): string[] => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = bot.pickUnit(w, p, cat) as string | null;
    if (!id) break;
    out.push(id);
    army(sim, 0, id, 1, hx - 34 + (i % 12), hy - 34 + Math.floor(i / 12));
  }
  return out;
};
const count = (ids: string[], id: string): number => ids.filter((x) => x === id).length;

describe('the enemy aircraft it knows of', () => {
  it('are those it has seen, each once, until it sees them fall', () => {
    const s = setup('bulwark');
    const { w, bot } = s;
    const GUNSHIP = price(s, 'gunship');
    expect(bot.airForce(w)).toBe(0);
    const foes = spot(s, 'gunship', 3);
    expect(bot.airForce(w)).toBe(3 * GUNSHIP);
    look(s);
    expect(bot.airForce(w)).toBe(3 * GUNSHIP);
    // They fly away: out of sight, but not gone.
    for (const u of foes) placeUnit(u, 230, 20);
    w.tick += 60 * T;
    look(s);
    expect(bot.fightersAt({ x: foes[0].x, y: foes[0].y }, 20)).toHaveLength(0);
    expect(bot.airForce(w)).toBe(3 * GUNSHIP);
    // One is back, and shot down before its eyes.
    placeUnit(foes[0], 120, 65);
    look(s);
    w.units.delete(foes[0].id);
    look(s);
    expect(bot.airForce(w)).toBe(2 * GUNSHIP);
    // What hasn't shown up for minutes is nothing to go by any more.
    w.tick += (AI.antiAir.memorySec - 60) * T;
    look(s);
    expect(bot.airForce(w)).toBe(2 * GUNSHIP);
    w.tick += 61 * T;
    look(s);
    expect(bot.airForce(w)).toBe(0);
  });

  it('are remembered from the last time it saw them, not from the first', () => {
    const s = setup('bulwark');
    spot(s, 'gunship', 1);
    for (let i = 0; i < 2; i++) {
      s.w.tick += (AI.antiAir.memorySec - 10) * T;
      if (!i) look(s);
      expect(s.bot.airForce(s.w)).toBe(price(s, 'gunship'));
    }
  });

  it('are armed: no transports, no observers, no commander', () => {
    const s = setup('bulwark');
    spot(s, 'skylifter', 3);
    spot(s, 'gyro_observer', 3);
    const [ship] = spot(s, 'commander_t1', 1);
    expect(ship.isCommander).toBe(true);
    expect(s.bot.airForce(s.w)).toBe(0);
  });

  it('count for the strongest enemy only, as long as that one is in the match', () => {
    const s = setup('bulwark');
    spot(s, 'gunship', 2, 1);
    spot(s, 'gunship', 4, 2);
    expect(s.bot.airForce(s.w)).toBe(4 * price(s, 'gunship'));
    s.w.players[2].alive = false;
    expect(s.bot.airForce(s.w)).toBe(2 * price(s, 'gunship'));
  });
});

describe('what it builds against them', () => {
  const OWN: [FactionId, string][] = [
    ['bulwark', 'rook'],
    ['voltwrights', 'arclight'],
  ];

  it.each(OWN)('%s: no %s before it has seen any', (faction, aa) => {
    const s = setup(faction);
    spot(s, 'battle_tank', 4);
    expect(count(picks(s, 'vehicles', 8), aa)).toBe(0);
  });

  it.each(OWN)('%s: then %s first of all, worth a part of what it has seen', (faction, aa) => {
    const s = setup(faction);
    army(s.sim, 0, 'battle_tank', 12, 20, 20); // an army to go with them
    spot(s, 'gunship', 6);
    const want = Math.ceil((6 * price(s, 'gunship') * AI.antiAir.pct) / 100 / price(s, aa));
    expect(want).toBeGreaterThan(3);
    const got = picks(s, 'vehicles', want + 6);
    expect(got.slice(0, want)).toEqual(Array(want).fill(aa));
    expect(count(got, aa)).toBe(want);
    expect(got).toHaveLength(want + 6);
    // More of them: some more.
    spot(s, 'gunship', 3, 2);
    expect(s.bot.pickUnit(s.w, s.p, 'vehicles')).not.toBe(aa);
    spot(s, 'gunship', 8, 1);
    expect(s.bot.pickUnit(s.w, s.p, 'vehicles')).toBe(aa);
  });

  it('a pair at once, and after that no more than the rest of its army is worth', () => {
    const s = setup('bulwark');
    spot(s, 'gunship', 20);
    const got = picks(s, 'vehicles', 9);
    expect(got.slice(0, 3)).toEqual(['rook', 'rook', 'rampart_walker']);
    const worth = (id: string) => count(got, id) * price(s, id);
    expect(worth('rook')).toBeLessThanOrEqual(worth('rampart_walker') + worth('siege_crawler') + worth('bastion_colossus') + price(s, 'rook'));
    expect(count(got, 'rook')).toBeGreaterThan(3);
  });

  it('counts those that are on their way out of the factory', () => {
    const s = setup('bulwark');
    spot(s, 'gunship', 2); // worth two Rooks
    s.sim.command(0, { t: 'produce', def: 'rook', count: 2 });
    run(s.sim, 1);
    expect(s.p.queues.vehicles.items.length).toBe(2);
    expect(s.bot.pickUnit(s.w, s.p, 'vehicles')).not.toBe('rook');
  });

  it('needs no lab for it: a War Factory that has nothing else to build yet does', () => {
    const s = setup('bulwark', false);
    expect(s.bot.pickUnit(s.w, s.p, 'vehicles')).toBeNull();
    spot(s, 'gunship', 2);
    expect(picks(s, 'vehicles', 5)).toEqual(['rook', 'rook']);
  });

  it('only where it is made, and only factions that have something like it', () => {
    const s = setup('bulwark');
    spot(s, 'gunship', 6);
    expect(picks(s, 'infantry', 6)).not.toContain('rook');
    for (const f of [PLAIN, 'plunder'] as FactionId[]) {
      const calm = setup(f);
      const air = setup(f);
      spot(air, 'gunship', 6);
      expect(picks(air, 'vehicles', 8), f).toEqual(picks(calm, 'vehicles', 8));
    }
  });

  it('a Rocket Trooper is no anti-air vehicle: what hits both stays a part of the mix', () => {
    const s = setup(PLAIN);
    spot(s, 'gunship', 6);
    // Whoever only knows that there are aircraft builds the same.
    const other = setup(PLAIN);
    other.bot.seen.air = true;
    const got = picks(s, 'infantry', 12);
    expect(got).toEqual(picks(other, 'infantry', 12));
    expect(got).toContain('rifleman');
  });

  it('not before it can: one that needs a lab waits for it, and the factory goes on with the rest', () => {
    const late = madeUp('late', { roster: ['battle_tank', 'late_flak'] });
    registerFaction({ faction: late, units: [{ ...unitDef('rook'), id: 'late_flak', faction: late, tier: 2 }] });
    for (const [lab, first] of [[false, 'battle_tank'], [true, 'late_flak']] as const) {
      const s = setup(late, lab);
      spot(s, 'gunship', 6);
      expect(s.bot.pickUnit(s.w, s.p, 'vehicles')).toBe(first);
    }
  });
});

describe('a group against those it can hit, and those it cannot', () => {
  /** Units of one player that only stand for something. */
  const group = (...defs: [string, number][]) => {
    const { sim, w } = setup(PLAIN);
    return { w, p: w.players[0], units: defs.flatMap(([d, n], i) => army(sim, 0, d, n, 30, 30 + 3 * i)) };
  };
  const on = (us: [string, number][], them: [string, number][], guns = 0): number => {
    const { w, p, units } = group(...us, ...them);
    const n = us.reduce((v, [, k]) => v + k, 0);
    return strengthOn(w, p, units.slice(0, n), units.slice(n), guns);
  };
  const whole = (us: [string, number][]): number => {
    const { w, p, units } = group(...us);
    return strength(w, p, units);
  };

  it('is worth its price where everybody can shoot at everybody', () => {
    expect(on([['battle_tank', 4]], [['rifleman', 9]])).toBe(whole([['battle_tank', 4]]));
    expect(on([['rocket_trooper', 8]], [['gunship', 2], ['battle_tank', 3]])).toBe(whole([['rocket_trooper', 8]]));
    expect(on([['rook', 4]], [['gunship', 4]])).toBe(whole([['rook', 4]]));
  });

  it('is worth nothing where nobody can', () => {
    expect(on([['battle_tank', 10]], [['gunship', 2]])).toBe(0);
    expect(on([['rook', 10]], [['rifleman', 2]])).toBe(0);
    expect(on([['rook', 10]], [], 2000)).toBe(0); // turrets stand on the ground
  });

  it('is worth half where a quarter of its guns can: the others still take their share of the fire', () => {
    const tanks = on([['battle_tank', 2], ['rook', 1]], [['gunship', 3]]); // $600 of $2,400
    expect(tanks).toBeCloseTo(1200, -1);
    // A quarter of the foes up in the air, the rest on the ground.
    expect(on([['rook', 4]], [['gunship', 1]], 4800)).toBeCloseTo(1200, -1);
  });

  it('counts what comes out when a Bastion Colossus sets itself up', () => {
    expect(on([['bastion_colossus', 2]], [['gunship', 4]])).toBe(whole([['bastion_colossus', 2]]));
  });

  it('is worth what it is without any foes', () => {
    expect(on([['battle_tank', 3]], [])).toBe(whole([['battle_tank', 3]]));
  });
});

describe('odds that count who can hit whom', () => {
  /** What a wave in the open does about these. */
  const meet = (us: [string, number], them: [string, number]) => {
    const s = war();
    send(s, army(s.sim, 0, ...us, 118, 60));
    army(s.sim, 1, ...them, 124, 62);
    run(s.sim, THINK);
    return peek(s.bot).mode as string;
  };
  /** The bot with these at home, and these after its Core. */
  const raid = (us: [string, number], them: [string, number], dist = 12) => {
    const s = war();
    const units = army(s.sim, 0, ...us, s.hx - 3, s.hy + 6);
    const foes = army(s.sim, 1, ...them, s.hx - 3, s.hy - dist);
    for (const u of foes) u.stance = 'hold_fire';
    see(s.w);
    const b = peek(s.bot);
    b.perceive(s.w, s.w.players[0]);
    b.threat = { x: foes[0].x, y: foes[0].y };
    b.threatSince = s.w.tick;
    s.w.tick += 10 * T;
    return { ...s, b, units, foes, p: s.w.players[0] };
  };

  it('a wave turns away from aircraft that nobody in it can hit, however big it is', () => {
    expect(meet(['battle_tank', 16], ['gunship', 5])).toBe('muster');
    expect(meet(['rocket_trooper', 32], ['gunship', 5])).toBe('attack');
    expect(meet(['battle_tank', 16], ['rifleman', 50])).toBe('attack');
  });

  it('but not from a lone one: that does little harm in the time a wave needs', () => {
    expect(meet(['battle_tank', 16], ['gunship', 1])).toBe('attack');
    expect(meet(['battle_tank', 4], ['gunship', 1])).toBe('muster'); // to a few tanks it does
  });

  it('turrets count in them, and whoever hits the ground can hit those', () => {
    const s = war();
    const b = peek(s.bot);
    const p = s.w.players[0];
    const tanks = army(s.sim, 0, 'battle_tank', 10, 118, 60); // $9,000
    const ships = army(s.sim, 1, 'gunship', 2, 150, 60); // $3,200
    expect(b.matches(s.w, p, tanks, { foes: [], turrets: 8000 }, 100)).toBe(true);
    expect(b.matches(s.w, p, tanks, { foes: [], turrets: 10_000 }, 100)).toBe(false);
    expect(b.matches(s.w, p, tanks, { foes: ships, turrets: 0 }, 50)).toBe(false);
    expect(b.matches(s.w, p, tanks, { foes: ships, turrets: 4000 }, 50)).toBe(true); // something to shoot at, at least
  });

  it('a wave comes home from raiders that the guard cannot hit, if it can', () => {
    const call = (wave: [string, number], guard: [string, number]) => {
      const s = war();
      peek(s.bot).launch(s.w, s.w.players[0], army(s.sim, 0, ...wave, 95, 95));
      army(s.sim, 0, ...guard, s.hx - 18, s.hy - 8); // not where the next wave gathers, or they would follow this one
      army(s.sim, 1, 'gunship', 6, s.hx + 9, s.hy + 6);
      see(s.w);
      run(s.sim, (BOT_LEVELS.normal.reactionSec + 2) * T);
      return peek(s.bot).mode as string;
    };
    expect(call(['rocket_trooper', 24], ['rocket_trooper', 50])).toBe('attack');
    expect(call(['rocket_trooper', 24], ['battle_tank', 14])).toBe('defend'); // (worth more than 50 Rocket Troopers)
    expect(call(['battle_tank', 8], ['battle_tank', 14])).toBe('attack'); // it could only watch
  });

  it('an army at home goes on with its plans because of a lone aircraft, even if it cannot hit it', () => {
    const at = (us: [string, number], ships: number) => {
      const s = war();
      peek(s.bot).wave = AI.maxWaves; // not enough for the next wave
      army(s.sim, 0, ...us, s.hx - 18, s.hy - 8);
      army(s.sim, 1, 'gunship', ships, s.hx + 9, s.hy + 6);
      see(s.w);
      run(s.sim, (BOT_LEVELS.normal.reactionSec + 2) * T);
      return peek(s.bot).mode as string;
    };
    expect(at(['battle_tank', 14], 1)).toBe('muster');
    expect(at(['battle_tank', 14], 4)).toBe('defend');
    expect(at(['rocket_trooper', 30], 4)).toBe('defend');
  });

  it('a few aircraft are met by those who can hit them, not by those nearest to them', () => {
    const s = war();
    peek(s.bot).wave = AI.maxWaves; // not enough for the next wave
    const m = peek(s.bot).muster(s.w) as { x: number; y: number };
    const [mx, my] = [Math.floor(m.x / S), Math.floor(m.y / S)];
    const [ship] = army(s.sim, 1, 'gunship', 1, s.hx - 12, s.hy);
    ship.stance = 'hold_fire';
    const tanks = army(s.sim, 0, 'battle_tank', 4, mx - 2, my - 1);
    const rockets = army(s.sim, 0, 'rocket_trooper', 40, mx - 2, my + 1);
    see(s.w);
    run(s.sim, (BOT_LEVELS.normal.reactionSec + 2) * T);
    const off = (u: Unit) => u.order?.k === 'move' && Math.hypot(u.order.x - ship.x, u.order.y - ship.y) < 4 * S;
    expect(peek(s.bot).mode).toBe('muster');
    expect(tanks.filter(off)).toHaveLength(0);
    expect(rockets.filter(off).length).toBeGreaterThan(8);
    expect(rockets.filter(off).length).toBeLessThan(20);
  });

  it('defenders who cannot hit them stay close to the Core', () => {
    const away = (us: [string, number]) => {
      const { b, w, p, units, home } = raid(us, ['gunship', 3]);
      const at = b.standAt(w, p, units) as { x: number; y: number };
      return Math.hypot(at.x - home.x, at.y - home.y) / S;
    };
    expect(away(['rocket_trooper', 20])).toBeGreaterThan(9);
    expect(away(['battle_tank', 10])).toBeLessThanOrEqual(AI.standTiles);
  });

  it('a base is lost to aircraft that nobody there can hit', () => {
    const lost = (us: [string, number], ships: number) => {
      const { b, w, p } = raid(us, ['gunship', ships]);
      return b.baseLost(w, p) as boolean;
    };
    expect(lost(['rocket_trooper', 40], 3)).toBe(false);
    expect(lost(['battle_tank', 12], 3)).toBe(true);
    expect(lost(['battle_tank', 12], 1)).toBe(false); // a lone one doesn't bring a Core down in a hurry
    expect(lost(['battle_tank', 1], 1)).toBe(true);
  });

  it('a wave stays at a Core that falls before aircraft it cannot hit have shot it down', () => {
    const s = war();
    const tanks = army(s.sim, 0, 'battle_tank', 14, s.fx - 12, s.fy - 1);
    army(s.sim, 1, 'gunship', 4, s.fx + 4, s.fy);
    send(s, tanks);
    for (let i = 0; i < 60 && s.w.structures.has(s.far.id); i++) {
      run(s.sim, T);
      if (s.w.structures.has(s.far.id)) expect(peek(s.bot).mode, `after ${i} s`).toBe('attack');
    }
    expect(s.w.structures.has(s.far.id)).toBe(false);
  });
});

describe('waves with anti-air', () => {
  /** A wave at work on an enemy Core that doesn't fall. */
  const siege = (...defs: [string, number][]) => {
    const b = war('normal', [PLAIN, 'starfall']);
    b.far.hp = b.far.maxHp = 90_000;
    const units = defs.map(([d, n], i) => army(b.sim, 0, d, n, b.fx - 12, b.fy - 4 + 3 * i));
    send(b, units.flat());
    return { ...b, bot: peek(b.bot), units };
  };
  const apart = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y) / S;

  it('does not leave for a base with nothing but anti-air', () => {
    const ready = (...defs: [string, number][]) => {
      const { sim, bot, w } = war();
      const b = peek(bot);
      const m = b.muster(w) as { x: number; y: number };
      for (const [i, [d, n]] of defs.entries()) army(sim, 0, d, n, Math.floor(m.x / S) - 2, Math.floor(m.y / S) - 2 + 3 * i);
      run(sim, 3 * THINK);
      return b.wave ? 'failed' : (b.mode as string);
    };
    const { firstWave } = BOT_LEVELS.normal;
    const tanks = Math.ceil(firstWave / 900);
    expect(ready(['rook', 9])).toBe('muster');
    expect(ready(['battle_tank', tanks - 1], ['rook', 4])).toBe('muster');
    expect(ready(['battle_tank', tanks], ['rook', 4])).toBe('attack');
    // Not even when it has room for no more: that would be over at once, and count as one that failed.
    expect(ready(['rook', 32])).toBe('muster');
  });

  it('goes home once nothing else is left of it', () => {
    const s = siege(['battle_tank', 6], ['rook', 4]);
    run(s.sim, 2 * THINK);
    expect(s.bot.mode).toBe('attack');
    for (const u of s.units[0]) u.hp = 0;
    run(s.sim, 2 * THINK);
    expect(s.bot.mode).toBe('muster');
  });

  it('is measured by those who take the base, at the start and whoever joins or leaves it', () => {
    const b = war('hard');
    const s = { ...b, bot: peek(b.bot) };
    const p = s.w.players[0];
    const tanks = army(s.sim, 0, 'battle_tank', 6, 118, 60);
    const rooks = army(s.sim, 0, 'rook', 14, 118, 62);
    send(s, [...tanks, ...rooks]);
    expect(s.bot.launchValue).toBe(6 * 900);
    // Most of its anti-air is lost: that is no reason to go home.
    for (const u of rooks.slice(0, 10)) s.w.units.delete(u.id);
    run(s.sim, THINK);
    expect(s.bot.mode).toBe('attack');
    // Two that are badly hurt go back, two fresh ones have caught up.
    for (const u of [tanks[0], rooks[10]]) u.hp = Math.floor(u.maxHp / 10);
    run(s.sim, THINK);
    expect(s.bot.waveIds.size).toBe(8);
    expect(s.bot.launchValue).toBe(5 * 900);
    const at = { tx: Math.floor(tanks[1].x / S), ty: Math.floor(tanks[1].y / S) };
    for (const u of [...army(s.sim, 0, 'battle_tank', 1, at.tx, at.ty + 2), ...army(s.sim, 0, 'rook', 1, at.tx + 2, at.ty + 2)]) s.bot.reserves.add(u.id);
    run(s.sim, THINK);
    expect(s.bot.waveIds.size).toBe(10);
    expect(s.bot.launchValue).toBe(6 * 900);
    expect(p.alive).toBe(true);
  });

  it('goes home when little else is left of it, or on its way to it', () => {
    const mode = (left: number, ...coming: [string, number][]) => {
      const s = war();
      const b = peek(s.bot);
      const tanks = army(s.sim, 0, 'battle_tank', 6, 118, 60);
      send(s, [...tanks, ...army(s.sim, 0, 'rook', 8, 118, 62)]);
      for (const u of tanks.slice(left)) s.w.units.delete(u.id);
      for (const u of coming.flatMap(([d, n], i) => army(s.sim, 0, d, n, 90, 60 + 2 * i))) b.reserves.add(u.id);
      run(s.sim, THINK);
      return b.mode as string;
    };
    expect(mode(3)).toBe('attack');
    expect(mode(1)).toBe('muster');
    expect(mode(1, ['battle_tank', 3])).toBe('attack');
    expect(mode(1, ['rook', 8])).toBe('muster');
  });

  it('is measured the same way when a base has fallen and it goes on to the next one', () => {
    const s = war('normal', [PLAIN, PLAIN, PLAIN]);
    const b = peek(s.bot);
    const tanks = army(s.sim, 0, 'battle_tank', 7, 118, 60);
    send(s, [...tanks, ...army(s.sim, 0, 'rook', 6, 118, 62)]);
    s.w.units.delete(tanks[0].id);
    s.w.players[1].alive = false;
    b.attack(s.w, s.w.players[0], b.armyUnits(s.w), b.muster(s.w), false);
    expect(b.launchValue).toBe(6 * 900);
  });

  it('is not joined by a camp of nothing but anti-air', () => {
    const joined = (...camp: [string, number][]) => {
      const s = war();
      const b = peek(s.bot);
      send(s, army(s.sim, 0, 'battle_tank', 6, 118, 60));
      const at = { x: 90 * S, y: 60 * S };
      b.stage = { ...at, foe: 1, over: true };
      const units = camp.flatMap(([d, n], i) => army(s.sim, 0, d, n, 88, 58 + 2 * i));
      for (const u of units) b.reserves.add(u.id);
      b.attack(s.w, s.w.players[0], b.armyUnits(s.w), b.muster(s.w), false);
      return units.filter((u) => b.waveIds.has(u.id)).length;
    };
    expect(joined(['rook', 4])).toBe(0);
    expect(joined(['battle_tank', 2], ['rook', 4])).toBe(6);
  });

  it('is not followed by nothing but anti-air', () => {
    const follow = (...defs: [string, number][]) => {
      const { sim, bot, w } = war();
      const b = peek(bot);
      const m = b.muster(w) as { x: number; y: number };
      const [mx, my] = [Math.floor(m.x / S), Math.floor(m.y / S)];
      b.launch(w, w.players[0], army(sim, 0, 'battle_tank', 6, mx + 24, my + 20));
      b.target = { x: 180 * S, y: 180 * S, id: 0 };
      const fresh = defs.flatMap(([d, n], i) => army(sim, 0, d, n, mx, my + i));
      run(sim, THINK);
      return fresh.filter((u) => b.reserves.has(u.id)).map((u) => u.def);
    };
    expect(follow(['rook', 4])).toEqual([]);
    expect(follow(['battle_tank', 3], ['rook', 2])).toEqual(['battle_tank', 'battle_tank', 'battle_tank', 'rook', 'rook']);
  });

  it('keeps it beside those who shoot at a Core, not in front of them', () => {
    const s = siege(['battle_tank', 6], ['rook', 3]);
    for (let i = 0; i < 12; i++) {
      run(s.sim, THINK);
      if (i < 3) continue;
      const front = Math.min(...s.units[0].map((u) => apart(u, s.far)));
      for (const u of s.units[1]) {
        expect(apart(u, s.far), `after ${i} s`).toBeGreaterThan(front - 1);
        expect(Math.min(...s.units[0].map((v) => apart(u, v))), `after ${i} s`).toBeLessThan(5);
      }
    }
  });

  it('sends none of it out to scout, however fast it is', () => {
    const { sim, bot } = war('normal', ['bulwark', PLAIN]);
    army(sim, 0, 'rook', 2, 62, 70);
    const [trooper] = army(sim, 0, 'shieldwall', 1, 62, 72);
    run(sim, 4 * THINK);
    expect(peek(bot).scoutId).toBe(trooper.id);
  });

  it('sends none of it on errands', () => {
    const s = setup('bulwark');
    army(s.sim, 0, 'rook', 4, s.hx + 6, s.hy);
    const [walker] = army(s.sim, 0, 'rampart_walker', 1, s.hx + 6, s.hy + 3);
    expect(s.bot.crew(s.w, s.p).home).toEqual([walker]);
  });
});
