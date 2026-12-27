// Units that set themselves up (§11.6, §15.6): when a bot makes a wall of its Rampart Walkers and a fortress of its Colossi,
// and when it packs them up again.
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS } from '../../data/ai';
import { unitDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import type { Command } from '../../sim/commands';
import { isSetUp, staysPut } from '../../sim/deploy';
import { placeBuilt } from '../../sim/systems/construction';
import { inRangeOf } from '../../sim/targeting';
import type { Unit } from '../../sim/types';
import { PLAIN, rich, run, see, wire } from '../../sim/__tests__/helpers';
import { after, army, peek, send, war, type War } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;
const THINK = BOT_LEVELS.normal.thinkTicks;
const SIDES: FactionId[] = ['bulwark', PLAIN];
const RANGE = unitDef('rampart_walker').weapons[0].range;
const PACK = unitDef('rampart_walker').deploy!.packSec;

const deploys = (sent: Command[]) => sent.flatMap((c) => (c.t === 'deploy' ? [[...c.units].sort((a, b) => a - b)] : []));
const ids = (units: readonly Unit[]) => units.map((u) => u.id).sort((a, b) => a - b);

/** The bot's `n` units of a kind in a column at its muster point, an enemy `gap` tiles in front of each of the first `foes` of them, who neither moves nor shoots. */
function front(def: string, n: number, foe: string, foes: number, gap: number, level: 'normal' | 'hard' = 'normal') {
  const b = war(level, SIDES);
  const { sim, bot, w } = b;
  const m = peek(bot).muster(w) as { x: number; y: number };
  const [x, y] = [Math.floor(m.x / S), Math.floor(m.y / S)];
  const own = Array.from({ length: n }, (_, i) => army(sim, 0, def, 1, x, y + 4 * i)[0]);
  const them = Array.from({ length: foes }, (_, i) => army(sim, 1, foe, 1, x + gap, y + 4 * i)[0]);
  for (const u of them) {
    u.fx.scripted = true;
    u.stance = 'hold_fire';
    u.hp = u.maxHp = 50_000;
  }
  for (const u of own) u.stance = 'hold_fire';
  see(w);
  b.sent.length = 0;
  return { ...b, own, them, x, y };
}

describe('where there is a fight', () => {
  it('sets up everybody who has enemies in reach, with one order', () => {
    const { sim, sent, own } = front('rampart_walker', 3, 'battle_tank', 3, 6);
    run(sim, THINK);
    expect(own.every(staysPut)).toBe(true);
    expect(deploys(sent)).toEqual([ids(own)]);
    run(sim, 5 * T);
    expect(own.every(isSetUp)).toBe(true);
    expect(deploys(sent)).toHaveLength(1);
  });

  it('not before it can shoot at them from there', () => {
    const up = (gap: number) => {
      const { sim, own } = front('rampart_walker', 1, 'battle_tank', 1, gap);
      run(sim, 2 * THINK);
      return staysPut(own[0]);
    };
    expect(up(RANGE)).toBe(true);
    expect(up(RANGE + 1)).toBe(false);
  });

  it('nor for what it can\'t shoot at', () => {
    const { sim, sent } = front('rampart_walker', 2, 'gunship', 2, 4);
    run(sim, 2 * THINK);
    expect(deploys(sent)).toEqual([]);
  });

  it('not for a scout', () => {
    const { sim, sent, own } = front('rampart_walker', 2, 'rifleman', 1, 5);
    run(sim, 4 * THINK);
    expect(own.some(staysPut)).toBe(false);
    expect(deploys(sent)).toEqual([]);
  });

  it('a Colossus too, against aircraft as well: only then has it guns for them', () => {
    const { sim, own } = front('bastion_colossus', 1, 'gunship', 1, 7);
    run(sim, THINK + unitDef('bastion_colossus').deploy!.setupSec * T);
    expect(isSetUp(own[0])).toBe(true);
  });

  it('leaves everybody else alone', () => {
    const { sim, sent } = front('shieldwall', 3, 'battle_tank', 3, 5);
    run(sim, 2 * THINK);
    expect(deploys(sent)).toEqual([]);
  });

  it('packs them up when nobody has been in their reach for a while', () => {
    const { sim, w, sent, own, them } = front('rampart_walker', 2, 'battle_tank', 2, 6);
    run(sim, 2 * T);
    expect(own.every(isSetUp)).toBe(true);
    for (const u of them) w.units.delete(u.id);
    run(sim, AI.setUp.calmSec * T - THINK);
    expect(own.every(isSetUp)).toBe(true);
    run(sim, 2 * THINK);
    expect(own.some(staysPut)).toBe(false);
    expect(deploys(sent)).toEqual([ids(own), ids(own)]);
    run(sim, PACK * T);
    expect(own.some((u) => u.deployed)).toBe(false);
  });

  it('stays as long as it can shoot at anybody, a single soldier too, but not for one who keeps out of its reach', () => {
    const stays = (gap: number) => {
      const { sim, w, own, them, x, y } = front('rampart_walker', 1, 'battle_tank', 1, 6);
      run(sim, 4 * T);
      for (const u of them) w.units.delete(u.id);
      const [last] = army(sim, 1, 'rifleman', 1, x + gap, y);
      last.fx.scripted = true;
      last.hp = last.maxHp = 50_000;
      run(sim, 3 * AI.setUp.calmSec * T);
      return isSetUp(own[0]);
    };
    expect(stays(4)).toBe(true);
    expect(stays(RANGE + 1)).toBe(true); // Bulwark's troops reach a tile farther once they have stood still for 3 s
    expect(stays(RANGE + 2)).toBe(false);
  });

  it('gives them no orders to go anywhere meanwhile', () => {
    const { sim, bot, w, sent, own, x, y } = front('rampart_walker', 3, 'battle_tank', 3, 6);
    run(sim, THINK);
    sent.length = 0;
    // Far from where the bot wants its army, and one of them needs mending.
    peek(bot).muster = () => ({ x: (x - 40) * S, y: y * S });
    own[0].hp = 100;
    placeBuilt(w, 'repair_depot', 0, 66, 66);
    run(sim, 10 * T);
    expect(own.every(isSetUp)).toBe(true);
    expect(sent.filter((c) => (c.t === 'move' || c.t === 'repair') && c.units.some((id) => ids(own).includes(id)))).toEqual([]);
  });
});

describe('in an enemy base', () => {
  /** A wave of `n` Walkers `gap` tiles west of the enemy Core, which holds out. (A third player keeps the match going without it.) */
  const wave = (n: number, gap: number, prepare: (b: War) => void = () => {}) => {
    const b = war('normal', [...SIDES, PLAIN]);
    b.far.hp = b.far.maxHp = 90_000;
    rich(b.w, 1);
    prepare(b);
    const own = army(b.sim, 0, 'rampart_walker', n, b.fx - gap, b.fy - 1);
    send(b, own);
    b.sent.length = 0;
    return { ...b, own };
  };
  const away = (u: Unit, s: { x: number; y: number }) => Math.hypot(u.x - s.x, u.y - s.y) / S;

  it('sets them up once they have a Core in reach, which takes a while, and not before', () => {
    const { sim, w, own, far } = wave(6, 16);
    run(sim, 2 * THINK);
    expect(after(own, far)).toBe(true);
    expect(own.some(staysPut)).toBe(false);
    for (let i = 0; i < 30 && !own.every(isSetUp); i++) run(sim, T);
    expect(own.every(isSetUp)).toBe(true);
    for (const u of own) {
      expect(u.order).toMatchObject({ k: 'attack', target: far.id });
      expect(inRangeOf(w, u, far)).toBe(true);
    }
  });

  it('lets a few of them deal with whoever attacks them there, and has them all go on with the Core then', () => {
    const { sim, w, own, far } = wave(8, 7);
    for (let i = 0; i < 12 && !own.every(isSetUp); i++) run(sim, T);
    expect(own.every((u) => isSetUp(u) && u.order?.k === 'attack')).toBe(true);
    const foes = army(sim, 1, 'battle_tank', 1, Math.floor(own[0].x / S) - 4, Math.floor(own[0].y / S));
    for (const u of foes) {
      u.fx.scripted = true;
      u.hp = u.maxHp = 50_000;
    }
    run(sim, 2 * THINK);
    const at = own.filter((u) => foes.some((f) => f.id === u.targetId));
    expect(at.length).toBeGreaterThan(0);
    expect(at.length).toBeLessThanOrEqual(Math.ceil((900 * AI.detailPct) / 100 / 1100));
    expect(own.every(isSetUp)).toBe(true);
    expect(own.filter((u) => u.targetId === far.id)).toHaveLength(own.length - at.length);
    for (const u of foes) w.units.delete(u.id);
    run(sim, 2 * THINK);
    expect(own.every((u) => u.order?.k === 'attack' && u.order.target === far.id)).toBe(true);
  });

  it('packs them up when that is done, and takes them along to the next target', () => {
    const { sim, own, far, w } = wave(6, 8);
    for (let i = 0; i < 10 && !own.every(isSetUp); i++) run(sim, T);
    expect(own.every(isSetUp)).toBe(true);
    far.hp = 1;
    run(sim, 2 * T);
    expect(w.structures.has(far.id)).toBe(false);
    run(sim, (AI.setUp.calmSec + 1 + PACK) * T);
    expect(own.some((u) => u.deployed)).toBe(false);
  });

  it('those on their way to it drive on, whoever stands beside the way', () => {
    const { sim, w, own, far } = wave(10, 26, (b) => {
      const foes = army(b.sim, 1, 'battle_tank', 2, b.fx - 13, b.fy + 5);
      for (const u of foes) {
        u.hp = u.maxHp = 5000;
        u.stance = 'hold';
      }
    });
    // A few deal with the two tanks and dig in for that, the others go on to the Core.
    let dug = 0;
    for (let i = 0; i < 25; i++) {
      run(sim, THINK);
      dug = Math.max(dug, own.filter((u) => staysPut(u) && !inRangeOf(w, u, far)).length);
    }
    const need = Math.ceil((2 * 900 * AI.detailPct) / 100 / 1100);
    expect(dug).toBeGreaterThan(0);
    expect(dug).toBeLessThanOrEqual(need);
    expect(own.filter((u) => isSetUp(u) && inRangeOf(w, u, far)).length).toBeGreaterThan(own.length - need - 3);
  });

  it('a turret counts only for those who can shoot at it from where they are', () => {
    const at = (gap: number) => {
      const b = war('normal', SIDES);
      const { sim, bot, w } = b;
      const m = peek(bot).muster(w) as { x: number; y: number };
      const [x, y] = [Math.floor(m.x / S), Math.floor(m.y / S)];
      rich(w, 1);
      const laser = placeBuilt(w, 'pulse_laser', 1, x + gap, y);
      laser.hp = laser.maxHp = 90_000;
      const [u] = army(sim, 0, 'rampart_walker', 1, x, y);
      u.stance = 'hold_fire';
      see(w);
      run(sim, 2 * THINK);
      return { up: staysPut(u), gap: away(u, laser) - Math.max(laser.w, laser.h) / 2 };
    };
    expect(at(RANGE).up).toBe(true);
    expect(at(RANGE + 2).up).toBe(false);
  });

  it('aims those who are set up only at what they can reach', () => {
    const { sim, own, w } = wave(6, 14, (b) => {
      const s = placeBuilt(b.w, 'pulse_laser', 1, b.fx - 8, b.fy - 1);
      s.hp = s.maxHp = 6000;
      wire(b.w, s);
    });
    let seen = 0;
    for (let i = 0; i < 30; i++) {
      run(sim, THINK);
      for (const u of own) {
        if (u.hp <= 0 || !staysPut(u) || u.order?.k !== 'attack') continue;
        const t = w.structures.get(u.order.target);
        if (!t) continue;
        seen++;
        expect(away(u, t)).toBeLessThanOrEqual(RANGE + Math.max(t.w, t.h) / 2 + 0.3);
      }
    }
    expect(seen).toBeGreaterThan(10);
  });
});

describe('when they are needed elsewhere', () => {
  /** Four Walkers and four Shieldwall Troopers in the field, set up in front of two tanks. */
  const fight = () => {
    const b = war('normal', SIDES);
    const { sim, w, fx, fy } = b;
    const own = army(sim, 0, 'rampart_walker', 4, fx - 24, fy);
    const men = army(sim, 0, 'shieldwall', 4, fx - 26, fy);
    send(b, [...own, ...men]);
    const foes = army(sim, 1, 'battle_tank', 2, fx - 19, fy);
    for (const u of foes) {
      u.fx.scripted = true;
      u.stance = 'hold_fire';
      u.hp = u.maxHp = 5000;
    }
    see(w);
    run(sim, THINK);
    expect(own.every(staysPut)).toBe(true);
    return { ...b, own, men, foes };
  };
  /** The whole army of the enemy turns up, too much for the wave. */
  const flood = (b: War) => {
    for (const u of army(b.sim, 1, 'battle_tank', 20, b.fx - 14, b.fy - 2)) {
      u.fx.scripted = true;
      u.stance = 'hold_fire';
    }
    see(b.w);
  };

  it('they pack up and go home with the others when an attack is called off', () => {
    const b = fight();
    const x0 = b.own.map((u) => u.x);
    flood(b);
    run(b.sim, 2 * THINK);
    expect(peek(b.bot).mode).toBe('muster');
    expect(b.own.some(staysPut)).toBe(false);
    for (let i = 0; i < 6; i++) {
      run(b.sim, T);
      expect(b.own.some(staysPut), `s ${i}`).toBe(false);
    }
    run(b.sim, 4 * T);
    b.own.forEach((u, i) => expect(u.x, `${i}`).toBeLessThan(x0[i] - S));
  });

  it('even if the bot is out of breath: it asks again, and nobody digs in anew meanwhile', () => {
    const b = fight();
    flood(b);
    const bot = peek(b.bot);
    bot.tokens = -4000; // four seconds without a word
    for (let i = 0; i < 7 && bot.mode === 'attack'; i++) run(b.sim, THINK);
    expect(bot.mode).toBe('muster');
    run(b.sim, 5 * T);
    expect(b.own.some(staysPut)).toBe(false);
    const x0 = b.own.map((u) => u.x);
    run(b.sim, 8 * T);
    b.own.forEach((u, i) => expect(u.x).toBeLessThan(x0[i] - S));
  });

  it('fall back to the reinforcements with the others', () => {
    const b = fight();
    const back = army(b.sim, 0, 'rampart_walker', 12, b.fx - 60, b.fy - 40);
    for (const u of back) peek(b.bot).reserves.add(u.id);
    flood(b);
    run(b.sim, 2 * THINK);
    expect(peek(b.bot).mode).toBe('attack');
    expect(b.own.some(staysPut)).toBe(false);
    run(b.sim, (PACK + 1) * T);
    for (const u of b.own) expect(u.order?.k === 'move' && !u.order.attackMove).toBe(true);
  });

  it('come along when the Core moves away', () => {
    const { sim, bot, w, own, hx, hy, detach } = front('rampart_walker', 2, 'battle_tank', 2, 6);
    run(sim, 2 * T);
    expect(own.every(isSetUp)).toBe(true);
    const at = { x: (hx + 60) * S, y: (hy + 60) * S };
    peek(bot).moveOut(w, at, () => true);
    detach();
    run(sim, (PACK + 1) * T);
    for (const u of own) expect(u.order?.k === 'move' && Math.hypot(u.order.x - at.x, u.order.y - at.y) < 3 * S).toBe(true);
  });

  it('are no scouts, and nobody who is set up is picked for a squad', () => {
    const { sim, bot, w, own } = front('rampart_walker', 2, 'battle_tank', 2, 6);
    const b = peek(bot);
    const [walks] = army(sim, 0, 'rampart_walker', 1, 40, 60);
    run(sim, 2 * T);
    expect(own.every(isSetUp)).toBe(true);
    expect(b.crew(w, w.players[0]).home.map((u: Unit) => u.id)).toEqual([walks.id]);
    b.scout(w, w.players[0]);
    expect(b.scoutId).toBe(0);
    const [man] = army(sim, 0, 'shieldwall', 1, 41, 60);
    b.scout(w, w.players[0]);
    expect(b.scoutId).toBe(man.id);
  });

  it('pack up when they have got something else to do', () => {
    const { sim, bot, own } = front('rampart_walker', 2, 'battle_tank', 2, 6);
    run(sim, 2 * T);
    peek(bot).away = new Set([own[0].id]);
    peek(bot).errandManager = () => {};
    run(sim, THINK + PACK * T);
    expect(own.map((u) => u.deployed)).toEqual([false, true]);
  });

  it('pack up before they are pulled out of an attack, badly hurt (micro)', () => {
    const b = war('hard', SIDES);
    const { sim, w, far, fx, fy } = b;
    far.hp = far.maxHp = 90_000;
    rich(w, 1);
    const laser = placeBuilt(w, 'pulse_laser', 1, fx - 8, fy - 1);
    laser.hp = laser.maxHp = 90_000;
    wire(w, laser);
    const own = army(sim, 0, 'rampart_walker', 6, fx - 14, fy - 1);
    send(b, own);
    run(sim, 4 * T);
    const up = own.filter(isSetUp).at(-1)!;
    expect(up).toBeDefined();
    up.hp = Math.floor((up.maxHp * AI.pullBackPct) / 200);
    const x0 = up.x;
    run(sim, BOT_LEVELS.hard.thinkTicks + 1);
    expect(peek(b.bot).waveIds.has(up.id)).toBe(false);
    run(sim, (PACK + 8) * T);
    expect(up.deployed).toBe(false);
    expect(up.x).toBeLessThan(x0 - S);
  });
});
