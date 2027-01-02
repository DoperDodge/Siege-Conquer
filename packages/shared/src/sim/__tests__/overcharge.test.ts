// Overcharge (§15.5, the VOLTWRIGHTS' Q): whatever the ship points at gets twice as much done for 8 seconds.
import { describe, expect, it } from 'vitest';
import { factionDef, registerFaction, unitDef } from '../../data/registry';
import { Ore } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { weapon } from '../../data/weapons';
import { MILLI, TICK_RATE } from '../../math/fixed';
import { SF, STATUS_BITS, buildView } from '../../net/view';
import { abilityCooldownLeft } from '../abilities';
import { deploy } from '../deploy';
import { mainGrid } from '../grid';
import type { Sim } from '../sim';
import { applyStatus, hasStatus } from '../status';
import { placeBuilt } from '../systems/construction';
import type { Entity, Structure, Unit, World } from '../types';
import { addStructure } from '../world';
import { PLAIN, madeUp, player, run, see, wire } from './helpers';
import { FX, FY, TILE, dummy, sortie, unit, until } from './plunder_helpers';

const VOLT: FactionId = 'voltwrights';
const T = TICK_RATE;
const Q = factionDef(VOLT).commander.signature;

interface Scene {
  sim: Sim;
  w: World;
  ship: Unit;
  /** One of P0's buildings, so many tiles from the ship, on its Main Grid. */
  put: (def: string, dx: number, dy?: number) => Structure;
}

/** The Voltwrights' ship in the open field, against a faction without traits. No want of cash or of power. */
function field(factions: FactionId[] = [VOLT, PLAIN]): Scene {
  const { sim, w, ship } = sortie(true, { factions });
  player(sim).cash = 1_000_000_000;
  const put = (def: string, dx: number, dy = 0) => wire(w, placeBuilt(w, def, 0, FX + dx, FY + dy));
  put('geothermal_tap', -8, -8);
  see(w);
  return { sim, w, ship, put };
}

function cast(sim: Sim, on: Entity): void {
  sim.command(0, { t: 'cmdr_ability', slot: 'Q', target: on.id });
  sim.step();
}
const charged = (e: Entity) => hasStatus(e, 'overcharged');
const lost = (e: Entity) => e.maxHp - e.hp;
const ready = (s: Scene) => abilityCooldownLeft(s.w, s.ship, Q) === 0;

function ore(w: World, dx: number, dy: number, kind: Ore): void {
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 2; x++) {
      const i = (FY + dy + y) * w.map.width + FX + dx + x;
      w.map.ore[i] = kind;
      w.map.oreAmount[i] = w.map.oreCap[i] = 1_000_000_000;
    }
  }
  w.map.version++;
}

/** What everything does that gets something done at a pace, and how much of it has been done so far. */
const WORK: Record<string, (s: Scene) => { on: Entity; done: () => number }> = {
  'a turret fires': ({ w, put }) => {
    const [on, foe] = [put('spark', 0), dummy(w, 'rifleman', 3)];
    return { on, done: () => -foe.hp };
  },
  'a Point Defense gets ready again': ({ put }) => {
    const on = put('point_defense', 0);
    on.cooldown = 1000 * MILLI;
    return { on, done: () => -on.cooldown };
  },
  'a Shield Projector mends its shield': ({ put }) => {
    const on = put('shield_projector', 2);
    on.shieldHp = 0;
    return { on, done: () => on.shieldHp };
  },
  'a Mender mends': ({ put }) => {
    const [on, hurt] = [put('mender', 8), put('war_factory', 12)]; // (out of the ship's reach: it mends things too)
    hurt.hp = 100;
    return { on, done: () => hurt.hp };
  },
  'a Repair Depot mends': ({ w, put }) => {
    const [on, tank] = [put('repair_depot', 3), unit(w, 'tesla_tank', 0, 2, 1)];
    tank.hp = 100;
    return { on, done: () => tank.hp };
  },
  'a factory makes units': ({ sim, put }) => {
    const on = put('barracks', 3);
    sim.command(0, { t: 'produce', def: 'linesman', count: 1 });
    return { on, done: () => player(sim).queues.infantry.items[0]!.progress };
  },
  'a drill digs': ({ sim, w, put }) => {
    ore(w, 2, 0, Ore.Copper);
    return { on: put('mechanical_drill', 2), done: () => player(sim).materials.copper };
  },
  'a Foundry melts': ({ sim, put }) => {
    const on = put('foundry', 2);
    return { on, done: () => player(sim).materials.steel * 40 + on.craftTicks };
  },
  'a Mass Driver sends bundles home': ({ sim, w, put }) => {
    put('mass_driver', -20); // where they come in
    const on = placeBuilt(w, 'mass_driver', 0, FX + 2, FY + 1);
    placeBuilt(w, 'geothermal_tap', 0, FX + 5, FY + 1);
    const depot = placeBuilt(w, 'depot', 0, FX + 2, FY + 4);
    depot.buffer = { iron: 300 * MILLI, sand: 300 * MILLI };
    const left = () => (depot.buffer.iron ?? 0) + (depot.buffer.sand ?? 0);
    expect(until(sim, () => left() < 600 * MILLI, 5)).toBeGreaterThan(0);
    return { on, done: () => -left() };
  },
  'a Harvester mines': ({ sim, w }) => {
    ore(w, 3, 0, Ore.Gold);
    const on = unit(w, 'harvester', 0, 2);
    sim.command(0, { t: 'harvest', units: [on.id], tile: FY * w.map.width + FX + 3 });
    expect(until(sim, () => on.gold > 0, 10 * T)).toBeGreaterThan(0);
    return { on, done: () => on.gold };
  },
  'a Constructor Drone builds': ({ w, ship }) => {
    [ship.x, ship.y] = [66 * TILE, 62 * TILE]; // at home, but too far away to build it itself
    const site = addStructure(w, 'war_factory', 0, 77, 60, 0, 'building');
    return { on: unit(w, 'constructor_drone', 0, 75 - FX, 62 - FY), done: () => site.progress };
  },
  'a Linesman mends vehicles': ({ w }) => {
    const tank = dummy(w, 'tesla_tank', 3, 0, 0);
    tank.hp = 100;
    return { on: unit(w, 'linesman', 0, 2), done: () => tank.hp };
  },
  'a Repair Drone mends buildings': ({ w, put }) => {
    const hurt = put('war_factory', 12);
    put('power_node', 10);
    hurt.hp = 100;
    return { on: unit(w, 'repair_drone', 0, 9), done: () => hurt.hp };
  },
  'an Aegis Drone mends its shield': ({ w, put }) => {
    put('power_node', 2);
    const on = unit(w, 'aegis_drone', 0, 1);
    on.fx.aegisHp = 0;
    return { on, done: () => on.fx.aegisHp as number };
  },
  'a Repair Drone builds': ({ w, ship }) => {
    [ship.x, ship.y] = [66 * TILE, 62 * TILE];
    wire(w, placeBuilt(w, 'power_node', 0, 74, 63));
    const site = addStructure(w, 'war_factory', 0, 77, 60, 0, 'building');
    return { on: unit(w, 'repair_drone', 0, 75.5 - FX, 62 - FY), done: () => site.progress };
  },
  'a unit fires': ({ w }) => {
    const [on, foe] = [unit(w, 'arc_trooper', 0), dummy(w, 'rifleman', 4)];
    on.stance = 'hold';
    return { on, done: () => -foe.hp };
  },
  'a gun that is ready again in 5 ticks fires': ({ w }) => {
    const [on, foe] = [unit(w, 'quick_gun', 0), dummy(w, 'rifleman', 4)];
    on.stance = 'hold';
    return { on, done: () => -foe.hp };
  },
  'a fortress fires its four guns': ({ sim, w }) => {
    const [on, foe] = [unit(w, 'bastion_colossus', 0), dummy(w, 'rifleman', 5)];
    on.fx.scripted = true; // its cannon stays silent
    deploy(w, on, true);
    expect(until(sim, () => lost(foe) > 0, 5 * T)).toBeGreaterThan(0);
    return { on, done: () => -foe.hp };
  },
};

registerFaction({ faction: madeUp('xquick', {}), units: [{ ...unitDef('rifleman'), id: 'quick_gun', weapons: [weapon('quick', 'bullet', 20, 5, { cooldownTicks: 5 })] }] });

describe('Overcharge', () => {
  /** How much of it `n` ticks bring, with the ship's Q or without. */
  const does = (work: (typeof WORK)[string], n: number, q: boolean): number => {
    const s = field();
    const { on, done } = work(s);
    run(s.sim, 2);
    if (q) cast(s.sim, on);
    else s.sim.step();
    expect(charged(on)).toBe(q);
    const had = done();
    run(s.sim, n);
    return done() - had;
  };

  it.each(Object.keys(WORK))('%s twice as fast', (name) => {
    const usual = does(WORK[name]!, 6 * T, false);
    expect(usual).toBeGreaterThan(0);
    expect(does(WORK[name]!, 6 * T, true) / usual).toBeCloseTo(2, 1);
  });

  it('a generator gives twice the power, the Core\'s own too', () => {
    const s = field();
    const gen = () => (run(s.sim, 1), mainGrid(s.w, 0)!.gen / MILLI);
    const tap = s.put('geothermal_tap', 4);
    expect(gen()).toBe(10 + 60 + 60);
    cast(s.sim, tap);
    expect(gen()).toBe(10 + 60 + 120);
    const home = s.w.structures.get(player(s.sim).coreId)!;
    [s.ship.x, s.ship.y] = [home.x, home.y];
    run(s.sim, Q.cooldownSec * T);
    expect(gen()).toBe(10 + 60 + 60);
    cast(s.sim, home);
    expect(gen()).toBe(20 + 60 + 60);
  });

  it('a Derrick pays twice as much', () => {
    const pays = (q: boolean) => {
      const s = field();
      const well = placeBuilt(s.w, 'derrick', 0, FX + 2, FY);
      run(s.sim, 1);
      if (q) cast(s.sim, well);
      else s.sim.step();
      const had = player(s.sim).cash;
      run(s.sim, 5 * T);
      return player(s.sim).cash - had;
    };
    expect(pays(true) - pays(false)).toBe(5 * 6 * MILLI);
  });

  it('for 8 seconds, once every 30', () => {
    const s = field();
    const on = s.put('spark', 0);
    cast(s.sim, on);
    expect(buildView(s.w, 0).you.abilities.signature).toBeGreaterThan(29 * T);
    const left = until(s.sim, () => !charged(on), 20 * T);
    expect(Math.abs(left - 8 * T)).toBeLessThanOrEqual(1);
    run(s.sim, 21 * T);
    cast(s.sim, on);
    expect(charged(on)).toBe(false);
    run(s.sim, T);
    cast(s.sim, on);
    expect(charged(on)).toBe(true);
  });

  it('two of them on the same thing do no more than one', () => {
    const s = field([VOLT, PLAIN, VOLT]);
    s.w.players[2].team = 0;
    const [on, foe] = [s.put('spark', 0), dummy(s.w, 'rifleman', 3)];
    applyStatus(s.w, on, 'overcharged', 1, 8 * T, Q.params.pct as number, 1);
    cast(s.sim, on);
    const had = foe.hp;
    run(s.sim, 5 * T);
    expect(had - foe.hp).toBe(2 * 10 * 10); // twice 10 shots of 10
  });

  it('whatever has run its battery down fires at its usual rate', () => {
    const s = field();
    const [on, foe] = [unit(s.w, 'stormcrow', 0, 0, 40), dummy(s.w, 'rifleman', 1, 40)];
    s.ship.y = (FY + 40) * TILE;
    on.stance = 'hold';
    on.fx.charge = 0;
    /** Shots in 6 seconds, the first of them not counted. */
    const shots = () => {
      let had = foe.hp;
      expect(until(s.sim, () => foe.hp < had, 3 * T)).toBeGreaterThan(0);
      const each = had - foe.hp;
      had = foe.hp;
      run(s.sim, 6 * T);
      expect(hasStatus(on, 'drained')).toBe(true);
      return (had - foe.hp) / each;
    };
    expect(shots()).toBe(3); // every second, if it had power
    cast(s.sim, on);
    expect(shots()).toBe(6);
  });

  it('nobody gets any faster on the way', () => {
    const goes = (q: boolean) => {
      const s = field();
      const on = unit(s.w, 'coil_rover', 0);
      s.sim.command(0, { t: 'move', units: [on.id], x: on.x + 40 * TILE, y: on.y });
      run(s.sim, 1);
      if (q) cast(s.sim, on);
      else s.sim.step();
      expect(charged(on)).toBe(q);
      run(s.sim, 5 * T);
      return on.x;
    };
    expect(goes(true)).toBe(goes(false));
  });

  it('a queue goes on twice as fast whichever of its factories it is on, and nothing gets dearer', () => {
    const s = field();
    const [first, other] = [s.put('barracks', 2), s.put('barracks', 5)];
    const p = player(s.sim);
    const spent = () => p.stats.cashEarned - p.cash;
    const had = spent();
    s.sim.command(0, { t: 'produce', def: 'linesman', count: 1 });
    run(s.sim, 1);
    p.primary.infantry = first.id;
    const grows = () => {
      const from = p.queues.infantry.items[0]!.progress;
      run(s.sim, 10);
      return p.queues.infantry.items[0]!.progress - from;
    };
    const usual = grows();
    cast(s.sim, other);
    expect(grows()).toBe(2 * usual);
    expect(until(s.sim, () => !p.queues.infantry.items.length, 20 * T)).toBeGreaterThan(0);
    expect(spent() - had).toBe(200 * MILLI);
  });
});

describe('What it can be used on', () => {
  /** Does it take this, and does the ship keep its Q when it doesn't? */
  const takes = (s: Scene, e: Entity): boolean => {
    run(s.sim, 1);
    s.ship.abilityReady = {};
    cast(s.sim, e);
    expect(ready(s), e.def).toBe(!charged(e));
    return charged(e);
  };

  it('only what gets something done: the rest leaves the ship its Q', () => {
    const s = field();
    for (const def of ['power_node', 'copper_wall', 'depot', 'refinery', 'comms_array', 'exchange', 'battery', 'tech_lab', 'energy_barrier', 'core_tower']) {
      expect(takes(s, addStructure(s.w, def, 0, FX + 3, FY + 3, 0, 'active')), def).toBe(false);
    }
    for (const def of ['skylifter', 'engineer']) expect(takes(s, unit(s.w, def, 0, 2)), def).toBe(false);
    expect(takes(s, s.ship)).toBe(false);
  });

  it('one\'s own things and one\'s allies\', no enemy\'s and nobody\'s', () => {
    const s = field([VOLT, PLAIN, PLAIN]);
    s.w.players[2].team = 0;
    for (const [pid, yes] of [[0, true], [1, false], [2, true]] as const) {
      const man = unit(s.w, 'rifleman', pid, 2, pid);
      man.stance = 'hold_fire';
      expect(takes(s, man), `unit of ${pid}`).toBe(yes);
      expect(takes(s, addStructure(s.w, 'spark', pid, FX + 4, FY + pid, 0, 'active')), `turret of ${pid}`).toBe(yes);
    }
    expect(takes(s, addStructure(s.w, 'derrick', -1, FX + 5, FY - 4, 0, 'active')), 'nobody\'s').toBe(false);
  });

  it('what stands already, within 10 tiles of the ship', () => {
    const s = field();
    expect(takes(s, addStructure(s.w, 'spark', 0, FX + 2, FY, 0, 'building'))).toBe(false);
    expect(takes(s, addStructure(s.w, 'spark', 0, FX + Q.range!, FY, 0, 'active'))).toBe(true); // to its near side
    expect(takes(s, addStructure(s.w, 'spark', 0, FX + Q.range! + 1, FY, 0, 'active'))).toBe(false);
  });
});

it('whoever sees it sees that it is overcharged', () => {
  const s = field();
  const [gun, man] = [s.put('spark', 2), unit(s.w, 'arc_trooper', 0, 1, 1)];
  man.stance = 'hold_fire';
  dummy(s.w, 'rifleman', 5).stance = 'hold_fire'; // P1's eyes
  const seen = () => {
    see(s.w);
    return [0, 1].map((pid) => {
      const v = buildView(s.w, pid);
      return [(v.structures.find((o) => o.id === gun.id)!.flags & SF.OVERCHARGED) !== 0, (v.units.find((o) => o.id === man.id)!.status >> STATUS_BITS.indexOf('overcharged')) & 1];
    });
  };
  expect(seen()).toEqual([[false, 0], [false, 0]]);
  cast(s.sim, gun);
  expect(seen()).toEqual([[true, 0], [true, 0]]);
  s.ship.abilityReady = {};
  cast(s.sim, man);
  expect(seen()).toEqual([[true, 1], [true, 1]]);
});
