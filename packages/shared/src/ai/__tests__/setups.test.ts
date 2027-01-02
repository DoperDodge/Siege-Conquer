// Units that set themselves up (§11.6, §15.6): when a bot makes a wall of its Rampart Walkers and a fortress of its Colossi,
// and when it packs them up again.
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS } from '../../data/ai';
import { unitDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import type { Command } from '../../sim/commands';
import { changing, deploy, isSetUp, staysPut } from '../../sim/deploy';
import { placeBuilt } from '../../sim/systems/construction';
import { inRangeOf } from '../../sim/targeting';
import type { Order, Unit } from '../../sim/types';
import { placeUnit, PLAIN, rich, run, see, wire } from '../../sim/__tests__/helpers';
import { inReach, type Sight } from '../army';
import { type Around, setUps } from '../setups';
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

describe('the rule by itself', () => {
  /** One unit in the open, asked again and again with whatever the bot knows of around it. */
  const post = (def = 'rampart_walker') => {
    const { sim, w, detach } = war('normal', SIDES);
    detach();
    const [u] = army(sim, 0, def, 1, 100, 100);
    const busy = new Map<number, number>();
    const tank = (gap: number): Sight => ({ id: 1, def: 'battle_tank', owner: 1, x: u.x + gap * S, y: u.y, hp: 750, maxHp: 750 });
    const ask = (around: Partial<Around> = {}): 'up' | 'down' | '' => {
      const { up, down } = setUps(w, w.players[0], [u], { fighters: [], structs: [], target: 0, ...around }, busy);
      return up.length ? 'up' : down.length ? 'down' : '';
    };
    return { w, u, busy, tank, ask };
  };

  it('gives it time after the last enemy has left, from the moment it was told to set up', () => {
    const { w, u, tank, ask } = post();
    expect(ask({ fighters: [tank(5)] })).toBe('up');
    u.deployed = true;
    w.tick += AI.setUp.calmSec * T - 1;
    expect(ask()).toBe('');
    w.tick += 1;
    expect(ask()).toBe('down');
  });

  it('has it turn round half way if everybody has gone before it is done', () => {
    const { w, u, tank, ask } = post('bastion_colossus');
    expect(ask({ fighters: [tank(5)] })).toBe('up');
    deploy(w, u, true);
    w.tick += AI.setUp.calmSec * T;
    expect(changing(u)).toBe('up');
    expect(ask({ fighters: [tank(5)] })).toBe('');
    w.tick += AI.setUp.calmSec * T;
    expect(ask()).toBe('down');
  });

  it('sets up for a Core that it is shooting at, not for a hut', () => {
    const at = (def: string) => {
      const { u, ask } = post();
      u.order = { k: 'attack', target: 7 };
      return ask({ structs: [{ id: 7, def, x: u.x + 4 * S, y: u.y }], target: 7 });
    };
    expect(at('core')).toBe('up');
    expect(at('wind_turbine')).toBe('');
  });

  it('holds nobody up who has been sent somewhere without a fight, or to be mended', () => {
    const on = (order: Order | null) => {
      const { u, tank, ask } = post();
      u.order = order;
      return ask({ fighters: [tank(5)] });
    };
    const to = { x: 60 * S, y: 60 * S };
    expect([on(null), on({ k: 'move', ...to, attackMove: true })]).toEqual(['up', 'up']);
    expect([on({ k: 'move', ...to }), on({ k: 'repair', target: 7, ...to })]).toEqual(['', '']);
  });

  it('forgets whoever is gone', () => {
    const { busy, ask } = post();
    busy.set(999_999, 5);
    ask();
    expect(busy.size).toBe(0);
  });

  it('a building is in reach by the distance from its edge, whatever the direction', () => {
    const { w, u } = post();
    const at = (dx: number, dy: number) => inReach(w, u, { def: 'wind_turbine', x: u.x + dx * S, y: u.y + dy * S });
    const r = RANGE + 1; // from its middle
    expect([at(r, 0), at(-r, 0), at(0, r), at(0, -r), at(r - 2, r - 2)]).toEqual([true, true, true, true, true]);
    expect([at(r + 1, 0), at(0, r + 1), at(0, -20), at(r - 1, r - 1)]).toEqual([false, false, false, false]);
  });
});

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

  it('goes by the enemies it sees, not by where one was a while ago', () => {
    const { bot, w, sent, own, detach } = front('rampart_walker', 1, 'battle_tank', 0, 6);
    detach();
    const b = peek(bot);
    b.perceive(w, w.players[0]);
    const told = (ago: number) => {
      sent.length = 0;
      b.sightings.set(77, { id: 77, def: 'battle_tank', owner: 1, x: own[0].x + 5 * S, y: own[0].y, hp: 750, maxHp: 750, tick: b.lookedAt - ago });
      b.digIn(w, w.players[0], own);
      return deploys(sent);
    };
    expect(told(THINK)).toEqual([]);
    expect(told(0)).toEqual([ids(own)]);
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

  /** One Walker `gap` tiles west of the middle of the enemy Core, and what a think of the siege has the bot tell it. */
  const siege = (gap: number, put: boolean, foes: (b: War, u: Unit) => Unit[] = () => []) => {
    const b = war('normal', SIDES);
    const { sim, bot, w, far, sent, fx, fy } = b;
    army(sim, 0, 'scout_bike', 1, fx - 9, fy + 6); // so that it sees all of this
    const [u] = army(sim, 0, 'rampart_walker', 1, 100, 100);
    u.x = far.x - gap * S;
    u.y = far.y;
    u.deployed = put;
    if (put) u.order = { k: 'attack', target: far.id };
    const them = foes(b, u);
    see(w);
    b.detach();
    const me = peek(bot);
    me.perceive(w, w.players[0]);
    sent.length = 0;
    const wave = [...w.units.values()].filter((v) => v.owner === 0 && v.def === 'rampart_walker');
    me.besiege(w, w.players[0], wave, { to: me.coreOf(w, 1), race: false, fight: false, foes: them.map((f) => me.sightings.get(f.id)) });
    return { ...b, u, them, wave };
  };

  it('tells nobody who has dug in to come closer, or to shoot at what is out of reach', () => {
    const told = (gap: number, put: boolean) => {
      const { sent, u } = siege(gap, put);
      if (put) return sent;
      expect(sent).toHaveLength(1);
      expect((sent[0] as { units: number[] }).units).toEqual([u.id]);
      return sent[0].t;
    };
    // Two tiles from its middle to its edge, and a Walker reaches 6 (or 7 tiles).
    expect([told(9.5, false), told(12, false)]).toEqual(['attack', 'move']);
    for (const gap of [9.5, 12]) {
      const b = siege(gap, true);
      b.u.order = null;
      b.sent.length = 0;
      peek(b.bot).besiege(b.w, b.w.players[0], b.wave, { to: peek(b.bot).coreOf(b.w, 1), race: false, fight: false, foes: [] });
      expect(b.sent, `${gap}`).toEqual([]);
    }
  });

  it('sends only those against raiders who can get at them: whoever has dug in out of their reach goes on with the Core', () => {
    let free: Unit | undefined;
    const { sent, u, them } = siege(7, true, (b, put) => {
      [free] = army(b.sim, 0, 'rampart_walker', 1, 100, 100);
      Object.assign(free, { x: put.x, y: put.y + 2 * S });
      const [foe] = army(b.sim, 1, 'battle_tank', 1, 100, 100);
      Object.assign(foe, { x: put.x - 10 * S, y: put.y });
      foe.fx.scripted = true;
      return [foe];
    });
    const to = sent.map((c) => [c.t, (c as { units: number[] }).units]);
    expect(them).toHaveLength(1);
    expect(to).toHaveLength(1);
    expect(to[0][1]).toEqual([free!.id]);
    expect(u.order).toMatchObject({ k: 'attack' });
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

  it('nobody stays behind whom it was just about to have dig in', () => {
    const b = war('normal', SIDES);
    const { sim, w, fx, fy } = b;
    const own = army(sim, 0, 'rampart_walker', 4, fx - 24, fy);
    send(b, own);
    for (const u of army(sim, 1, 'battle_tank', 20, fx - 18, fy - 2)) {
      u.fx.scripted = true;
      u.stance = 'hold_fire';
    }
    see(w);
    b.sent.length = 0;
    const x0 = own.map((u) => u.x);
    run(sim, THINK + 1);
    expect(deploys(b.sent)[0]).toEqual(ids(own));
    expect(peek(b.bot).mode).toBe('muster');
    for (let i = 0; i < 6; i++) {
      expect(own.some(staysPut), `s ${i}`).toBe(false);
      run(sim, T);
    }
    own.forEach((u, i) => expect(u.x, `${i}`).toBeLessThan(x0[i] - 2 * S));
  });

  /** Three Walkers in a column, only the first of them with an enemy in reach and set up, and a bot that does nothing by itself. */
  const mixed = () => {
    const b = front('rampart_walker', 3, 'battle_tank', 1, 6);
    run(b.sim, 2 * T);
    expect(b.own.map(isSetUp)).toEqual([true, false, false]);
    b.detach();
    b.sent.length = 0;
    const go: Command = { t: 'move', units: ids(b.own), x: b.own[0].x - 20 * S, y: b.own[0].y };
    return { ...b, me: peek(b.bot), p: b.w.players[0], go };
  };

  it('only those who are set up are told to pack up, ahead of the order for all of them', () => {
    const { w, sent, own, me, go } = mixed();
    me.tokens = 5000;
    me.dugIn.set(own[1].id, w.tick - 30 * T); // it had been, but not any more
    expect(me.sendOff(w, own, go)).toBe(true);
    expect(sent).toEqual([{ t: 'deploy', units: [own[0].id] }, go]);
  });

  it('nobody packs up for an order it has no breath to give', () => {
    const { w, sent, own, me, go } = mixed();
    me.tokens = 900;
    expect(me.sendOff(w, own, go)).toBe(false);
    expect(sent).toEqual([]);
    expect(me.recalled.size).toBe(0);
  });

  it('none of those sent away digs in again for a while, whatever it is told to do on the way', () => {
    const { sim, w, sent, own, them, me, p, go } = mixed();
    for (const [i, u] of own.entries()) placeUnit(u, Math.floor(them[0].x / S) - 5, Math.floor(them[0].y / S) + i - 1);
    me.tokens = 5000;
    me.sendOff(w, own, go);
    const until = w.tick + AI.setUp.recallSec * T;
    run(sim, 3 * T);
    for (const [i, u] of own.entries()) {
      placeUnit(u, Math.floor(them[0].x / S) - 5, Math.floor(them[0].y / S) + i - 1);
      u.order = { k: 'move', x: 10 * S, y: 10 * S, attackMove: true };
    }
    const told = () => {
      see(w);
      me.perceive(w, p);
      me.tokens = 5000;
      sent.length = 0;
      me.digIn(w, p, own);
      return deploys(sent);
    };
    w.tick = until - 1;
    expect(told()).toEqual([]);
    w.tick = until;
    expect(told()).toEqual([ids(own)]);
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
