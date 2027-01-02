// Attack waves (§24 Army): when a bot leaves, what it shoots at in an enemy base, when it turns back, whom it leaves at home.
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS, DENSE_ARMY } from '../../data/ai';
import { COMMANDER, CORE_SIZE, DEFENSES, HEAL_HP_COUNTED } from '../../data/constants';
import { unitDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { placeBuilt } from '../../sim/systems/construction';
import type { Unit } from '../../sim/types';
import { spawnUnit } from '../../sim/world';
import { core, madeUp, placeUnit, PLAIN, rich, run, see, wire } from '../../sim/__tests__/helpers';
import { armyValue, dpsOf } from '../army';
import { after, army, peek, scouted, send, war, type War } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;
const THINK = BOT_LEVELS.normal.thinkTicks;

const targets = (units: readonly Unit[]): number[] => units.filter((u) => u.hp > 0).map((u) => (u.order?.k === 'attack' ? u.order.target : 0));

describe('leaving', () => {
  it('waits until most of the army has gathered at the muster point, but not forever', () => {
    const { sim, bot, w, far, hx, hy } = war();
    scouted(sim, far);
    run(sim, THINK);
    const m = peek(bot).muster(w) as { x: number; y: number };
    const [mx, my] = [Math.floor(m.x / S), Math.floor(m.y / S)];
    army(sim, 0, 'battle_tank', 6, mx - 2, my - 1); // $5,400: enough for the first wave
    const late = army(sim, 0, 'battle_tank', 6, hx, hy + 170); // almost two minutes away
    run(sim, 3 * THINK);
    expect(peek(bot).mode).toBe('muster');
    for (const u of late) expect(u.order?.k).toBe('move');
    // After a while it leaves with those who are there.
    run(sim, AI.launchWaitSec * T);
    expect(peek(bot).mode).toBe('attack');
    expect(peek(bot).waveIds.size).toBe(6);
  });

  it('picks a new enemy when the one of the last wave is gone', () => {
    const b = war();
    const { sim, bot, w } = b;
    const tanks = army(sim, 0, 'battle_tank', 6, 100, 100);
    peek(bot).foe = 1;
    w.players[1].alive = false;
    peek(bot).launch(w, w.players[0], tanks);
    expect(peek(bot).foe).toBe(-1);
  });

  it('needs a bigger army for the next wave, more against an enemy that beat the last one, and more with a higher supply cap', () => {
    const { bot, w } = war();
    const b = peek(bot);
    const { firstWave, waveStep, maxWave } = BOT_LEVELS.normal;
    const p = w.players[0];
    p.supplyCap = AI.waveSupply;
    expect(b.waveNeed(w)).toBe(firstWave);
    b.wave = 2;
    expect(b.waveNeed(w)).toBe(firstWave + 2 * waveStep);
    b.wave = 50;
    expect(b.waveNeed(w)).toBe(maxWave);
    p.supplyCap = 2 * AI.waveSupply;
    expect(b.waveNeed(w)).toBe(2 * maxWave);
    b.wave = 0;
    b.grudge = { foe: 1, worth: 20_000, tick: w.tick };
    expect(b.waveNeed(w)).toBe((20_000 * AI.grudgePct) / 100);
    w.players[1].alive = false;
    expect(b.waveNeed(w)).toBe(2 * firstWave);
  });

  it('strikes back at once at an enemy whose army has just fallen before its eyes', () => {
    const attack = (fallen: boolean) => {
      const { sim, bot, w, far, hx, hy } = war();
      scouted(sim, far);
      w.players[0].stats.cashEarned = 0;
      const b = peek(bot);
      b.wave = 5; // a normal wave would take $11,500
      const m = b.muster(w) as { x: number; y: number };
      const tanks = army(sim, 0, 'battle_tank', 8, Math.floor(m.x / S) - 2, Math.floor(m.y / S) - 1);
      const raiders = army(sim, 1, 'battle_tank', 5, hx + 12, hy + 12);
      see(w);
      run(sim, THINK);
      for (const u of raiders) {
        if (fallen) u.hp = 0;
        else placeUnit(u, 120, 60); // gone, but not dead
      }
      run(sim, (AI.calmSec + 2) * T);
      return { mode: b.mode, foe: b.foe, tanks: tanks.length };
    };
    expect(attack(true)).toMatchObject({ mode: 'attack', foe: 1 });
    expect(attack(false).mode).toBe('muster');
  });
});

describe('in an enemy base', () => {
  it('silences the turret that hurts most before anything else, then goes for the Core', () => {
    const b = war();
    const { sim, bot, w, far, fx, fy } = b;
    rich(w, 1);
    const mortar = wire(w, placeBuilt(w, 'plasma_mortar', 1, fx - 9, fy - 1));
    const farm = placeBuilt(w, 'refinery', 1, fx - 16, fy + 4);
    army(sim, 1, 'harvester', 2, fx - 15, fy - 5);
    const tanks = army(sim, 0, 'battle_tank', 10, fx - 21, fy - 1);
    send(b, tanks);
    run(sim, 2 * THINK);
    expect(peek(bot).mode).toBe('attack');
    // Nobody stops for the Harvesters or the Refinery next to them. Whoever is close enough shoots.
    expect(after(tanks, mortar)).toBe(true);
    expect(targets(tanks)).toContain(mortar.id);
    for (let i = 0; i < 30 && w.structures.has(mortar.id); i++) run(sim, T);
    expect(w.structures.has(mortar.id)).toBe(false);
    run(sim, 2 * THINK);
    expect(after(tanks, far)).toBe(true);
    expect(farm.hp).toBeGreaterThan(farm.maxHp / 2);
    for (let i = 0; i < 90 && w.structures.has(far.id); i++) run(sim, T);
    expect(w.structures.has(far.id)).toBe(false);
  });

  /** A wave next to a Refinery of player 1, whose Core the bot has never seen: pings place it at (x, y), give or take `r` tiles. */
  const located = (x: number, y: number, r: number, tanksAt: [number, number], farmAt: [number, number]) => {
    const b = war();
    const { sim, bot, w } = b;
    rich(w, 1);
    const farm = placeBuilt(w, 'refinery', 1, ...farmAt);
    const tanks = army(sim, 0, 'battle_tank', 10, ...tanksAt);
    see(w);
    peek(bot).intel.fixes.set(1, { player: 1, tick: w.tick, x, y, r: r * S });
    peek(bot).perceive(w, w.players[0]);
    peek(bot).launch(w, w.players[0], tanks);
    peek(bot).foe = 1;
    run(sim, 2 * THINK);
    expect(w.vision[0].ghosts.has(farm.id)).toBe(true);
    expect(w.vision[0].ghosts.has(b.far.id)).toBe(false);
    return { ...b, farm, tanks };
  };

  it('goes straight for a Core that only the Locator has found so far', () => {
    const { far, fx, fy } = war();
    const b = located(far.x + S, far.y - S, 2, [fx - 21, fy - 1], [fx - 16, fy + 2]);
    // (They shoot at the Refinery as they drive by, but nobody stops for it.)
    for (let i = 0; i < 90 && b.w.structures.has(b.far.id); i++) {
      expect(after(b.tanks, b.far)).toBe(true);
      run(b.sim, T);
    }
    expect(b.w.structures.has(b.far.id)).toBe(false);
  });

  /** Until the Core falls nobody takes aim at anything else, or attack-moves: that is a stop at every building in sight. */
  const straight = (b: War & { tanks: Unit[] }, sec: number) => {
    for (let i = 0; i < sec && b.w.structures.has(b.far.id); i++) {
      const wave = b.tanks.filter((u) => u.hp > 0 && u.id !== peek(b.bot).scoutId);
      const stops = wave.flatMap((u) => ((u.order?.k === 'attack' && u.order.target !== b.far.id) || (u.order?.k === 'move' && u.order.attackMove) ? [u.order] : []));
      expect(JSON.stringify(stops), `after ${i} s`).toBe('[]');
      run(b.sim, T);
    }
    expect(b.w.structures.has(b.far.id)).toBe(false);
  };

  it('looks for the Core in the middle of what the pings leave, then around that', () => {
    const { fx, fy } = war();
    // The Core is 11 tiles from the middle of a circle of 14, and behind it.
    straight(located((fx - 8) * S, (fy + 7) * S, 14, [fx - 27, fy - 1], [fx - 22, fy + 2]), 100);
  });

  it('without any pings it looks for it in the middle of the buildings it knows', () => {
    const { fx, fy } = war();
    const b = located(fx * S, fy * S, 14, [fx - 27, fy - 1], [fx - 22, fy + 2]);
    for (const [dx, dy] of [[-15, -9], [-14, 7], [-10, -3]]) placeBuilt(b.w, 'barracks', 1, fx + dx, fy + dy);
    const eye = spawnUnit(b.w, 'scout_bike', 0, 0, 0);
    placeUnit(eye, fx - 18, fy);
    see(b.w);
    run(b.sim, 1);
    expect([...b.w.vision[0].ghosts.values()].filter((g) => g.owner === 1)).toHaveLength(4);
    peek(b.bot).intel.fixes.clear();
    run(b.sim, 2 * THINK);
    straight(b, 100);
  });

  it('takes the base apart when there is no Core where the pings said', () => {
    const { fx, fy } = war();
    const [x, y] = [fx - 60, fy];
    const { sim, bot, w, farm, tanks } = located(x * S, y * S, 2, [x - 20, y - 1], [x - 15, y + 2]);
    expect(tanks.every((u) => u.order?.k === 'move' && !u.order.attackMove && Math.hypot(u.order.x - x * S, u.order.y - y * S) < 6 * S)).toBe(true);
    for (let i = 0; i < 30 && peek(bot).intel.fixes.has(1); i++) run(sim, T);
    expect(peek(bot).intel.fixes.has(1)).toBe(false);
    for (let i = 0; i < 40 && w.structures.has(farm.id); i++) run(sim, T);
    expect(w.structures.has(farm.id)).toBe(false);
  });

  it('ignores the turrets when the Core falls before the wave does', () => {
    const b = war();
    const { sim, w, far, fx, fy } = b;
    rich(w, 1);
    wire(w, placeBuilt(w, 'plasma_mortar', 1, fx + 5, fy - 1));
    far.hp = 500;
    const tanks = army(sim, 0, 'battle_tank', 10, fx - 11, fy + 1);
    send(b, tanks);
    run(sim, 2 * THINK);
    expect(after(tanks, far)).toBe(true);
    expect(targets(tanks)).toContain(far.id);
  });

  it('fights the army that waits at the Core first, and brings the Core down after that', () => {
    const b = war();
    const { sim, w, far, fx, fy } = b;
    const tanks = army(sim, 0, 'battle_tank', 16, fx - 24, fy - 2);
    const guard = army(sim, 1, 'battle_tank', 9, fx - 4, fy - 1);
    send(b, tanks);
    for (let i = 0; i < 120 && w.structures.has(far.id); i++) {
      run(sim, T);
      // Out of reach of their target they would hold their fire (§11.6): nobody walks into the guard like that.
      for (const u of tanks) if (u.hp > 0 && u.order?.k === 'attack') expect(Math.hypot(u.x - far.x, u.y - far.y) / S).toBeLessThan(6 + 2 + AI.siegeStepTiles + 1);
    }
    expect(w.structures.has(far.id)).toBe(false);
    expect(guard.filter((u) => u.hp > 0).length).toBeLessThan(4);
    expect(tanks.filter((u) => u.hp > 0).length).toBeGreaterThan(10);
  });

  it('stays for a Core that is about to fall, whatever the odds', () => {
    const { sim, bot, w, far, fx, fy, ...b } = war();
    const tanks = army(sim, 0, 'battle_tank', 5, fx - 9, fy - 2);
    army(sim, 1, 'battle_tank', 12, fx + 6, fy - 1);
    far.hp = 200;
    send({ sim, bot, ...b }, tanks);
    run(sim, 2 * THINK);
    expect(peek(bot).mode).toBe('attack');
    expect(after(tanks, far)).toBe(true);
    run(sim, 6 * T);
    expect(w.structures.has(far.id)).toBe(false);
  });

  it('goes past the guns around it, too, when silencing them first would cost more', () => {
    const plan = (lasers: number, hp: number) => {
      const b = war();
      const tanks = army(b.sim, 0, 'battle_tank', 14, b.fx - 11, b.fy - 1);
      for (let i = 0; i < lasers; i++) placeBuilt(b.w, 'pulse_laser', 1, b.fx + 4 + 2 * (i % 2), b.fy - 8 + 2 * Math.floor(i / 2));
      b.far.hp = hp;
      send(b, tanks);
      see(b.w);
      const bot = peek(b.bot);
      bot.perceive(b.w, b.w.players[0]);
      return { loss: bot.raceLossPct(b.w, tanks, [], bot.coreOf(b.w, 1), hp) as number, race: bot.siegePlan(b.w, b.w.players[0], tanks).race as boolean };
    };
    const many = plan(12, 1000);
    expect(many.loss).toBeGreaterThan(AI.raceEdgePct + 5);
    expect(many.race).toBe(true);
    // A few are cheaper to take first, if the Core takes long.
    const few = plan(4, 8000);
    expect(few.loss).toBeLessThan(AI.racePct);
    expect(few.race).toBe(false);
  });

  it('allows for what is put back into a Core meanwhile: by its owner, by a Mender, and half as much again by Bulwark', () => {
    const sec = (faction: FactionId, mender = false): number => {
      const { sim, bot, w, far, fx, fy } = war('normal', [PLAIN, faction]);
      const tanks = army(sim, 0, 'battle_tank', 6, fx - 6, fy);
      const [guard] = army(sim, 1, 'battle_tank', 1, fx, fy - 8);
      if (mender) placeBuilt(w, 'mender', 1, fx - 5, fy - 5);
      scouted(sim, far);
      run(sim, THINK);
      const b = peek(bot);
      const [hp, dps] = [tanks.reduce((v, u) => v + u.hp, 0), dpsOf([guard], 'heavy')];
      return (b.raceLossPct(w, tanks, [guard], b.coreOf(w, 1), 8000) * hp) / (100 * dps);
    };
    const guns = dpsOf(Array.from({ length: 6 }, () => ({ def: 'battle_tank' }) as Unit), 'structure');
    const ship = (HEAL_HP_COUNTED * COMMANDER.repairPctPerSec) / 100;
    const mender = (HEAL_HP_COUNTED * DEFENSES.menderHealPct) / 100 / DEFENSES.menderIntervalSec;
    const about = (got: number, mended: number) => expect(Math.abs(got - 8000 / (guns - mended)), `${got}`).toBeLessThan(5);
    about(sec(PLAIN), ship);
    about(sec('bulwark'), ship * 1.5);
    about(sec(PLAIN, true), ship + mender);
    expect(guns).toBeLessThan((ship + mender) * 1.5);
    expect(sec('bulwark', true)).toBe(Infinity);
  });

  it('only a Mender beside the Core counts for that, and only one of its owner', () => {
    const { bot, w, far } = war('normal', [PLAIN, PLAIN, PLAIN]);
    const b = peek(bot);
    const at = { id: far.id, def: 'core', owner: 1, x: far.x, y: far.y };
    const mended = (owner: number, tiles: number) => {
      b.enemyStructs = [at, { id: 900, def: 'mender', owner, x: far.x, y: far.y - tiles * S }];
      return b.mendedPerSec(w, at);
    };
    const reach = DEFENSES.menderRadius + CORE_SIZE / 2;
    const alone = (HEAL_HP_COUNTED * COMMANDER.repairPctPerSec) / 100;
    expect(mended(1, reach)).toBeGreaterThan(alone + 50);
    expect([mended(1, reach + 1), mended(2, reach)]).toEqual([alone, alone]);
  });

  it('fights an army that is a match for it instead', () => {
    const b = war();
    const { sim, fx, fy } = b;
    const tanks = army(sim, 0, 'battle_tank', 10, fx - 14, fy);
    army(sim, 1, 'battle_tank', 8, fx - 7, fy);
    send(b, tanks);
    run(sim, 2 * THINK);
    expect(targets(tanks).every((id) => id === 0)).toBe(true);
    for (const u of tanks) if (u.hp > 0) expect((u.order as { attackMove?: boolean }).attackMove).toBe(true);
  });
});

describe('getting at the defenders', () => {
  /** Drives on, firing at what it passes: no stop for anything. */
  const driving = (u: Unit): boolean => u.order?.k === 'move' && !u.order.attackMove && !u.order.force;
  const fighting = (u: Unit): boolean => u.order?.k === 'move' && !!u.order.attackMove;
  const alive = (units: Unit[]): Unit[] => units.filter((u) => u.hp > 0);
  const sees = (u: Unit, foes: Unit[]): boolean => alive(foes).some((f) => Math.hypot(u.x - f.x, u.y - f.y) <= unitDef(u.def).vision * S);

  it('passes the buildings on its way to them, and fights as soon as it sees them', () => {
    const b = war();
    const { sim, w, fx, fy } = b;
    rich(w, 1);
    // A Flak Array can't hurt tanks, and a Barracks nobody at all.
    placeBuilt(w, 'flak_array', 1, fx - 19, fy + 2);
    placeBuilt(w, 'barracks', 1, fx - 19, fy - 5);
    const tanks = army(sim, 0, 'battle_tank', 10, fx - 26, fy - 1);
    const guard = army(sim, 1, 'battle_tank', 8, fx - 6, fy - 1);
    for (const u of guard) u.stance = 'hold'; // they wait for them
    send(b, tanks);
    run(sim, 2 * THINK);
    expect(tanks.every(driving)).toBe(true);
    // 12 tiles at 1.6 tiles/s until the first of them sees the guard, then 5 s of fighting.
    let met = 0;
    for (let i = 0; i < 15 && met < 5; i++) {
      run(sim, THINK);
      for (const u of alive(tanks)) if (!sees(u, guard)) expect(driving(u), `tank ${tanks.indexOf(u)} after ${i} s`).toBe(true);
      if (alive(tanks).some((u) => sees(u, guard) && fighting(u))) met++;
    }
    expect(met).toBe(5);
  });

  it('lets artillery fire from as far away as it can, instead of driving up to them', () => {
    const b = war();
    const { sim, w, fx, fy } = b;
    rich(w, 1);
    const tanks = army(sim, 0, 'battle_tank', 10, fx - 24, fy - 1);
    const trucks = army(sim, 0, 'artillery_truck', 4, fx - 26, fy + 3);
    const guard = army(sim, 1, 'battle_tank', 8, fx - 6, fy - 1);
    for (const u of guard) u.stance = 'hold';
    send(b, [...tanks, ...trucks]);
    let closest = Infinity;
    let shelled = 0;
    for (let i = 0; i < 20 * T && alive(guard).length > 2; i++) {
      run(sim, 1);
      for (const u of alive(trucks)) {
        for (const f of alive(guard)) closest = Math.min(closest, Math.hypot(u.x - f.x, u.y - f.y) / S);
        if (guard.some((f) => f.id === u.targetId)) shelled++;
      }
    }
    expect(shelled).toBeGreaterThan(0);
    // Its range is 16 tiles, its sight 7.
    expect(closest).toBeGreaterThan(12);
  });

  it('sends only those after aircraft who can hit them', () => {
    const b = war('normal', [PLAIN, 'starfall']);
    const { sim, far, fx, fy } = b;
    far.hp = far.maxHp = 90_000;
    const tanks = army(sim, 0, 'battle_tank', 6, fx - 10, fy - 1);
    const rockets = army(sim, 0, 'rocket_trooper', 12, fx - 10, fy + 2);
    army(sim, 1, 'gunship', 3, fx - 4, fy + 6);
    send(b, [...tanks, ...rockets]);
    run(sim, 2 * THINK);
    expect(alive(rockets).some(fighting)).toBe(true);
    expect(after(alive(tanks), far)).toBe(true);
  });
});

describe('going in', () => {
  /** Two halves of a wave, one near an enemy base (with `coils` Arc Coils), the other `behind` tiles further back. */
  const halves = (behind: number, coils = 10) => {
    const s = war();
    const { sim, bot, w, fx, fy } = s;
    for (let i = 0; i < coils; i++) placeBuilt(w, 'arc_coil', 1, fx - 8 + 3 * (i % 5), fy + (i < 5 ? 4 : -6));
    const first = army(sim, 0, 'battle_tank', 6, fx - AI.stageTiles + 1, fy);
    const second = army(sim, 0, 'battle_tank', 6, fx - AI.stageTiles + 1 - behind, fy);
    send(s, [...first, ...second]);
    run(sim, THINK);
    return { ...s, b: peek(bot), first, second, near: (u: Unit) => Math.hypot(u.x - core(sim, 1).x, u.y - core(sim, 1).y) / S, w };
  };

  it('waits outside for its stragglers, then goes in as one', () => {
    const { sim, b, first, second, near } = halves(28);
    expect(b.stage).toMatchObject({ foe: 1, over: false });
    run(sim, 10 * T);
    for (const u of first) expect(near(u)).toBeGreaterThan(AI.stageTiles - 10); // their places in the formation
    expect(b.stage.over).toBe(false);
    for (let i = 0; i < 30 && !b.stage.over; i++) run(sim, THINK);
    expect(b.stage.over).toBe(true);
    expect(Math.min(...second.map((u) => Math.hypot(u.x - b.stage.x, u.y - b.stage.y) / S))).toBeLessThan(AI.gatherTiles);
    run(sim, 8 * T);
    expect(Math.min(...first.map(near))).toBeLessThan(AI.stageTiles - 12);
  });

  it('does not wait at a base that cannot defend itself', () => {
    const { sim, first, far } = halves(28, 0);
    run(sim, 6 * T);
    expect(after(first, far)).toBe(true);
  });

  it('does not wait forever', () => {
    const { sim, b } = halves(100);
    run(sim, (AI.stageWaitSec - 3) * T);
    expect(b.stage.over).toBe(false);
    run(sim, 4 * T);
    expect(b.stage.over).toBe(true);
  });

  it('sends a few to deal with the last defenders while the rest takes the base apart', () => {
    const s = war();
    const { sim, bot, w, far, fx, fy } = s;
    far.hp = far.maxHp = 90_000;
    const tanks = army(sim, 0, 'battle_tank', 8, fx - 8, fy);
    send(s, tanks);
    const [lone] = army(sim, 1, 'rifleman', 1, fx - 4, fy + 9);
    see(w);
    run(sim, THINK);
    const busy = tanks.filter((u) => !after([u], far));
    expect(busy.length).toBeGreaterThan(0);
    expect(busy.length).toBeLessThanOrEqual(2);
    expect(after(tanks.filter((u) => !busy.includes(u)), far)).toBe(true);
    run(sim, 15 * T);
    expect(lone.hp).toBeLessThanOrEqual(0);
    run(sim, 2 * THINK);
    expect(after(tanks, far)).toBe(true);
    void bot;
  });
});

describe('what it has seen', () => {
  /** Enemies the bot sees at (120,60), and then loses sight of. */
  const glimpse = (def: string) => {
    const { sim, bot, w } = war();
    const b = peek(bot);
    const eye = army(sim, 0, 'rifleman', 1, 116, 60)[0];
    const foes = army(sim, 1, def, 3, 120, 60);
    const at = { x: foes[1].x, y: foes[1].y };
    const look = () => {
      see(w);
      b.perceive(w, w.players[0]);
      return b.fightersAt(at, 6).length as number;
    };
    expect(look()).toBe(3);
    return { w, eye, foes, look };
  };

  it('takes enemies out of its sight to be where they were for a moment, Guardians for longer', () => {
    const tanks = glimpse('battle_tank');
    placeUnit(tanks.eye, 60, 120);
    expect(tanks.look()).toBe(3);
    tanks.w.tick += (AI.sightMemorySec + 1) * T;
    expect(tanks.look()).toBe(0);
    const wardens = glimpse('warden_mech');
    placeUnit(wardens.eye, 60, 120);
    wardens.w.tick += (AI.sightMemorySec + 1) * T;
    expect(wardens.look()).toBe(3);
    wardens.w.tick += AI.guardMemorySec * T;
    expect(wardens.look()).toBe(0);
  });

  it('forgets them as soon as it sees that they are gone', () => {
    const { foes, look } = glimpse('battle_tank');
    for (const u of foes) placeUnit(u, 230, 20);
    expect(look()).toBe(0);
  });

  it('goes home from the gates of a base it cannot break, keeping what it has', () => {
    const gates = (wardens: number) => {
      const s = war();
      const { sim, bot, w, fx, fy } = s;
      const b = peek(bot);
      send(s, army(sim, 0, 'battle_tank', 6, fx - AI.stageTiles + 2, fy));
      army(sim, 1, 'warden_mech', wardens, fx - 4, fy + 5);
      const [eye] = army(sim, 0, 'rifleman', 1, fx - 4, fy + 2);
      see(w);
      b.perceive(w, w.players[0]);
      placeUnit(eye, 60, 120);
      run(sim, 2 * THINK);
      return { mode: b.mode, grudge: b.grudge?.worth ?? 0 };
    };
    expect(gates(3).mode).toBe('attack');
    const { mode, grudge } = gates(16);
    expect(mode).toBe('muster');
    expect(grudge).toBeGreaterThan(8000); // so the next wave comes with more
  });
});

describe('raids at home', () => {
  it('answers a scout with a few units and keeps the rest ready', () => {
    const { sim, bot, w, hx, hy } = war();
    const b = peek(bot);
    const m = b.muster(w) as { x: number; y: number };
    const tanks = army(sim, 0, 'battle_tank', 4, Math.floor(m.x / S) - 2, Math.floor(m.y / S) - 1);
    const [scout] = army(sim, 1, 'gun_buggy', 1, hx - 12, hy);
    scout.stance = 'hold_fire';
    see(w);
    run(sim, (BOT_LEVELS.normal.reactionSec + 2) * T);
    expect(b.mode).toBe('muster');
    const sent = tanks.filter((u) => u.order?.k === 'move' && Math.hypot(u.order.x - scout.x, u.order.y - scout.y) < 4 * S);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThanOrEqual(2);
  });

  it('does not call a wave back for a scout either', () => {
    const { sim, bot, w, hx, hy } = war();
    const b = peek(bot);
    b.launch(w, w.players[0], army(sim, 0, 'battle_tank', 8, 95, 95));
    army(sim, 1, 'gun_buggy', 1, hx - 12, hy);
    see(w);
    run(sim, (BOT_LEVELS.normal.reactionSec + 2) * T);
    expect(b.threat).not.toBeNull();
    expect(b.mode).toBe('attack');
  });

  it('waits a while before it sends another scout after one that did not come back', () => {
    const { sim, bot, w } = war();
    const b = peek(bot);
    army(sim, 0, 'gun_buggy', 3, 62, 70);
    run(sim, 4 * THINK);
    const lost = w.units.get(b.scoutId)!;
    expect(lost).toBeDefined();
    lost.hp = 0;
    run(sim, 10 * T);
    expect(b.scoutId).toBe(0);
    run(sim, AI.scoutRetrySec * T);
    expect(b.scoutId).toBeGreaterThan(0);
  });
});

describe('turning back', () => {
  it('leaves a fight it cannot win and holds a grudge', () => {
    const s = war();
    const { sim, bot, w, fx, fy } = s;
    const b = peek(bot);
    const tanks = army(sim, 0, 'battle_tank', 6, fx - 24, fy);
    send(s, tanks);
    army(sim, 1, 'battle_tank', 14, fx - 18, fy);
    run(sim, THINK);
    expect(b.mode).toBe('muster');
    expect(b.wave).toBe(1);
    expect(b.grudge.foe).toBe(1);
    expect(b.waveNeed(w)).toBeGreaterThan(14 * 900);
    for (const u of tanks) if (u.hp > 0) expect(u.order).toMatchObject({ k: 'move' });
  });

  it('stays while it has the upper hand, even after losing most of what it set out with', () => {
    const { sim, bot, w, fx, fy } = war();
    const tanks = army(sim, 0, 'battle_tank', 4, fx - 10, fy);
    const b = peek(bot);
    see(w);
    b.perceive(w, w.players[0]);
    b.launch(w, w.players[0], tanks);
    b.foe = 1;
    b.launchValue = 20_000;
    run(sim, 2 * THINK);
    expect(b.mode).toBe('attack');
    // Out in the open the same losses mean going home.
    for (const u of tanks) placeUnit(u, 120, 60);
    b.enemyStructs = [];
    w.vision[0].ghosts.clear();
    run(sim, 2 * THINK);
    expect(b.mode).toBe('muster');
  });

  it('has done its work once the base has fallen: with too little left for the next one it goes home, out of breath or not', () => {
    const s = war('normal', [PLAIN, PLAIN, PLAIN]);
    const { sim, bot, w, fx, fy } = s;
    const b = peek(bot);
    send(s, army(sim, 0, 'battle_tank', 2, fx - 14, fy));
    run(sim, THINK);
    expect(b.mode).toBe('attack');
    w.players[1].alive = false;
    b.tokens = -5000;
    run(sim, THINK);
    expect(b.mode).toBe('muster');
  });

  it('is over as soon as nobody is left of it, out of breath or not', () => {
    const s = war();
    const { sim, bot, fx, fy, hx, hy } = s;
    const b = peek(bot);
    army(sim, 0, 'battle_tank', 1, hx + 8, hy);
    const wave = army(sim, 0, 'battle_tank', 2, fx - 14, fy);
    send(s, wave);
    run(sim, THINK);
    expect(b.mode).toBe('attack');
    for (const u of wave) u.hp = 0;
    b.tokens = -5000;
    run(sim, THINK);
    expect(b.mode).toBe('muster');
  });

  it('goes on after beating their army in the field, if enough of it is left for the rest of them', () => {
    const march = (left: number, fallen: boolean) => {
      const s = war();
      const { sim, bot, w } = s;
      const b = peek(bot);
      w.players[0].stats.cashEarned = 60 * 30 * 1000; // $30 a second: what they can rebuild until it arrives
      send(s, army(sim, 0, 'battle_tank', left, 120, 60));
      b.launchValue = 25_000;
      const foes = army(sim, 1, 'battle_tank', 8, 126, 60);
      see(w);
      b.perceive(w, w.players[0]);
      for (const u of foes) {
        if (fallen) u.hp = 0;
        else placeUnit(u, 240, 20); // out of sight, but not dead
      }
      run(sim, 2 * THINK);
      return b.mode;
    };
    expect(march(8, true)).toBe('attack');
    expect(march(8, false)).toBe('muster');
    expect(march(2, true)).toBe('muster');
  });

  it('falls back to the reinforcements on their way instead of going home, and goes on together with them', () => {
    /** Two tanks are left of a wave of eight; `n` more are coming, 30 tiles behind. */
    const worn = (n: number) => {
      const s = war();
      const { sim, bot, w } = s;
      const b = peek(bot);
      const wave = army(sim, 0, 'battle_tank', 8, 128, 128);
      send(s, wave);
      const back = army(sim, 0, 'battle_tank', n, 108, 108);
      for (const u of back) b.reserves.add(u.id);
      for (const u of wave.slice(2)) w.units.delete(u.id);
      run(sim, 2 * THINK);
      return { ...s, b, left: wave.slice(0, 2), back };
    };
    const alone = worn(0);
    expect(alone.b.mode).toBe('muster');
    const { sim, b, left, back } = worn(8);
    expect(b.mode).toBe('attack');
    for (const u of left) expect(u.order?.k === 'move' && !u.order.attackMove).toBe(true); // no stopping to fight
    const gap = () => Math.hypot(left[0].x - back[0].x, left[0].y - back[0].y) / S;
    const before = gap();
    for (let i = 0; i < 25 && b.reserves.size; i++) run(sim, THINK);
    expect(before).toBeGreaterThan(20);
    expect(b.reserves.size).toBe(0);
    expect(b.waveIds.size).toBe(10);
    run(sim, 5 * THINK);
    expect(b.mode).toBe('attack');
    expect(left[0].order).toMatchObject({ k: 'move', attackMove: true });
  });

  it('leaves raiders to a guard that can handle them, and comes home when it cannot', () => {
    const raid = (n: number, tile: number) => {
      const { sim, bot, w, hx, hy } = war();
      const b = peek(bot);
      const wave = army(sim, 0, 'battle_tank', 8, tile, tile);
      b.launch(w, w.players[0], wave);
      army(sim, 0, 'battle_tank', 2, hx + 5, hy + 3);
      army(sim, 1, 'battle_tank', n, hx + 9, hy + 6);
      see(w);
      run(sim, (BOT_LEVELS.normal.reactionSec + 2) * T);
      return b.mode;
    };
    expect(raid(1, 95)).toBe('attack');
    expect(raid(8, 95)).toBe('defend');
    expect(raid(8, 125)).toBe('attack'); // too far to be back in time
  });

  it('forgets its caution once a match has run far past its time', () => {
    const { bot, w } = war();
    const b = peek(bot);
    const [from, to] = AI.patienceMin[w.mapDef.sizeClass];
    const at = (min: number) => {
      w.tick = w.touchdownTick + min * 60 * T;
      return b.patience(w, 60);
    };
    expect(at(from)).toBe(60);
    expect(at((from + to) / 2)).toBe(30);
    expect(at(to)).toBe(0);
    expect(at(to + 30)).toBe(0);
  });
});

describe('at home', () => {
  it('sends hurt units to the Repair Depot and leaves without them', () => {
    const { sim, bot, w, far, hx, hy } = war();
    rich(w, 0);
    scouted(sim, far);
    const depot = wire(w, placeBuilt(w, 'repair_depot', 0, hx + 7, hy + 1));
    const m = peek(bot).muster(w) as { x: number; y: number };
    const tanks = army(sim, 0, 'battle_tank', 4, Math.floor(m.x / S) - 2, Math.floor(m.y / S) - 1);
    for (const u of tanks.slice(0, 2)) u.hp = Math.floor(u.maxHp / 3);
    run(sim, 2 * THINK);
    expect(peek(bot).mode).toBe('muster');
    for (const u of tanks.slice(0, 2)) expect(u.order).toMatchObject({ k: 'repair', target: depot.id });
    for (const u of tanks.slice(2)) expect(u.order?.k).not.toBe('repair');
    run(sim, 60 * T);
    for (const u of tanks) expect(u.hp).toBeGreaterThan((u.maxHp * AI.mendPct) / 100);
  });

  it('sends new units after a wave as a group, and counts them as part of it once they have caught up', () => {
    const { sim, bot, w } = war();
    const b = peek(bot);
    const m = b.muster(w) as { x: number; y: number };
    const [mx, my] = [Math.floor(m.x / S), Math.floor(m.y / S)];
    const p = w.players[0];
    const wave = army(sim, 0, 'battle_tank', 6, mx + 24, my + 20);
    b.launch(w, p, wave);
    b.target = { x: 180 * S, y: 180 * S, id: 0 };
    const worth = armyValue(w, p, wave);
    const [one] = army(sim, 0, 'battle_tank', 1, mx, my);
    run(sim, THINK);
    expect(b.reserves.size).toBe(0); // one tank waits for company
    const group = [one, ...army(sim, 0, 'battle_tank', 2, mx + 1, my + 1)];
    run(sim, THINK);
    expect([...b.reserves].sort()).toEqual(group.map((u) => u.id).sort());
    expect(b.launchValue).toBe(worth);
    for (const u of group) placeUnit(u, Math.floor(wave[0].x / S), Math.floor(wave[0].y / S) + 3);
    run(sim, THINK);
    expect(b.reserves.size).toBe(0);
    for (const u of group) expect(b.waveIds.has(u.id)).toBe(true);
    expect(b.launchValue).toBe(worth + armyValue(w, p, group));
  });
});

describe('what it builds', () => {
  const setup = (used: number, faction: FactionId = PLAIN) => {
    const { sim, bot, w, hx, hy } = war('normal', [faction, 'starfall']);
    rich(w, 0);
    const p = w.players[0];
    p.coreTier = 2;
    for (const [i, id] of ['barracks', 'war_factory', 'comms_array', 'airpad', 'tech_lab'].entries()) wire(w, placeBuilt(w, id, 0, hx - 12 + i * 6, hy + 8));
    run(sim, 1);
    p.supplyCap = 120;
    p.supplyUsed = used;
    return { bot: peek(bot), sim, w, p, hx, hy };
  };

  it('stops building cheap troops near the supply cap, and infantry once it has its share of it', () => {
    const early = setup(20);
    const first = early.bot.pickUnit(early.w, early.p, 'infantry');
    expect(first).toBe('rifleman');
    const late = setup(100);
    const pick = late.bot.pickUnit(late.w, late.p, 'infantry');
    expect(pick).toBe('rocket_trooper');
    for (const cat of ['infantry', 'vehicles', 'aircraft']) {
      const id = late.bot.pickUnit(late.w, late.p, cat);
      expect(unitDef(id).cost.cash! / unitDef(id).supply, id).toBeGreaterThanOrEqual(DENSE_ARMY.minValue);
    }
    army(late.sim, 0, 'rifleman', Math.ceil((120 * DENSE_ARMY.infantryPct) / 100), late.hx - 30, late.hy - 30);
    expect(late.bot.pickUnit(late.w, late.p, 'infantry')).toBeNull();
  });

  /** The next `n` units it would build in a category, each of them standing in the army when it picks the next one. */
  const picks = ({ sim, w, p, bot, hx, hy }: ReturnType<typeof setup>, cat: string, n: number): Record<string, number> => {
    const out: Record<string, number> = {};
    for (let i = 0; i < n; i++) {
      const id = bot.pickUnit(w, p, cat) as string | null;
      if (!id) break;
      out[id] = (out[id] ?? 0) + 1;
      army(sim, 0, id, 1, hx - 34 + (i % 12), hy - 34 + Math.floor(i / 12));
    }
    return out;
  };
  const lab = (s: ReturnType<typeof setup>) => {
    wire(s.w, placeBuilt(s.w, 'advanced_lab', 0, s.hx - 12, s.hy + 14));
    run(s.sim, 1);
    s.p.supplyCap = 120;
    s.p.supplyUsed = 20;
    return s;
  };

  it('builds more of what counters the enemies it has seen', () => {
    const army10 = (cat: string, seen: object) => {
      const s = setup(20);
      s.bot.seen = { air: false, armor: false, infantry: false, ...seen };
      return picks(s, cat, 10);
    };
    expect(army10('infantry', {})).toEqual({ rifleman: 6, rocket_trooper: 4 });
    expect(army10('infantry', { air: true }).rocket_trooper).toBeGreaterThanOrEqual(6);
    expect(army10('infantry', { armor: true }).rocket_trooper).toBeGreaterThan(4);
    expect(army10('vehicles', { armor: true }).battle_tank).toBeGreaterThan(army10('vehicles', {}).battle_tank);
    expect(army10('vehicles', { infantry: true }).gun_buggy).toBeGreaterThan(army10('vehicles', {}).gun_buggy);
  });

  it('has the big ones of tier 3 in its army as soon as it can build them', () => {
    expect(picks(setup(20), 'vehicles', 14).titan_walker).toBeUndefined();
    const army14 = picks(lab(setup(20)), 'vehicles', 14);
    expect(army14.titan_walker).toBeGreaterThanOrEqual(2);
    expect(army14.battle_tank).toBeGreaterThan(army14.titan_walker);
  });

  it('Plunder: Deckhands, Scrapjacks only until there are Broadsides, then every fourth a Kraken', () => {
    const t1 = setup(20, 'plunder');
    for (const s of [...t1.w.structures.values()]) if (s.owner === 0 && s.def === 'tech_lab') s.hp = 0;
    run(t1.sim, 21);
    expect(picks(t1, 'vehicles', 4)).toEqual({ scrapjack: 4 });
    expect(picks(setup(20, 'plunder'), 'vehicles', 8)).toEqual({ broadside: 8 });
    const t3 = lab(setup(20, 'plunder'));
    t3.bot.seen = { air: true, armor: true, infantry: true }; // (the counters are for the generic roster)
    expect(picks(t3, 'vehicles', 8)).toEqual({ broadside: 6, kraken: 2 });
    expect(picks(t3, 'infantry', 5)).toEqual({ deckhand: 5 });
  });

  it('Bulwark: Shieldwall Troopers with a Mortar Team for every two, then Walkers, Crawlers and Colossi', () => {
    const t2 = setup(20, 'bulwark');
    t2.bot.seen = { air: true, armor: true, infantry: true };
    expect(picks(t2, 'infantry', 6)).toEqual({ shieldwall: 4, mortar_team: 2 });
    expect(picks(t2, 'vehicles', 8)).toEqual({ rampart_walker: 6, siege_crawler: 2 });
    expect(picks(t2, 'aircraft', 3)).toEqual({}); // its Observers carry no guns
    expect(picks(lab(setup(20, 'bulwark')), 'vehicles', 10)).toEqual({ rampart_walker: 6, siege_crawler: 2, bastion_colossus: 2 });
  });

  it('Voltwrights: Arc Troopers and Tesla Tanks, then every fourth vehicle a Thunder Walker', () => {
    const t2 = setup(20, 'voltwrights');
    t2.bot.seen = { air: false, armor: true, infantry: true };
    expect(picks(t2, 'infantry', 4)).toEqual({ arc_trooper: 4 });
    expect(picks(t2, 'vehicles', 4)).toEqual({ tesla_tank: 4 });
    expect(picks(t2, 'aircraft', 3)).toEqual({});
    expect(picks(lab(setup(20, 'voltwrights')), 'vehicles', 8)).toEqual({ tesla_tank: 6, thunder_walker: 2 });
  });

  it('counts the units of its own faction when it looks for what is missing', () => {
    // An army whose names the common mix doesn't know: Broadsides for the tanks, Scrapjacks for the buggies, three to two.
    const { sim, w, p, bot, hx, hy } = setup(20, madeUp('xroster', { roster: ['deckhand', 'scrapjack', 'broadside'] }));
    const next = () => bot.pickUnit(w, p, 'vehicles');
    expect(next()).toBe('broadside');
    army(sim, 0, 'broadside', 3, hx - 30, hy - 30);
    expect(next()).toBe('scrapjack');
    army(sim, 0, 'scrapjack', 2, hx - 30, hy - 26);
    expect(next()).toBe('broadside');
  });

  it('puts gunships in the air once it has an Airpad', () => {
    const { sim, w, bot } = setup(20);
    expect(bot.pickUnit(w, w.players[0], 'aircraft')).toBe('gunship');
    run(sim, 60 * T);
    expect([...w.units.values()].some((u) => u.owner === 0 && u.def === 'gunship')).toBe(true);
  });
});
