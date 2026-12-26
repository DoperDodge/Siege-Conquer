// PLUNDER's raids (§15.1): Smash & Grab and what the Black Market sells on the side.
import { describe, expect, it } from 'vitest';
import { CONTRABAND } from '../../data/contraband';
import { FACTIONS } from '../../data/factions';
import { unitDef } from '../../data/registry';
import { Ore } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { MILLI, dist } from '../../math/fixed';
import { UF, buildView } from '../../net/view';
import { castAbility, hasAbilityHandler } from '../abilities';
import { damageEntity } from '../damage';
import { baseErrorSub, modifiedErrorSub } from '../royale/locator';
import { applyStatus } from '../status';
import { placeBuilt } from '../systems/construction';
import type { Entity, Unit, World } from '../types';
import { teamSeesUnit } from '../vision/query';
import { tileVisible } from '../visibility';
import { addStructure, removeStructure, spawnUnit } from '../world';
import { PLAIN, collect, core, player, run, see, wire } from './helpers';
import { FX, FY, HOARD, PLUNDER, TILE, dummy, said, sortie, until } from './plunder_helpers';

describe('Smash & Grab (Q)', () => {
  const q = FACTIONS.plunder.commander.signature;

  /** P0's ship at this thing of P1's (a Refinery one tile east of it), and this much cash in P1's Bank. */
  function visit(o: { at?: (w: World) => Entity; cash?: number; live?: boolean } = {}) {
    const { sim, w, ship } = sortie(o.live);
    const it = o.at ? o.at(w) : placeBuilt(w, 'refinery', 1, FX + 1, FY - 1);
    see(w);
    const [me, foe] = [player(sim), player(sim, 1)];
    foe.cash = (o.cash ?? 5_000) * MILLI;
    const press = () => sim.command(0, { t: 'cmdr_ability', slot: 'Q' });
    /** Until something is stolen: how long that took, and what that tick moved in $ (its stipend is $0.15). */
    const grabbed = (max = 100) => {
      for (let ticks = 1; ticks <= max; ticks++) {
        const [had, mine] = [foe.cash, me.cash];
        const events = sim.step();
        if (foe.cash < had) return { ticks, lost: Math.round((had - foe.cash) / MILLI), got: Math.round((me.cash - mine) / MILLI), events };
      }
      return null;
    };
    return { sim, w, ship, it, me, foe, press, grabbed };
  }

  it('takes 3 seconds over the place, and then $300, $600 or $1,000 of its owner\'s cash, ×1.75 by the time it is yours', () => {
    expect(q).toMatchObject({ id: 'smash_and_grab', hotkeySlot: 'Q', cooldownSec: 45, channelSec: 3, hostile: true });
    expect(hasAbilityHandler(q.id)).toBe(true);
    for (const [tier, cash] of [[1, 300], [2, 600], [3, 1_000]] as const) {
      const v = visit();
      v.me.coreTier = tier;
      v.press();
      expect(v.grabbed(), `tier ${tier}`).toMatchObject({ ticks: 61, lost: cash, got: cash * HOARD });
      expect(v.ship.abilityReady[q.id], `tier ${tier}`).toBe(v.w.tick + 45 * 20);
      v.press();
      expect(v.grabbed(), `tier ${tier}, again`).toBeNull();
    }
  });

  it('takes no more than there is', () => {
    const v = visit({ cash: 0 });
    v.press();
    const r = v.grabbed()!;
    expect(r.ticks).toBe(61);
    expect(v.foe.cash).toBe(0);
    expect(r.got).toBeLessThan(20); // three seconds of the owner's stipend
  });

  it('tells the owner at once, and where', () => {
    const v = visit();
    v.press();
    expect(said(collect(v.sim, 60, () => true), 'Cash stolen.', 1)).toBe(false);
    const events = v.sim.step();
    expect(said(events, 'Cash stolen.', 1)).toBe(true);
    expect(events).toContainEqual({ t: 'alert', to: 1, kind: 'theft', x: v.it.x, y: v.it.y });
    expect(events).toContainEqual({ t: 'fx', id: 'smash_and_grab', x: v.it.x, y: v.it.y, owner: 0 });
  });

  it('works on what brings an enemy money or holds it, and on nothing else', () => {
    const building = (def: string, pid = 1) => (w: World) => placeBuilt(w, def, pid, FX + 1, FY - 1);
    const vehicle = (def: string, pid = 1) => (w: World) => {
      const u = spawnUnit(w, def, pid, (FX + 1) * TILE, FY * TILE);
      u.fx.scripted = true;
      return u;
    };
    const YES = { refinery: building('refinery'), exchange: building('exchange'), 'black market': building('black_market'), depot: building('depot'), harvester: vehicle('harvester') };
    for (const [what, at] of Object.entries(YES)) {
      const v = visit({ at });
      v.press();
      expect(v.grabbed(), what).toMatchObject({ lost: 300 });
    }
    const NO = {
      barracks: building('barracks'),
      drill: building('mechanical_drill'),
      tank: vehicle('battle_tank'),
      'its own Refinery': building('refinery', 0),
      'a building site': (w: World) => addStructure(w, 'refinery', 1, FX + 1, FY - 1, 0, 'building'),
      "nobody's": (w: World) => {
        const s = placeBuilt(w, 'refinery', 1, FX + 1, FY - 1);
        s.owner = -1;
        return s;
      },
    };
    for (const [what, at] of Object.entries(NO)) {
      const v = visit({ at });
      v.press();
      expect(said(v.sim.step(), 'Invalid target.'), what).toBe(true);
      expect(v.grabbed(), what).toBeNull();
      expect(v.ship.abilityReady[q.id] ?? 0, what).toBe(0);
    }
  });

  it('does the Core too', () => {
    const v = visit({ at: (w) => w.structures.get(w.players[1].coreId)! });
    v.ship.x = v.it.x;
    v.ship.y = v.it.y;
    see(v.w);
    v.press();
    expect(v.grabbed()).toMatchObject({ lost: 300 });
  });

  it('has to be there: within 1.5 tiles of the edge', () => {
    for (const [away, ok] of [[1.4, true], [1.6, false]] as const) {
      const v = visit();
      v.ship.x = (FX + 1 - away) * TILE;
      v.press();
      expect(!!v.grabbed(), `${away} tiles`).toBe(ok);
    }
  });

  it('goes for the nearest of several, buildings and Harvesters alike', () => {
    for (const [dx, first] of [[-1.2, 'harvester'], [-0.6, 'refinery']] as const) {
      const v = visit();
      const other = spawnUnit(v.w, 'harvester', 1, (FX + dx) * TILE, FY * TILE);
      other.fx.scripted = true;
      const swap = first === 'harvester';
      if (swap) v.ship.x = (FX - 0.3) * TILE;
      else v.ship.x = (FX + 0.5) * TILE;
      v.press();
      v.sim.step();
      expect(v.ship.fx.channel, first).toMatchObject({ id: swap ? other.id : v.it.id });
    }
  });

  it('comes to nothing when the ship leaves, and may be tried again right away', () => {
    const v = visit();
    v.press();
    run(v.sim, 50);
    v.ship.x -= 2 * TILE;
    expect(v.grabbed()).toBeNull();
    expect(v.ship.abilityReady[q.id] ?? 0).toBe(0);
    v.ship.x += 2 * TILE;
    expect(v.grabbed()).toBeNull(); // not by itself
    v.press();
    expect(v.grabbed()).toMatchObject({ ticks: 61, lost: 300 });
  });

  it('comes to nothing when the building falls or changes hands, or the ship is stunned; being shot at doesn\'t matter', () => {
    const CASES: [string, (v: ReturnType<typeof visit>) => void, boolean][] = [
      ['falls', (v) => (v.it.hp = 0), false],
      ['ours now', (v) => (v.it.owner = 0), false],
      ['stunned', (v) => applyStatus(v.w, v.ship, 'stun', 1, 5), false],
      ['shot at', (v) => damageEntity(v.w, v.ship, 50, { type: 'bullet', trueDamage: true, attackerId: 999_999, attackerOwner: 1 }), true],
      ['shot down', (v) => (v.ship.hp = 0), false],
    ];
    for (const [what, happen, ok] of CASES) {
      const v = visit();
      v.press();
      run(v.sim, 30);
      happen(v);
      expect(!!v.grabbed(), what).toBe(ok);
    }
  });

  it('isn\'t started over by pressing it again', () => {
    const v = visit();
    v.press();
    run(v.sim, 40);
    v.press();
    expect(v.grabbed()).toMatchObject({ ticks: 21 });
  });

  it('leaves the ship its other things: a Flare, and a Smoke Bomb to hide behind', () => {
    const v = visit();
    v.me.contraband.push('smoke_bomb');
    v.press();
    run(v.sim, 20);
    v.sim.command(0, { t: 'cmdr_ability', slot: 'E', x: v.ship.x, y: v.ship.y });
    v.sim.command(0, { t: 'contraband', item: 'smoke_bomb', x: v.ship.x, y: v.ship.y });
    expect(v.grabbed()).toMatchObject({ ticks: 41, lost: 300 });
    expect(v.ship.abilityReady.flare).toBeGreaterThan(v.w.tick);
    expect(v.w.losSmoke).toHaveLength(1);
    expect(v.me.contraband).toEqual([]);
  });

  it('holds the ship where it is: neither repairs at home nor a full hold make it leave', () => {
    const v = visit();
    const mine = placeBuilt(v.w, 'depot', 0, FX - 14, FY);
    mine.hp = 100;
    v.ship.noInputTicks = 1_000; // it has been idle for long, and Assist is about to go there
    v.me.cmdr.assist = true;
    v.press();
    expect(v.grabbed()).toMatchObject({ ticks: 61, lost: 300 });
    expect(until(v.sim, () => v.ship.x < (FX - 2) * TILE, 100)).toBeGreaterThan(0); // now it goes

    const m = visit();
    const vein = FY * m.w.map.width + FX - 2;
    m.w.map.ore[vein] = Ore.Gold;
    m.w.map.oreAmount[vein] = 600 * MILLI;
    m.ship.gold = 49 * MILLI;
    m.me.cmdr.mineTile = vein;
    m.sim.step();
    expect(m.ship.mineTile).toBe(vein);
    m.press();
    m.sim.step();
    expect(m.ship.mineTile).toBe(-1); // its beam is off meanwhile
    expect(m.grabbed()).toMatchObject({ ticks: 60, lost: 300 });
    expect(until(m.sim, () => m.ship.gold === 50 * MILLI, 20)).toBeGreaterThan(0); // and mining goes on
  });

  it('stops a ship that was going somewhere by itself', () => {
    const v = visit({ at: (w) => placeBuilt(w, 'refinery', 1, FX - 5, FY - 1) });
    placeBuilt(v.w, 'depot', 0, FX - 18, FY).hp = 100;
    v.ship.noInputTicks = 1_000;
    v.me.cmdr.assist = true;
    expect(until(v.sim, () => v.ship.x < (FX - 2.5) * TILE, 100)).toBeGreaterThan(0);
    v.press();
    expect(v.grabbed()).toMatchObject({ ticks: 61, lost: 300 });
  });

  it('is off limits in the Grace Period', () => {
    const v = visit({ live: false });
    v.press();
    expect(v.grabbed()).toBeNull();
  });

  it('doesn\'t find what the ship can\'t see', () => {
    const v = visit({ at: (w) => spawnUnit(w, 'harvester', 1, (FX + 1) * TILE, FY * TILE) });
    (v.it as Unit).fx.scripted = true;
    (v.it as Unit).fx.stealth = 'permanent';
    v.ship.x -= 2 * TILE;
    run(v.sim, 45);
    v.ship.x += 0.6 * TILE;
    see(v.w);
    expect(teamSeesUnit(v.w, 0, v.it as Unit)).toBe(false);
    v.press();
    expect(said(v.sim.step(), 'Invalid target.')).toBe(true);
  });

  it('shows its owner how far it is', () => {
    const v = visit();
    const seen = (pid: number) => buildView(v.w, pid).you.channel;
    expect(seen(0)).toBeNull();
    v.press();
    v.sim.step();
    expect(seen(0)).toEqual({ ability: q.id, id: v.it.id, progress: 0 });
    run(v.sim, 30);
    expect(seen(0)).toEqual({ ability: q.id, id: v.it.id, progress: 500 });
    expect(seen(1)).toBeNull();
    run(v.sim, 30);
    expect(seen(0)).toBeNull();
  });

  it('can be seen on the ship by whoever sees it, so that there is time to stop it', () => {
    const v = visit();
    const busy = (pid: number) => !!(buildView(v.w, pid).units.find((u) => u.id === v.ship.id)!.flags & UF.CHANNELING);
    expect([busy(0), busy(1)]).toEqual([false, false]);
    v.press();
    v.sim.step();
    expect([busy(0), busy(1)]).toEqual([true, true]);
    run(v.sim, 60);
    expect([busy(0), busy(1)]).toEqual([false, false]);
  });
});

/** P0 with a Black Market at home, its ship in the field and these things in the hold. */
function smuggler(o: { held?: string[]; cash?: number; live?: boolean; market?: string | null; factions?: FactionId[]; seed?: number } = {}) {
  const { sim, w, ship } = sortie(o.live, o);
  const me = player(sim);
  const foe = player(sim, 1);
  if (o.market !== null) placeBuilt(w, o.market ?? 'black_market', 0, 70, 60);
  me.cash = (o.cash ?? 10_000) * MILLI;
  me.contraband.push(...(o.held ?? []));
  sim.step();
  const use = (item: string, t: { x?: number; y?: number; target?: number } = {}) => sim.command(0, { t: 'contraband', item, ...t });
  /** What the next tick moves in P0's Bank, in whole $ (its stipend is $0.15). */
  const paid = () => {
    const had = me.cash;
    sim.step();
    return Math.round((me.cash - had) / MILLI);
  };
  return { sim, w, ship, me, foe, use, paid };
}

describe('contraband', () => {
  it('is sold at the Black Market: three things, at the plan\'s prices', () => {
    expect(CONTRABAND.map((c) => [c.id, c.price])).toEqual([['smoke_bomb', 300], ['sticky_mine', 400], ['informant', 1_500]]);
    for (const c of CONTRABAND) {
      expect(hasAbilityHandler(c.id), c.id).toBe(true);
      const s = smuggler();
      s.sim.command(0, { t: 'contraband_buy', item: c.id });
      expect(s.paid(), c.id).toBe(-c.price);
      expect(s.me.contraband, c.id).toEqual([c.id]);
    }
  });

  it('three pieces are all a ship can carry', () => {
    const { sim, me, paid } = smuggler();
    for (let i = 0; i < 5; i++) sim.command(0, { t: 'contraband_buy', item: 'smoke_bomb' });
    expect(paid()).toBe(-900);
    expect(me.contraband).toEqual(['smoke_bomb', 'smoke_bomb', 'smoke_bomb']);
  });

  it('takes a finished Black Market, the money, and something that is for sale', () => {
    const buys = (s: ReturnType<typeof smuggler>, item = 'sticky_mine') => {
      s.sim.command(0, { t: 'contraband_buy', item });
      return [s.paid(), s.me.contraband.length];
    };
    expect(buys(smuggler({ market: null }))).toEqual([0, 0]);
    expect(buys(smuggler({ market: 'exchange' }))).toEqual([0, 0]);
    const site = smuggler({ market: null });
    addStructure(site.w, 'black_market', 0, 70, 60, 0, 'building');
    expect(buys(site)).toEqual([0, 0]);
    expect(buys(smuggler(), 'nuke')).toEqual([0, 0]);
    for (const [cash, ok] of [[400 * MILLI, true], [400 * MILLI - 1, false]] as const) {
      const s = smuggler();
      s.me.cash = cash;
      s.sim.command(0, { t: 'contraband_buy', item: 'sticky_mine' });
      expect(said(s.sim.step(), 'Insufficient funds.'), `${cash}`).toBe(!ok);
      expect(s.me.contraband, `${cash}`).toEqual(ok ? ['sticky_mine'] : []);
    }
  });

  it('is sold to whoever holds the market, and stays when the market is gone', () => {
    const s = smuggler({ factions: [PLAIN, PLAIN] });
    s.sim.command(0, { t: 'contraband_buy', item: 'smoke_bomb' });
    expect(s.paid()).toBe(-300);
    for (const e of [...s.w.structures.values()]) if (e.def === 'black_market') removeStructure(s.w, e);
    s.sim.step();
    s.use('smoke_bomb', { x: s.ship.x, y: s.ship.y });
    s.sim.step();
    expect(s.w.losSmoke).toHaveLength(1);
    expect(s.me.contraband).toEqual([]);
  });

  it('is used from the ship: without one, or without the thing, nothing happens', () => {
    const none = smuggler({ held: ['sticky_mine'] });
    none.use('smoke_bomb', { x: none.ship.x, y: none.ship.y });
    none.use('nuke', { x: none.ship.x, y: none.ship.y });
    none.sim.step();
    expect(none.w.losSmoke ?? []).toHaveLength(0);
    expect(none.me.contraband).toEqual(['sticky_mine']);

    const s = smuggler({ held: ['smoke_bomb'] });
    const at = { x: s.ship.x, y: s.ship.y };
    s.ship.hp = 0;
    s.sim.step();
    s.use('smoke_bomb', at);
    s.sim.step();
    expect(s.w.losSmoke ?? []).toHaveLength(0);
    expect(s.me.contraband).toEqual(['smoke_bomb']);
  });

  it('takes the piece you use out of the hold, not another one', () => {
    const s = smuggler({ held: ['sticky_mine', 'smoke_bomb', 'informant'] });
    s.use('smoke_bomb', { x: s.ship.x, y: s.ship.y });
    s.sim.step();
    expect(s.w.losSmoke).toHaveLength(1);
    expect(s.me.contraband).toEqual(['sticky_mine', 'informant']);
  });

  describe('Smoke Bomb', () => {
    /** Two bikes 11 tiles apart, one of each side, and whether they see each other. The cloud is to lie between them. */
    function duel() {
      const s = smuggler({ held: ['smoke_bomb', 'smoke_bomb'] });
      s.ship.y -= 30 * TILE; // ships see over smoke
      s.sim.step();
      const mine = dummy(s.w, 'scout_bike', -5, 0, 0);
      const theirs = dummy(s.w, 'scout_bike', 6);
      see(s.w);
      return { ...s, mine, theirs, sight: () => [teamSeesUnit(s.w, 0, theirs), teamSeesUnit(s.w, 1, mine)] };
    }

    it('hides whatever is behind it from both sides, for 12 seconds', () => {
      const s = duel();
      expect(s.sight()).toEqual([true, true]);
      s.ship.y += 20 * TILE;
      s.use('smoke_bomb', { x: FX * TILE, y: FY * TILE });
      s.sim.step();
      expect(s.w.losSmoke).toMatchObject([{ x: FX * TILE, y: FY * TILE, r: 4 }]);
      s.ship.y -= 20 * TILE;
      run(s.sim, 10);
      expect(s.sight()).toEqual([false, false]);
      run(s.sim, 12 * 20 - 15);
      expect(s.sight()).toEqual([false, false]);
      run(s.sim, 10);
      expect(s.sight()).toEqual([true, true]);
      expect(s.me.contraband).toEqual(['smoke_bomb']);
    });

    it('may be thrown in the Grace Period: it does nobody harm', () => {
      const s = smuggler({ held: ['smoke_bomb'], live: false });
      s.use('smoke_bomb', { x: s.ship.x, y: s.ship.y });
      s.sim.step();
      expect(s.w.losSmoke).toHaveLength(1);
    });

    it('flies 12 tiles, and not off the map; one that can\'t be thrown stays in the hold', () => {
      for (const [dx, ok] of [[11.9, true], [12.1, false]] as const) {
        const s = smuggler({ held: ['smoke_bomb'] });
        s.use('smoke_bomb', { x: s.ship.x + dx * TILE, y: s.ship.y });
        expect(said(s.sim.step(), 'Invalid target.'), `${dx}`).toBe(!ok);
        expect(s.me.contraband.length, `${dx}`).toBe(ok ? 0 : 1);
        expect((s.w.losSmoke ?? []).length, `${dx}`).toBe(ok ? 1 : 0);
      }
      const s = smuggler({ held: ['smoke_bomb'] });
      s.ship.x = 2 * TILE;
      s.use('smoke_bomb', { x: -TILE, y: s.ship.y });
      expect(said(s.sim.step(), 'Invalid target.')).toBe(true);
      expect(s.me.contraband).toEqual(['smoke_bomb']);
    });
  });

  describe('Sticky Mine', () => {
    /** One in the hold, and this thing of P1's 3 tiles from the ship. */
    function stick(def = 'battle_tank', o: { pid?: number; dx?: number; live?: boolean } = {}) {
      const s = smuggler({ held: ['sticky_mine', 'sticky_mine'], live: o.live });
      const it = dummy(s.w, def, o.dx ?? 3, 0, o.pid ?? 1);
      see(s.w);
      const go = () => {
        s.use('sticky_mine', { target: it.id });
        return !said(s.sim.step(), 'Invalid target.');
      };
      const flag = (pid: number) => !!(buildView(s.w, pid).units.find((u) => u.id === it.id)!.flags & UF.MINED);
      return { ...s, it, go, flag };
    }

    it('sticks to an enemy vehicle and takes 400 HP off it five seconds later', () => {
      const s = stick();
      expect(s.go()).toBe(true);
      expect(s.me.contraband).toEqual(['sticky_mine']);
      run(s.sim, 99);
      expect(s.it.hp).toBe(50_000);
      const events = s.sim.step();
      expect(s.it.hp).toBe(50_000 - 400);
      expect(events).toContainEqual(expect.objectContaining({ t: 'fx', id: 'boom', x: s.it.x, y: s.it.y, owner: 0 }));
      run(s.sim, 200);
      expect(s.it.hp).toBe(50_000 - 400); // once
    });

    it('can be seen on the vehicle by both, until it goes off', () => {
      const s = stick();
      expect([s.flag(0), s.flag(1)]).toEqual([false, false]);
      s.go();
      expect([s.flag(0), s.flag(1)]).toEqual([true, true]);
      run(s.sim, 100);
      expect([s.flag(0), s.flag(1)]).toEqual([false, false]);
    });

    it('takes one at a time; the next one can follow', () => {
      const s = stick();
      s.go();
      run(s.sim, 20);
      expect(s.go()).toBe(false);
      expect(s.me.contraband).toEqual(['sticky_mine']);
      run(s.sim, 79);
      expect(s.it.hp).toBe(50_000 - 400); // the first one's fuse still counts
      expect(s.go()).toBe(true);
      expect(s.me.contraband).toEqual([]);
    });

    it('is for enemy ground vehicles in sight within 6 tiles, once the weapons are free', () => {
      const CASES: [string, Parameters<typeof stick>, boolean][] = [
        ['a Harvester', ['harvester'], true],
        ['a hovercraft', ['broadside'], true],
        ['infantry', ['rifleman'], false],
        ['an aircraft', ['gunship'], false],
        ['its own tank', ['battle_tank', { pid: 0 }], false],
        ['at 5.9 tiles', ['battle_tank', { dx: 5.9 }], true],
        ['at 6.1 tiles', ['battle_tank', { dx: 6.1 }], false],
        ['in the Grace Period', ['battle_tank', { live: false }], false],
      ];
      for (const [what, args, ok] of CASES) {
        const s = stick(...args);
        expect(s.go(), what).toBe(ok);
        expect(s.me.contraband.length, what).toBe(ok ? 1 : 2);
      }
      const hidden = stick();
      hidden.it.fx.stealth = 'permanent';
      run(hidden.sim, 45);
      expect(teamSeesUnit(hidden.w, 0, hidden.it)).toBe(false);
      expect(hidden.go()).toBe(false);
      const house = smuggler({ held: ['sticky_mine'] });
      const s = placeBuilt(house.w, 'refinery', 1, FX + 2, FY);
      see(house.w);
      house.use('sticky_mine', { target: s.id });
      house.sim.step();
      expect(house.me.contraband).toEqual(['sticky_mine']);
    });

    it('counts for whoever stuck it there, even if the ship is gone by then', () => {
      const s = stick('gun_buggy');
      s.it.hp = 280;
      s.go();
      s.ship.hp = 0;
      run(s.sim, 99);
      expect(s.w.units.has(s.it.id)).toBe(true);
      expect(s.me.stats.kills).toBe(0);
      expect(s.paid()).toBe(Math.round(450 * 0.2 * HOARD)); // the bounty
      expect(s.w.units.has(s.it.id)).toBe(false);
      expect(s.me.stats.kills).toBe(1);
    });

    it('goes off in the hold of whatever carries the vehicle', () => {
      const s = stick('gun_buggy');
      s.go();
      const lifter = dummy(s.w, 'skylifter', 4);
      s.it.inside = lifter.id;
      lifter.passengers.push(s.it.id);
      run(s.sim, 100);
      expect(lifter.hp).toBe(50_000 - 400);
      expect(s.it.hp).toBe(50_000);
    });
  });

  describe('Bribed Informant', () => {
    const FOUR: FactionId[] = [PLUNDER, PLAIN, PLAIN, PLAIN];
    function tip(o: { seed?: number; live?: boolean; prepare?: (s: ReturnType<typeof smuggler>) => void } = {}) {
      const s = smuggler({ held: ['informant'], factions: FOUR, ...o });
      o.prepare?.(s);
      s.use('informant');
      return { ...s, events: s.sim.step(), pings: s.me.pings };
    }

    it('tells where one enemy Core is, 30% closer than a Locator would', () => {
      const s = tip();
      expect(s.pings).toHaveLength(1);
      const [ping] = s.pings;
      const [mine, theirs] = [core(s.sim, 0), core(s.sim, ping.target)];
      expect(ping).toMatchObject({ kind: 'intel', tick: s.w.tick, r: modifiedErrorSub(baseErrorSub(dist(mine.x, mine.y, theirs.x, theirs.y)), [70]) });
      expect(Math.hypot(ping.x - theirs.x, ping.y - theirs.y)).toBeLessThanOrEqual(ping.r);
      expect(s.me.contraband).toEqual([]);
      // Its owner learns that somebody was asking, nobody else does.
      for (const pid of [1, 2, 3]) expect(said(s.events, 'Locator sweep detected.', pid), `${pid}`).toBe(pid === ping.target);
    });

    it('says so, and leads to the spot; who paid hears it, the others don\'t', () => {
      const s = tip();
      expect(said(s.events, 'Enemy located.', 0)).toBe(true);
      expect(s.events.filter((e) => e.t === 'alert' && e.kind === 'located')).toEqual([{ t: 'alert', to: 0, kind: 'located', x: s.pings[0].x, y: s.pings[0].y }]);
      for (const pid of [1, 2, 3]) expect(said(s.events, 'Enemy located.', pid), `${pid}`).toBe(false);
    });

    it('picks any of them, but only among those still in the match whose Core you can\'t see', () => {
      const names = (prepare?: (s: ReturnType<typeof smuggler>) => void) => {
        const out = new Set<number>();
        for (let seed = 1; seed <= 16; seed++) for (const g of tip({ seed, prepare }).pings) out.add(g.target);
        return [...out].sort();
      };
      expect(names()).toEqual([1, 2, 3]);
      expect(names((s) => {
        const spy = dummy(s.w, 'scout_bike', 0, 0, 0);
        spy.x = core(s.sim, 2).x;
        spy.y = core(s.sim, 2).y + 4 * TILE;
        core(s.sim, 3).fx.flying = true;
        see(s.w);
      })).toEqual([1]);
    });

    it('has nothing to tell when all their Cores are in sight, or in the Grace Period; then he isn\'t paid', () => {
      const all = tip({ prepare: (s) => {
        for (const pid of [1, 2, 3]) {
          const spy = dummy(s.w, 'scout_bike', 0, 0, 0);
          spy.x = core(s.sim, pid).x;
          spy.y = core(s.sim, pid).y + 4 * TILE;
        }
        see(s.w);
      } });
      expect(all.pings).toEqual([]);
      expect(said(all.events, 'Invalid target.')).toBe(true);
      expect(all.me.contraband).toEqual(['informant']);
      const early = tip({ live: false });
      expect(early.pings).toEqual([]);
      expect(early.me.contraband).toEqual(['informant']);
    });

    it('measures from the ship while its owner has no Core', () => {
      const s = tip({ prepare: (v) => {
        removeStructure(v.w, core(v.sim, 0));
        v.me.coreId = 0;
        v.me.exile = { untilTick: v.w.tick + 1_800, channel: -1, siteId: 0, by: 1, x: v.ship.x, y: v.ship.y, mats: {} };
      } });
      expect(s.pings).toHaveLength(1);
      const theirs = core(s.sim, s.pings[0].target);
      expect(s.pings[0].r).toBe(modifiedErrorSub(baseErrorSub(dist(s.ship.x, s.ship.y, theirs.x, theirs.y)), [70]));
    });

    it('is misled by a Signal Jammer like everybody else', () => {
      const s = tip({ prepare: (v) => {
        for (const pid of [1, 2, 3]) {
          const c = core(v.sim, pid);
          wire(v.w, placeBuilt(v.w, 'signal_jammer', pid, c.tx + 6, c.ty));
          wire(v.w, placeBuilt(v.w, 'geothermal_tap', pid, c.tx + 6, c.ty + 6));
        }
        run(v.sim, 5);
      } });
      const [mine, theirs] = [core(s.sim, 0), core(s.sim, s.pings[0].target)];
      expect(s.pings[0].r).toBe(modifiedErrorSub(baseErrorSub(dist(mine.x, mine.y, theirs.x, theirs.y)), [70, 150]));
    });
  });

  describe('Fence the Goods', () => {
    const fence = (s: ReturnType<typeof smuggler>, slot: 0 | 1) => {
      s.sim.command(0, { t: 'fence', slot });
      return s.paid();
    };

    it('buys a held Relic for $2,000, no more and no less', () => {
      const s = smuggler();
      s.me.relics.push('gold_seeder', 'phase_scanner');
      const earned = s.me.stats.cashEarned;
      expect(fence(s, 0)).toBe(2_000);
      expect(s.me.relics).toEqual(['phase_scanner']);
      expect(s.me.stats.cashEarned - earned).toBeGreaterThanOrEqual(2_000 * MILLI);
      expect(fence(s, 1)).toBe(0); // that hand is empty
      expect(s.me.relics).toEqual(['phase_scanner']);
      expect(fence(s, 0)).toBe(2_000);
      expect(fence(s, 0)).toBe(0);
      s.me.relics.push('gold_seeder', 'phase_scanner');
      expect(fence(s, 1)).toBe(2_000);
      expect(s.me.relics).toEqual(['gold_seeder']);
    });

    it('sits at the Black Market only', () => {
      for (const market of [null, 'exchange']) {
        const s = smuggler({ market });
        s.me.relics.push('gold_seeder');
        expect(fence(s, 0)).toBe(0);
        expect(s.me.relics).toEqual(['gold_seeder']);
      }
    });
  });

  it('is in your view and nobody else\'s', () => {
    const s = smuggler({ held: ['smoke_bomb', 'informant'] });
    expect(buildView(s.w, 0).you.contraband).toEqual(['smoke_bomb', 'informant']);
    expect(buildView(s.w, 1).you.contraband).toEqual([]);
  });

  it('smoke is in the view of everybody who sees some of it', () => {
    const s = smuggler({ held: ['smoke_bomb'] });
    const clouds = (pid: number) => buildView(s.w, pid).you.clouds;
    s.use('smoke_bomb', { x: s.ship.x + 5 * TILE, y: s.ship.y });
    s.sim.step();
    const cloud = { x: s.ship.x + 5 * TILE, y: s.ship.y, r: 4, until: s.w.tick + 240 };
    expect(clouds(0)).toEqual([cloud]);
    expect(clouds(1)).toEqual([]);
    const eye = dummy(s.w, 'rifleman', 14, 9); // sees 7 tiles: a corner of the square around the cloud, no more
    run(s.sim, 4);
    const sees = (dx: number, dy: number) => tileVisible(s.w, 1, (FY + dy) * s.w.map.width + FX + dx);
    expect([sees(9, 4), sees(8, 3)]).toEqual([true, false]);
    expect(clouds(1)).toEqual([]);
    eye.y = FY * TILE;
    run(s.sim, 4);
    expect(clouds(1)).toEqual([cloud]);
    run(s.sim, 240);
    expect(clouds(0)).toEqual([]);
  });
});

describe('abilities that are cooling down', () => {
  it('are in the owner\'s view, unit by unit', () => {
    const { sim, w } = sortie();
    const [one, two] = [dummy(w, 'scrapjack', 0, 0, 0), dummy(w, 'scrapjack', 0, 2, 0)];
    const prey = dummy(w, 'harvester', 4);
    const ready = (pid: number) => buildView(w, pid).you.abilityReady;
    see(w);
    expect(ready(0)).toEqual({});
    expect(castAbility(w, one, unitDef('scrapjack').abilities[0], undefined, undefined, prey.id)).toBe(true);
    expect(ready(0)).toEqual({ [one.id]: { harpoon: w.tick + 300 } });
    expect(ready(1)).toEqual({});
    run(sim, 299);
    expect(Object.keys(ready(0))).toEqual([`${one.id}`]);
    sim.step();
    expect(ready(0)).toEqual({});
    expect(two.abilityReady).toEqual({});
  });
});
