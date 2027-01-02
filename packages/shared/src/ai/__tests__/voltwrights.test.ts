// How bots play the Voltwrights (§15.5, D-AI-36): tanks that ground out as soon as that puts somebody in their reach,
// Linesmen that come along and mend, Overcharge on whatever works hardest just now, and Stormcrows where nobody has
// troops to shoot them down. (How they get rich on the wind: growth.test.ts.)
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS } from '../../data/ai';
import { unitDef } from '../../data/registry';
import { Ore } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { MILLI, SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { deploy, isSetUp } from '../../sim/deploy';
import { placeBuilt } from '../../sim/systems/construction';
import { hasStatus } from '../../sim/status';
import type { Unit } from '../../sim/types';
import { commander, core, placeUnit, PLAIN, run, see, weaponsFree, wire } from '../../sim/__tests__/helpers';
import { antiAirOf, groundRange, inReach, type Sight, turretDpsOn } from '../army';
import { type Around, setUps } from '../setups';
import { army, based, botSim, orePatch, peek, picks, send, war } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;
const THINK = BOT_LEVELS.normal.thinkTicks;
const SIDES: FactionId[] = ['voltwrights', PLAIN];
const TANK = unitDef('tesla_tank');
/** How far a Tesla Tank reaches while it can drive, and once it is a coil. */
const NEAR = TANK.weapons[0].range;
const FAR = (NEAR * (100 + TANK.deploy!.rangePct!)) / 100;

describe('Ground Out', () => {
  /** One Tesla Tank in the open, asked again and again with whatever the bot knows of around it. */
  const post = () => {
    const { sim, w, detach } = war('normal', SIDES);
    detach();
    const [u] = army(sim, 0, 'tesla_tank', 1, 100, 100);
    const busy = new Map<number, number>();
    const foe = (gap: number): Sight => ({ id: 1, def: 'battle_tank', owner: 1, x: u.x + gap * S, y: u.y, hp: 750, maxHp: 750 });
    const ask = (around: Partial<Around> = {}): 'up' | 'down' | '' => {
      const { up, down } = setUps(w, w.players[0], [u], { fighters: [], structs: [], target: 0, ...around }, busy);
      return up.length ? 'up' : down.length ? 'down' : '';
    };
    return { sim, w, u, foe, ask };
  };

  it('for enemies it can shoot at from there, though it couldn\'t while it drives', () => {
    const { ask, foe } = post();
    expect(FAR).toBeGreaterThan(NEAR + 1);
    expect(ask({ fighters: [foe(FAR + 0.5)] })).toBe('');
    expect(ask({ fighters: [foe(FAR - 0.5)] })).toBe('up');
  });

  it('stays as long as it can shoot at somebody from there', () => {
    const { sim, w, u, foe, ask } = post();
    deploy(w, u, true);
    run(sim, 3 * T);
    expect(isSetUp(u)).toBe(true);
    expect(ask({ fighters: [foe(FAR - 0.5)] })).toBe('');
    w.tick += (AI.setUp.calmSec + 1) * T;
    expect(ask({ fighters: [foe(FAR - 0.5)] })).toBe('');
    w.tick += (AI.setUp.calmSec + 1) * T;
    expect(ask({ fighters: [foe(FAR + 0.5)] })).toBe('down');
  });

  it('a building counts from its edge', () => {
    const { w, u } = post();
    const core = (gap: number) => ({ def: 'core', x: u.x + (gap + 2) * S, y: u.y });
    expect(inReach(w, u, core(FAR - 0.2))).toBe(true);
    expect(inReach(w, u, core(FAR + 0.2))).toBe(false);
  });

  it('puts turrets out of their depth that would reach it where it drives', () => {
    const { u } = post();
    expect(groundRange(u)).toBe(FAR);
    expect(turretDpsOn('arc_coil', [u])).toBe(0);
    expect(turretDpsOn('pulse_laser', [u])).toBeGreaterThan(0);
  });

  it('in an enemy base they drive only so close that they reach the Core as coils', () => {
    const s = war('normal', SIDES);
    const { sim, w, far, fx, fy } = s;
    const tanks = army(sim, 0, 'tesla_tank', 6, fx - 2 - FAR - 6, fy - 1);
    send(s, tanks);
    see(w);
    for (let i = 0; i < 20 && !tanks.every(isSetUp); i++) run(sim, THINK);
    expect(tanks.every(isSetUp)).toBe(true);
    for (const u of tanks) expect(far.x - 2 * S - u.x).toBeGreaterThan(NEAR * S);
    const hp = far.hp;
    run(sim, 5 * T);
    expect(far.hp).toBeLessThan(hp);
    expect(peek(s.bot).mode).toBe('attack');
  });
});

describe('Linesmen', () => {
  const MANY = AI.mender.per;

  it('one for so many of its vehicles, as long as there are too few', () => {
    const { sim, w, p, bot, hx, hy } = based('voltwrights');
    const next = () => bot.pickUnit(w, p, 'infantry') as string;
    army(sim, 0, 'tesla_tank', MANY - 1, hx - 30, hy - 30);
    expect(next()).toBe('arc_trooper');
    army(sim, 0, 'arclight', 1, hx - 30, hy - 26); // whatever drives
    expect(next()).toBe('linesman');
    army(sim, 0, 'linesman', 1, hx - 30, hy - 24);
    expect(next()).toBe('arc_trooper');
    army(sim, 0, 'stormcrow', MANY, hx - 30, hy - 22); // nobody can mend those
    army(sim, 0, 'tesla_tank', MANY - 1, hx - 30, hy - 20);
    expect(next()).toBe('arc_trooper');
    army(sim, 0, 'tesla_tank', 1, hx - 30, hy - 18);
    expect(next()).toBe('linesman');
  });

  it('come along with a wave, which neither sets out nor goes on because of them', () => {
    const ready = (...defs: [string, number][]) => {
      const s = war('normal', SIDES);
      const b = peek(s.bot);
      const m = b.muster(s.w) as { x: number; y: number };
      const units = defs.map(([d, n], i) => army(s.sim, 0, d, n, Math.floor(m.x / S) - 2, Math.floor(m.y / S) - 2 + 3 * i));
      run(s.sim, THINK);
      return { ...s, b, units, on: (i: number) => units[i].every((u) => b.waveIds.has(u.id)) };
    };
    const tanks = Math.ceil(BOT_LEVELS.normal.firstWave / 1000);
    expect(ready(['tesla_tank', tanks - 1], ['linesman', 10]).b.mode).toBe('muster');
    const s = ready(['tesla_tank', tanks], ['linesman', 3]);
    expect([s.b.mode, s.b.launchValue]).toEqual(['attack', tanks * 1000]);
    expect(s.on(1)).toBe(true);
    for (const u of s.units[0]) u.hp = 0;
    run(s.sim, 2 * THINK);
    expect(s.b.mode).toBe('muster');
  });

  it('stay with the others in an enemy base, and mend them there', () => {
    const s = war('normal', SIDES);
    s.far.hp = s.far.maxHp = 90_000;
    const tanks = army(s.sim, 0, 'tesla_tank', 4, s.fx - 14, s.fy - 1);
    const men = army(s.sim, 0, 'linesman', 2, s.fx - 28, s.fy + 1); // well behind them
    for (const u of tanks) u.hp = 500;
    send(s, [...tanks, ...men]);
    s.sent.length = 0;
    run(s.sim, 25 * T);
    for (const c of s.sent) if (c.t === 'attack') expect(c.units.some((id) => men.some((u) => u.id === id))).toBe(false);
    for (const u of men) expect(Math.min(...tanks.map((t) => Math.hypot(t.x - u.x, t.y - u.y) / S))).toBeLessThan(5);
    expect(tanks.reduce((v, u) => v + u.hp, 0)).toBeGreaterThan(4 * 500 + 200);
  });

  it('neither scout nor run errands', () => {
    const s = war('normal', SIDES);
    const b = peek(s.bot);
    const m = b.muster(s.w) as { x: number; y: number };
    army(s.sim, 0, 'linesman', 6, Math.floor(m.x / S), Math.floor(m.y / S));
    run(s.sim, 1);
    expect(b.crew(s.w, s.w.players[0]).home).toHaveLength(0);
    run(s.sim, 30 * T);
    expect(b.scoutId).toBe(0);
  });
});

describe('Overcharge', () => {
  /** A bot with its ship at home, gold next to the ship, and a list of what it overcharges. */
  const shop = (faction: FactionId = 'voltwrights') => {
    const { sim, sent } = botSim('normal', 0, { factions: [faction, PLAIN], setup: (w) => orePatch(w, Ore.Gold, 67, 66, 5, 4, 5_000 * MILLI) });
    const w = sim.world;
    weaponsFree(w);
    const c = core(sim, 0);
    const [hx, hy] = [c.tx + 2, c.ty + 2];
    const ship = commander(sim, 0);
    placeUnit(ship, hx, hy + 4);
    /** A Harvester at the gold with that much room left. */
    const digger = (dx: number, room: number): Unit => {
      const [u] = army(sim, 0, 'harvester', 1, hx + 5 + dx, hy + 4);
      u.gold = (unitDef('harvester').harvest!.capacity - room) * MILLI;
      u.order = { k: 'harvest', tile: -1 };
      return u;
    };
    const on = () => sent.flatMap((x) => (x.t === 'cmdr_ability' && x.slot === 'Q' ? [x.target] : []));
    return { sim, w, hx, hy, ship, digger, on };
  };

  it('goes to the Harvester at the gold that has the most room left', () => {
    const { sim, digger, on } = shop();
    digger(0, 350);
    const b = digger(2, 550);
    digger(4, 450);
    const late = digger(-8, 600); // still on its way
    run(sim, 3 * T);
    expect(late.fx.hv.s).not.toBe('mine');
    expect(on()).toEqual([b.id]);
    expect(hasStatus(b, 'overcharged')).toBe(true);
  });

  it('every time it is ready', () => {
    const { sim, digger, on } = shop();
    const u = digger(2, 600);
    for (let i = 0; i < 63; i++) {
      u.gold = 0;
      run(sim, T);
    }
    expect(on()).toEqual([u.id, u.id, u.id]);
  });

  it('a factory at work when no Harvester has much room, the one that makes the dearer things', () => {
    const { sim, w, hx, hy, digger, on } = shop();
    digger(2, 100);
    const [men, cars] = ['barracks', 'war_factory', 'barracks'].map((d, i) => wire(w, placeBuilt(w, d, 0, hx - 12 + 4 * i, hy + 4)));
    expect(men.state).toBe('active');
    w.players[0].cash = 0; // so that it orders nothing itself
    sim.command(0, { t: 'produce', def: 'arc_trooper', count: 1 });
    sim.command(0, { t: 'produce', def: 'coil_rover', count: 1 });
    run(sim, T);
    expect(on()).toEqual([cars.id]);
  });

  it('is saved as long as nothing in reach has any use for it', () => {
    const { sim, w, hx, hy, ship, digger, on } = shop();
    wire(w, placeBuilt(w, 'war_factory', 0, hx - 4, hy + 4)); // idle
    w.players[0].cash = 0;
    const u = digger(2, 600);
    ship.fx.scripted = true;
    /** With the ship so far from the Harvester, which is at work all the time. */
    const from = (tiles: number, ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        u.gold = 0;
        placeUnit(ship, 0, 0);
        ship.x = u.x - Math.round(tiles * S);
        ship.y = u.y;
        run(sim, 1);
      }
      expect(u.fx.hv.s).toBe('mine');
      return on().length;
    };
    expect(from(10.8, 3 * T)).toBe(0);
    expect(from(9.5, 6)).toBe(1);
  });

  it('is nothing for other factions', () => {
    const { sim, digger, on } = shop('bulwark'); // whose ability on that key reaches the Harvester as well
    const u = digger(2, 600);
    run(sim, 3 * T);
    expect(u.fx.hv.s).toBe('mine');
    expect(on()).toEqual([]);
  });

  /** A bot with gold 16 tiles from its Core, and how far its ship is from that gold after a while with nothing to build. */
  const idle = (faction: FactionId) => {
    const { sim, bot } = botSim('normal', 0, { factions: [faction, PLAIN], setup: (w) => orePatch(w, Ore.Gold, 78, 60, 4, 4, 5_000 * MILLI) });
    const w = sim.world;
    const c = core(sim, 0);
    const [hx, hy] = [c.tx + 2, c.ty + 2];
    w.vision[0].explored.fill(1);
    w.players[0].cash = 0;
    w.players[0].materials.copper = 0;
    const ship = commander(sim, 0);
    placeUnit(ship, hx, hy + 4);
    const waits = () => {
      run(sim, 20 * T);
      return Math.hypot(ship.x - (hx + 16.5) * S, ship.y - (hy - 0.5) * S) / S;
    };
    return { sim, w, b: peek(bot), h: { x: hx * S, y: hy * S }, waits };
  };

  it('with nothing to build, its ship waits where it just reaches the gold', () => {
    const at = idle('voltwrights').waits();
    expect(at).toBeGreaterThan(6);
    expect(at).toBeLessThan(9.5);
    expect(idle('bulwark').waits()).toBeGreaterThan(14);
  });

  it('and by the Core while somebody attacks', () => {
    const { sim, w, b, h } = idle('voltwrights');
    run(sim, T);
    const out = () => b.restPoint(w, h, 4 * S).x - h.x;
    expect(out()).toBeGreaterThan(5 * S);
    b.threat = h;
    expect(out()).toBe(0);
  });
});

describe('Stormcrows', () => {
  /** A base with an Airpad, in a match against these. */
  const pad = (...others: FactionId[]) => {
    const b = based('voltwrights', true, others);
    wire(b.w, placeBuilt(b.w, 'airpad', 0, b.hx + 12, b.hy + 8));
    run(b.sim, 1);
    return b;
  };

  it('fly only where nobody has the troops to shoot them down', () => {
    expect(picks(pad('plunder', 'plunder'), 'aircraft', 2)).toEqual(['stormcrow', 'stormcrow']);
    for (const f of ['bulwark', 'voltwrights', PLAIN] as FactionId[]) expect(picks(pad('plunder', f), 'aircraft', 2), f).toEqual([]);
  });

  it('as soon as the last one who has is out of the match; friends don\'t count', () => {
    const b = pad('plunder', 'bulwark');
    expect(picks(b, 'aircraft', 1)).toEqual([]);
    b.w.players[2].alive = false;
    expect(picks(b, 'aircraft', 1)).toEqual(['stormcrow']);
    const c = pad('plunder', 'bulwark');
    c.w.players[2].team = 0;
    expect(picks(c, 'aircraft', 1)).toEqual(['stormcrow']);
  });

  it('others fly against anybody', () => {
    const b = based(PLAIN, true, ['bulwark', 'bulwark']);
    wire(b.w, placeBuilt(b.w, 'airpad', 0, b.hx + 12, b.hy + 8));
    run(b.sim, 1);
    expect(picks(b, 'aircraft', 1)).toEqual(['gunship']);
  });
});

it('knows how hard a faction\'s troops are on aircraft: damage a second for $1,000 of the best of them', () => {
  const [plunder, volts, bulwark, plain] = (['plunder', 'voltwrights', 'bulwark', PLAIN] as FactionId[]).map(antiAirOf);
  expect(plunder).toBeGreaterThan(0); // the Magpie's popgun
  expect(plunder).toBeLessThan(6);
  expect(volts).toBeGreaterThan(20);
  expect(bulwark).toBeGreaterThan(volts);
  expect(plain).toBeGreaterThan(bulwark); // Rocket Troopers
});
