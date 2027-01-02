// How a bot grows after its opening (§24 Build), what it pays for it, and what troops and turrets are worth in a fight (§24 Army).
import { describe, expect, it } from 'vitest';
import { AI, BOT_LEVELS, type BotLevel } from '../../data/ai';
import { factionStructureId, registerFaction, structureDef, unitDef } from '../../data/registry';
import { T as Terrain } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { MILLI, TICK_RATE } from '../../math/fixed';
import { PLAIN, benchCommander, core, madeUp, player, run, testSim, weaponsFree, wire } from '../../sim/__tests__/helpers';
import { mainGridPower } from '../../sim/grid';
import { placeBuilt } from '../../sim/systems/construction';
import type { Structure } from '../../sim/types';
import { addRevealer } from '../../sim/visibility';
import { removeStructure } from '../../sim/world';
import { exchangePrice } from '../../sim/exchange';
import { armyValue, dpsOf, fightLossPct, isArmyDef, strength, turretDps, turretDpsOn, turretWorth } from '../army';
import { billFor } from '../growth';
import { army, botSim, peek } from './helpers';

const T = TICK_RATE;

describe('billFor', () => {
  const lab = { cash: 2_500_000, mats: { steel: 100_000, silicon: 60_000 } };
  const market = structureDef('exchange').market!;

  it('is just the cash when the Bank has the materials', () => {
    expect(billFor(lab, { steel: 100_000, silicon: 75_000 }, market)).toEqual({ cash: 2_500_000, buy: [] });
    expect(billFor(lab, { steel: 100_000, silicon: 75_000 }, null)).toEqual({ cash: 2_500_000, buy: [] });
  });

  it('adds what the missing materials cost on the Exchange, in whole units', () => {
    const bill = billFor(lab, { steel: 40_500, silicon: 0 }, market)!;
    expect(bill.buy).toEqual([
      ['steel', 60],
      ['silicon', 60],
    ]);
    expect(bill.cash).toBe(2_500_000 + 60 * exchangePrice(market, 'steel', true)! + 60 * exchangePrice(market, 'silicon', true)!);
  });

  it('treats materials owed to something else as missing', () => {
    expect(billFor(lab, { steel: -20_000, silicon: 60_000 }, market)!.buy).toEqual([['steel', 100]]);
  });

  it('has no price for what nobody sells, or without an Exchange', () => {
    expect(billFor({ cash: 0, mats: { aetherite: 1000 } }, { aetherite: 0 }, market)).toBeNull();
    expect(billFor(lab, { steel: 0, silicon: 60_000 }, null)).toBeNull();
  });
});

describe('growing', () => {
  /** A bot 8 minutes into a match with its opening and the first steps of the growth list standing, and `income` $ a second. */
  function settled(income: number, level: BotLevel = 'normal', faction: FactionId = PLAIN, foe: FactionId = PLAIN) {
    const { sim, bot } = botSim(level, 0, { factions: [faction, foe] });
    const w = sim.world;
    weaponsFree(w);
    benchCommander(w, 0);
    w.touchdownTick = w.tick - 8 * 60 * T;
    const c = core(sim, 0);
    const at = (def: string, dx: number, dy: number) => wire(w, placeBuilt(w, factionStructureId(faction, def), 0, c.tx + dx, c.ty + dy));
    at('refinery', -8, -4);
    at('refinery', -8, 2);
    at('barracks', 8, -5);
    at('barracks', 11, -5);
    at('war_factory', 8, 1);
    at('war_factory', 12, 1);
    at('exchange', 0, -5);
    at('comms_array', 4, -5);
    at('guardian_bay', -4, 9);
    at('locator_array', 0, 9);
    at('repair_depot', 5, 9);
    for (let i = 0; i < 4; i++) at('spark', 16, -4 + 3 * i);
    for (let i = 0; i < 10; i++) at('wind_turbine', -14 + 3 * i, -12);
    const p = player(sim);
    p.cash = 500 * MILLI;
    p.stats.cashEarned = 20_000 * MILLI;
    /** Play on for `sec` seconds; `each` runs once a second. */
    const play = (sec: number, each: () => void = () => {}) => {
      for (let i = 0; i < sec; i++) {
        p.cash += income * MILLI;
        p.stats.cashEarned += income * MILLI;
        each();
        run(sim, T);
      }
    };
    const has = (def: string): Structure | undefined => [...w.structures.values()].find((s) => s.owner === 0 && s.def === def);
    return { sim, bot: peek(bot), w, play, has, at };
  }

  /** The same bot a little later: the Tech Lab stands, the Core is at tier 2, and `cash` $ are in the Bank. */
  function teched(cash: number, faction: FactionId = PLAIN, foe: FactionId = PLAIN) {
    const s = settled(0, 'normal', faction, foe);
    s.at('tech_lab', 11, 9);
    const p = player(s.sim);
    p.coreTier = 2;
    p.cash = cash * MILLI;
    return s;
  }

  it('puts a share of its income aside, so that an army that dies as fast as it is built can\'t eat all of it', () => {
    const { w, bot, play, has } = settled(60);
    let fallen = 0;
    const grind = () => {
      for (const u of w.units.values()) {
        if (u.owner !== 0 || !isArmyDef(unitDef(u.def))) continue;
        u.hp = 0;
        fallen++;
      }
    };
    play(60, grind);
    expect(has('tech_lab')).toBeUndefined();
    expect(bot.fund).toBeGreaterThan((60 * 60 * MILLI * BOT_LEVELS.normal.growthPct * 80) / 10_000);
    // The Tech Lab and what its steel and silicon cost come to about $3,600: four minutes at a quarter of $60 a second.
    play(240, grind);
    expect(has('tech_lab')).toBeDefined();
    expect(fallen).toBeGreaterThan(30);
  });

  it('keeps its savings through a raid', () => {
    const { sim, w, bot, play } = settled(60);
    play(60);
    const saved = bot.fund;
    expect(saved).toBeGreaterThan(0);
    const c = core(sim, 0);
    const [raider] = army(sim, 1, 'harvester', 1, c.tx + 10, c.ty + 7);
    raider.maxHp = raider.hp = 1_000_000;
    play(10);
    expect(bot.threat).not.toBeNull();
    expect(bot.fund).toBeGreaterThanOrEqual(saved);
    expect(w.structures.has(c.id)).toBe(true);
  });

  /** Somebody who won't go away stands in the base. */
  const raid = (sim: ReturnType<typeof settled>['sim']) => {
    const c = core(sim, 0);
    const [raider] = army(sim, 1, 'harvester', 1, c.tx + 10, c.ty + 7);
    raider.maxHp = raider.hp = 1_000_000;
  };
  const count = (w: ReturnType<typeof settled>['w'], ...defs: string[]) => [...w.structures.values()].filter((s) => s.owner === 0 && defs.includes(s.def)).length;

  it('doesn\'t spend the savings for its Tech Lab on more factories when somebody raids it', () => {
    const { sim, w, bot, play, has } = settled(0);
    const p = player(sim);
    play(1);
    bot.fund = p.cash = 3000 * MILLI;
    raid(sim);
    play(20);
    expect(bot.threat).not.toBeNull();
    expect(count(w, 'war_factory', 'airpad', 'barracks')).toBe(4);
    expect(bot.fund).toBeGreaterThanOrEqual(3000 * MILLI);
    // What it has beside them it may use.
    p.cash = 8000 * MILLI;
    play(20);
    expect(count(w, 'war_factory', 'airpad', 'barracks')).toBeGreaterThan(4);
    expect(bot.fund).toBeGreaterThanOrEqual(3000 * MILLI);
    expect(has('tech_lab')).toBeUndefined();
  });

  it('keeps its savings when something cheap comes first again', () => {
    const { sim, w, bot, play, has } = settled(0);
    play(1);
    bot.fund = player(sim).cash = 3000 * MILLI;
    play(5);
    expect(bot.fund).toBeGreaterThanOrEqual(3000 * MILLI);
    // A raid took a Spark: 35 copper, no cash.
    removeStructure(w, has('spark')!);
    play(15);
    expect(count(w, 'spark')).toBe(4);
    expect(bot.fund).toBeGreaterThanOrEqual(3000 * MILLI);
  });

  it('gets an Advanced Lab once three War Factories stand: the big ones of tier 3 decide matches', () => {
    const { w, at, play, has } = teched(30_000);
    at('airpad', 16, 9);
    play(20);
    expect(count(w, 'war_factory')).toBe(3);
    // Its steel, circuits and titanium come off the Exchange.
    play(40);
    expect(has('advanced_lab')).toBeDefined();
  });

  it('goes for its Tech Lab before it doubles its War Factory when none of its vehicles can do without one', () => {
    /** The first two things a bot of this faction would grow by with a single Barracks and a single War Factory. */
    const first = (faction: FactionId, lab = false) => {
      const { sim, w, bot, play, at } = settled(0, 'normal', faction);
      for (const role of ['barracks', 'war_factory']) removeStructure(w, [...w.structures.values()].find((s) => s.owner === 0 && s.def === factionStructureId(faction, role))!);
      if (lab) at('tech_lab', 11, 9);
      play(2);
      return (bot.growthSteps(w, player(sim)) as { g: { s?: string } }[]).slice(0, 2).map((x) => x.g.s);
    };
    expect(first('bulwark')).toEqual(['barracks', 'tech_lab']);
    expect(first('bulwark', true)).toEqual(['war_factory', 'barracks']);
    expect(first('voltwrights')).toEqual(['barracks', 'tech_lab']);
    // Those that have something to build from the start: tanks and buggies, or the Scrapjack.
    expect(first(PLAIN)).toEqual(['war_factory', 'barracks']);
    expect(first('plunder')).toEqual(['war_factory', 'barracks']);
    // One without a mix of its own, whose only vehicle is a tank of tier 2.
    const heavy = madeUp('xheavy', { roster: ['rifleman', 'xheavy_tank'] });
    registerFaction({ faction: heavy, units: [{ ...unitDef('battle_tank'), id: 'xheavy_tank', faction: heavy, tier: 2 }] });
    expect(first(heavy)).toEqual(['barracks', 'tech_lab']);
  });

  describe('with a faction that is paid for the power it has left over', () => {
    type Base = ReturnType<typeof settled>;
    const turbines = (s: Base) => [...s.w.structures.values()].filter((x) => x.owner === 0 && x.def === 'wind_turbine');
    /** How many it puts up within so many seconds (also those that somebody shoots down again). */
    const more = (s: Base, sec: number, each: () => void = () => {}) => {
      const old = turbines(s).length;
      const ids = new Set(turbines(s).map((x) => x.id));
      s.play(sec, () => {
        each();
        for (const x of turbines(s)) ids.add(x.id);
      });
      return ids.size - old;
    };

    it('puts up one turbine after the other beside everything else, out of what it has in store', () => {
      expect(more(settled(0), 60)).toBeLessThan(2); // (one in its first think, before its Grid has been counted)
      const s = settled(0, 'normal', 'voltwrights');
      let most = 0;
      expect(more(s, 60, () => (most = Math.max(most, turbines(s).filter((x) => x.state !== 'active').length)))).toBeGreaterThanOrEqual(4);
      expect(most).toBe(1);
      const poor = settled(0, 'normal', 'voltwrights');
      poor.at('power_node', -8, -8); // (so that it needs no other for the next turbine)
      expect(more(poor, 30, () => (player(poor.sim).materials.copper = 0))).toBe(0);
    });

    it('goes on with them when there is nothing left to grow', () => {
      const s = settled(0, 'normal', 'voltwrights');
      s.bot.growthSteps = () => [];
      expect(more(s, 40)).toBeGreaterThan(1); // (one comes with its first think)
    });

    it('stops where that pays no more', () => {
      const s = settled(0, 'normal', 'voltwrights');
      const left = () => mainGridPower(s.w, 0).gen - mainGridPower(s.w, 0).demand;
      const most = 150 * MILLI; // $15 a second at $1 for every 10 PU/s
      s.at('geothermal_tap', 20, -12);
      run(s.sim, 1);
      expect(left()).toBeLessThan(most);
      expect(more(s, 30)).toBeGreaterThan(0);
      s.at('geothermal_tap', 20, -6);
      run(s.sim, 1);
      expect(left()).toBeGreaterThan(most);
      expect(more(s, 30)).toBe(0);
    });

    /** The same base with its turbines in a full block, which no other can join, and those that come after. `foe`: where it knows an enemy. */
    const calm = (foe?: [number, number]) => {
      const s = settled(0, 'normal', 'voltwrights');
      const [long, deep] = AI.generatorBlock;
      const block = new Set<number>();
      for (let i = 0; i < long * deep; i++) block.add(s.at('wind_turbine', 14 + 2 * (i % long), -20 + 2 * Math.floor(i / long)).id);
      if (foe) {
        const x = placeBuilt(s.w, 'depot', 1, foe[0], foe[1]);
        addRevealer(s.w, 0, x.x, x.y, 3, 9999, false);
      }
      s.play(2);
      run(s.sim, T / 2); // (in between two thinks: with its Grid not counted yet it would want a turbine by the Core)
      const fresh = () => turbines(s).filter((x) => !block.has(x.id));
      for (const x of fresh()) removeStructure(s.w, x);
      return { ...s, fresh };
    };

    it.each([
      ['south-east', [100, 100], -1],
      ['north-west', [20, 20], 1],
    ] as const)('keeps them away from the front, behind its Core: an enemy in the %s', (_, foe, side) => {
      const s = calm([...foe]);
      const c = core(s.sim, 0);
      s.play(40);
      expect(s.fresh().length).toBeGreaterThan(1);
      for (const x of s.fresh()) expect([Math.sign(x.x - c.x), Math.sign(x.y - c.y)]).toEqual([side, side]);
    });

    it('and in front of it where there is no room behind', () => {
      const s = calm();
      const c = core(s.sim, 0);
      const { terrain, width, height } = s.w.map;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x += 2) {
          const [dx, dy] = [x - c.tx - 2, y - c.ty - 2];
          if (dx < 26 || Math.abs(dy) > 6) terrain[y * width + x] = Terrain.Cliff; // nothing wider than a node fits between them
        }
      }
      s.w.map.version++;
      s.play(40);
      expect(s.fresh().length).toBeGreaterThan(0);
      for (const x of s.fresh()) expect(x.tx - c.tx - 2).toBeGreaterThanOrEqual(25);
    });

    it('grows first when it has the money, and has other worries while somebody is in its base', () => {
      const rich = settled(0, 'normal', 'voltwrights');
      expect(more(rich, 25)).toBeGreaterThan(0);
      player(rich.sim).cash = 20_000 * MILLI;
      expect(more(rich, 12)).toBe(0);
      expect(rich.has('tech_lab')).toBeDefined();
      const s = settled(0, 'normal', 'voltwrights');
      raid(s.sim);
      s.play(3);
      expect(s.bot.threat).not.toBeNull();
      for (const x of [...s.w.structures.values()]) if (x.owner === 0 && x.state !== 'active') removeStructure(s.w, x); // (what it began before)
      expect(more(s, 20)).toBe(0);
    });
  });

  it('builds Airpads only for an army that flies', () => {
    /** The Airpads it has 25 seconds later, and how many it wants. */
    const grown = (faction: FactionId, foe: FactionId = PLAIN) => {
      const { sim, w, bot, play } = teched(20_000, faction, foe);
      play(25);
      expect(count(w, 'war_factory'), faction).toBe(3);
      const list = bot.growthSteps(w, player(sim)) as { g: { s?: string; n?: number } }[];
      expect(list.length, faction).toBeGreaterThan(3);
      return [count(w, 'airpad'), ...list.filter((s) => s.g.s === 'airpad').map((s) => s.g.n)];
    };
    expect(grown(PLAIN)).toEqual([1, 2]);
    expect(grown('plunder')).toEqual([0]);
    expect(grown('voltwrights')).toEqual([0]);
    expect(grown('voltwrights', 'plunder')).toEqual([1, 2]);
    expect(grown(madeUp('xgrounded', { drawbacks: [{ id: 'roster_exclude', params: { ids: 'strike_jet,gunship' } }] }))).toEqual([0]);
  });
});

describe('what an army is worth', () => {
  it('counts fighters only', () => {
    for (const id of ['rifleman', 'battle_tank', 'artillery_truck', 'gunship']) expect(isArmyDef(unitDef(id)), id).toBe(true);
    for (const id of ['harvester', 'constructor_drone', 'engineer', 'warden_mech', 'commander_t1']) expect(isArmyDef(unitDef(id)), id).toBe(false);
  });

  it('is its price, whatever shape it is in; its strength fades with its HP, slower than the HP', () => {
    const sim = testSim();
    const [p] = sim.world.players;
    const tanks = army(sim, 0, 'battle_tank', 4, 70, 70);
    const whole = armyValue(sim.world, p, tanks);
    expect(whole).toBe(4 * unitDef('battle_tank').cost.cash!);
    expect(strength(sim.world, p, tanks)).toBe(whole);
    for (const u of tanks) u.hp = u.maxHp / 4;
    expect(armyValue(sim.world, p, tanks)).toBe(whole);
    expect(strength(sim.world, p, tanks)).toBe(whole / 2);
  });

  it('counts its guns by what they do to the armor in front of them', () => {
    const sim = testSim();
    const rifles = army(sim, 0, 'rifleman', 10, 70, 70);
    expect(dpsOf(rifles, 'infantry')).toBe(100);
    expect(dpsOf(rifles, 'structure')).toBe(20); // 5 × 25% = 1 a shot
    expect(dpsOf(army(sim, 0, 'engineer', 2, 60, 80), 'infantry')).toBe(0);
  });
});

describe('what a fight costs (Lanchester)', () => {
  it('little against a weaker force, everything against an equal one', () => {
    expect(fightLossPct(0)).toBe(0);
    expect(fightLossPct(50)).toBe(14);
    expect(fightLossPct(80)).toBe(40);
    expect(fightLossPct(100)).toBe(100);
    expect(fightLossPct(250)).toBe(100);
  });
});

describe('what a turret is worth', () => {
  it('knows which turrets reach the ground and which the air', () => {
    expect(turretWorth('spark')).toBeGreaterThan(0);
    expect(turretWorth('flak_array')).toBe(0);
    expect(turretWorth('flak_array', true)).toBeGreaterThan(0);
    expect(turretWorth('plasma_mortar', true)).toBe(0);
    expect(turretWorth('barracks')).toBe(0);
  });

  it('counts only against those who have to come into its reach', () => {
    const { sim } = botSim();
    const tanks = army(sim, 0, 'battle_tank', 4, 60, 70);
    const rifles = army(sim, 0, 'rifleman', 8, 60, 74);
    const jets = army(sim, 0, 'gunship', 2, 60, 78);
    // Battle Tanks (6 tiles) shoot a Spark (5) from outside its reach; Riflemen can't.
    expect(turretWorth('spark', false, tanks)).toBe(0);
    expect(turretWorth('spark', false, rifles)).toBeGreaterThan(turretWorth('spark'));
    const both = turretWorth('spark', false, [...tanks, ...rifles]);
    expect(both).toBeGreaterThan(0);
    expect(both).toBeLessThan(turretWorth('spark', false, rifles));
    // Standing at the Core, everybody is in its reach.
    expect(turretDpsOn('spark', tanks, true)).toBeGreaterThan(0);
    // An Arc Coil (6) hits them all, foot troops the hardest.
    expect(turretWorth('arc_coil', false, tanks)).toBeGreaterThan(0);
    expect(turretWorth('arc_coil', false, rifles)).toBeGreaterThan(turretWorth('arc_coil', false, tanks));
    // Flak is for aircraft only.
    expect(turretWorth('flak_array', false, tanks)).toBe(0);
    expect(turretWorth('flak_array', false, jets)).toBeGreaterThan(0);
  });

  it('counts splash and chains as hits on several units at once', () => {
    const w = structureDef('plasma_mortar').turret!;
    const single = (w.damage * 20) / w.cooldownTicks;
    expect(turretDps('plasma_mortar')).toBe(Math.floor((single * (100 + w.splashRadius! * AI.splashPct)) / 100));
    const s = structureDef('spark').turret!;
    expect(turretDps('spark')).toBe(Math.floor((s.damage * 20) / s.cooldownTicks));
    const arc = structureDef('arc_coil').turret!;
    expect(turretDps('arc_coil')).toBeGreaterThan((2 * arc.damage * 20) / arc.cooldownTicks); // three targets, 25% less each
  });
});
