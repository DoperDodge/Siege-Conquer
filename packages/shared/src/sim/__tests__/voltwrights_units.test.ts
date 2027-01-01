// The VOLTWRIGHTS' six units (§15.5), Arc Trooper, Linesman, Coil Rover, Tesla Tank, Stormcrow and Thunder Walker, and the
// Arclight (D-FAC-42).
import { describe, expect, it } from 'vitest';
import { COMMON_ROSTER, GENERIC_ROSTER, GUARDIAN_ROSTER, factionUnitId, ownRoster, rosterFor, unitDef } from '../../data/registry';
import type { FactionId } from '../../data/types';
import { ARCHETYPES, type ArchetypeId } from '../../data/units';
import { weaponDps } from '../../data/weapons';
import { MILLI, TICK_RATE } from '../../math/fixed';
import { UF, buildView } from '../../net/view';
import { hasAbilityHandler } from '../abilities';
import { deploy, isSetUp } from '../deploy';
import { isPowered, mainGridPower } from '../grid';
import { applyStatus, hasStatus } from '../status';
import { placeBuilt } from '../systems/construction';
import { weaponRangeSub } from '../targeting';
import type { Unit, World } from '../types';
import { PLAIN, collect, player, run, see, wire } from './helpers';
import { FX, FY, TILE, apart, at, dummy, openField, shot, unit, until } from './plunder_helpers';

const VOLT: FactionId = 'voltwrights';
const T = TICK_RATE;
const field = (factions: FactionId[] = [VOLT, PLAIN]) => openField(factions);
const lost = (u: { maxHp: number; hp: number }) => u.maxHp - u.hp;

describe('the guild', () => {
  it('is the six of the plan, in their factories, at their prices, and the Arclight', () => {
    const TABLE: [string, ArchetypeId, number, number, string, string][] = [
      ['arc_trooper', 'light_inf', 1, 150, 'barracks', 'foot'],
      ['linesman', 'special_inf', 1, 200, 'barracks', 'foot'],
      ['coil_rover', 'light_veh', 1, 500, 'war_factory', 'wheeled'],
      ['tesla_tank', 'main', 2, 1000, 'war_factory', 'tracked'],
      ['stormcrow', 'heavy_air', 2, 1500, 'airpad', 'air'],
      ['thunder_walker', 't3', 3, 3400, 'war_factory', 'tracked'],
    ];
    expect(ownRoster(VOLT)).toEqual(['arc_trooper', 'linesman', 'coil_rover', 'arclight', 'tesla_tank', 'stormcrow', 'thunder_walker']);
    for (const [id, archetype, tier, cash, producedAt, move] of TABLE) {
      const d = unitDef(id);
      expect(d, id).toMatchObject({ faction: VOLT, archetype, tier, cost: { cash }, producedAt, move });
      expect(d.desc, id).toBeTruthy();
      // Whatever the plan doesn't say about it is what its archetype has. The zeppelin is slow.
      const base = ARCHETYPES[archetype];
      expect([d.armor, d.hp, d.vision, d.supply, d.buildTimeSec], id).toEqual([base.armor, base.hp, base.vision, base.supply, base.build]);
      if (id === 'stormcrow') expect(d.speed).toBeLessThan(0.7 * base.speed);
      else expect(d.speed, id).toBe(base.speed);
      const gun = d.weapons[0];
      if (gun && id !== 'stormcrow') expect([weaponDps(gun), gun.range], id).toEqual([expect.closeTo(base.dps, 0), base.range]);
      for (const a of d.abilities) expect(a.id === 'deploy' ? !!d.deploy : hasAbilityHandler(a.id), `${id} ${a.id}`).toBe(true);
    }
  });

  it('takes the place of the common army; Engineers, Harvesters and the like stay', () => {
    const roster = rosterFor(VOLT);
    for (const id of GENERIC_ROSTER) expect(roster, id).not.toContain(id);
    for (const id of [...COMMON_ROSTER, ...GUARDIAN_ROSTER]) expect(roster, id).toContain(id);
    expect(['rifleman', 'gun_buggy', 'battle_tank', 'gunship', 'titan_walker'].map((id) => factionUnitId(VOLT, id))).toEqual(['arc_trooper', 'coil_rover', 'tesla_tank', 'stormcrow', 'thunder_walker']);
  });

  it('can be picked from the build list, each with a letter of its own', () => {
    const { w } = field();
    const mine = buildView(w, 0).you.buildables.filter((b) => ownRoster(VOLT).includes(b.id));
    expect(mine).toHaveLength(7);
    for (const b of mine) expect(b.hotkey, b.id).toBe(unitDef(b.id).hotkey);
  });
});

describe('Arc Trooper', () => {
  it('its lightning jumps on to three more, a quarter weaker each time', () => {
    const { sim, w } = field();
    const row = [4, 6, 8, 10, 12].map((x) => dummy(w, 'rifleman', x));
    shot(sim, unit(w, 'arc_trooper', 0), row[0]!);
    expect(row.map(lost)).toEqual([12, 8, 6, 3, 0]);
  });
});

describe('Linesman', () => {
  /** One of P0's own vehicles (or another's) with 1,000 of its 50,000 HP, that stands where it is. */
  const wreck = (w: World, def: string, dx: number, dy = 0, pid = 0) => Object.assign(dummy(w, def, dx, dy, pid), { hp: 1000 });
  const mended = (u: Unit) => u.hp - 1000;

  it('puts up Power Nodes far from the base, for 3 copper each, and they pass the power on', () => {
    const { sim, w } = field();
    const p = player(sim);
    const first = wire(w, placeBuilt(w, 'power_node', 0, FX - 10, FY));
    const man = unit(w, 'linesman', 0);
    p.materials.copper = 5 * MILLI;
    sim.command(0, { t: 'ability', units: [man.id], ability: 'field_node', x: (FX + 1.5) * TILE, y: (FY + 0.5) * TILE });
    run(sim, 2);
    const node = [...w.structures.values()].find((s) => s.def === 'power_node' && s.tx === FX + 1)!;
    expect(node).toMatchObject({ owner: 0, state: 'active', ty: FY });
    expect(p.materials.copper).toBe(2 * MILLI);
    expect(node.links).toEqual([first.id]);
    expect(isPowered(w, node)).toBe(true);
  });

  it('mends hurt vehicles around it by itself, 15 HP a second, also under fire', () => {
    const { sim, w } = field();
    const man = unit(w, 'linesman', 0);
    const tank = wreck(w, 'tesla_tank', 6);
    const foe = unit(w, 'rifleman', 1, 6, 4);
    foe.stance = 'hold_fire';
    expect(until(sim, () => mended(tank) > 0, 6 * T)).toBeGreaterThan(2 * T); // it has to get there
    expect(apart(man, tank)).toBeLessThan(2.1);
    const gain = () => {
      const had = tank.hp;
      run(sim, 10 * T);
      return tank.hp - had;
    };
    expect(gain()).toBe(150);
    foe.stance = 'hold';
    foe.targetId = tank.id;
    const under = gain();
    expect(under).toBeLessThan(150);
    expect(under).toBeGreaterThan(100);
  });

  it('vehicles on the ground, allies\' too; no infantry, no aircraft, nothing of an enemy\'s', () => {
    const { sim, w } = field([VOLT, PLAIN, PLAIN]);
    w.players[2].team = 0;
    for (const [i, [def, pid, yes]] of ([['harvester', 0, 1], ['warden_mech', 0, 1], ['gun_buggy', 2, 1], ['arc_trooper', 0, 0], ['skylifter', 0, 0], ['gun_buggy', 1, 0]] as const).entries()) {
      const dy = 25 * i - 50;
      unit(w, 'linesman', 0, 0, dy).stance = 'hold';
      const u = wreck(w, def, 1.5, dy, pid);
      run(sim, 2 * T);
      expect(mended(u) > 0, def).toBe(!!yes);
    }
  });

  it('two of them don\'t mend one twice as fast: they share the work', () => {
    const { sim, w } = field();
    const men = [unit(w, 'linesman', 0, 0, 1), unit(w, 'linesman', 0, 0, -1)];
    const tank = wreck(w, 'tesla_tank', 1.5);
    run(sim, 10 * T);
    expect(mended(tank)).toBeLessThanOrEqual(150);
    expect(mended(tank)).toBeGreaterThan(140);
    const next = wreck(w, 'tesla_tank', -1.5);
    const had = tank.hp;
    run(sim, 10 * T);
    expect(tank.hp - had).toBe(150);
    expect(mended(next)).toBeGreaterThan(120);
    expect(men.every((m) => !!m.fx.mending)).toBe(true);
  });

  it('goes back to its post when all is whole; holds its ground when told to', () => {
    const { sim, w } = field();
    const man = unit(w, 'linesman', 0);
    const tank = wreck(w, 'tesla_tank', 6);
    tank.maxHp = 1030;
    run(sim, 7 * T);
    expect(tank.hp).toBe(1030);
    run(sim, 6 * T);
    expect(Math.hypot(...at(man))).toBeLessThan(1.6);
    man.stance = 'hold';
    const post = at(man);
    const far = wreck(w, 'tesla_tank', post[0] - 4, post[1]);
    run(sim, 3 * T);
    expect([at(man), mended(far)]).toEqual([post, 0]);
    const near = wreck(w, 'tesla_tank', post[0] + 1.8, post[1]);
    run(sim, 3 * T);
    expect([mended(near) > 0, mended(far)]).toEqual([true, 0]);
  });

  it('looks after whoever is hurt around what it guards', () => {
    const { sim, w } = field();
    const man = unit(w, 'linesman', 0);
    const [ward, tank] = [dummy(w, 'gun_buggy', 14, 0, 0), wreck(w, 'tesla_tank', 18, 2)];
    sim.command(0, { t: 'guard', units: [man.id], target: ward.id });
    expect(until(sim, () => mended(tank) > 0, 20 * T)).toBeGreaterThan(5 * T);
    expect(man.order).toMatchObject({ k: 'guard', target: ward.id });
    tank.hp = tank.maxHp;
    run(sim, 5 * T);
    expect(apart(man, ward)).toBeLessThan(2.5);
  });

  it('nobody who sits in a transport, and never more than whole', () => {
    const { sim, w } = field();
    const man = unit(w, 'linesman', 0);
    const lifter = dummy(w, 'skylifter', 1, 0, 0);
    const rover = wreck(w, 'coil_rover', 1);
    rover.inside = lifter.id;
    lifter.passengers.push(rover.id);
    run(sim, 2 * T);
    expect(mended(rover)).toBe(0);
    const tank = wreck(w, 'tesla_tank', 0, 1.5);
    tank.maxHp = 1025;
    applyStatus(w, man, 'overcharged', 1, 10 * T, 900); // 7 or 8 HP a tick: 1022, then 1030
    run(sim, T);
    expect(tank.hp).toBe(1025);
  });

  it('can be sent to one, from anywhere, and stays with it until it is whole', () => {
    const { sim, w } = field();
    const man = unit(w, 'linesman', 0);
    const [near, far] = [wreck(w, 'tesla_tank', 3), unit(w, 'tesla_tank', 0, 25)];
    far.hp = 500;
    sim.command(0, { t: 'repair', units: [man.id], target: far.id });
    run(sim, 1);
    expect(man.order).toMatchObject({ k: 'repair', target: far.id });
    sim.command(0, { t: 'move', units: [far.id], x: far.x + 3 * TILE, y: far.y + 3 * TILE });
    expect(until(sim, () => far.hp > 500, 30 * T)).toBeGreaterThan(0);
    expect(mended(near)).toBe(0);
    expect(until(sim, () => far.hp === far.maxHp, 20 * T)).toBeGreaterThan(0);
    run(sim, 2);
    expect(man.order).toBeNull();
    // Nobody else can, and there's nothing to be done for one that is whole: they go on with what they were told before.
    const trooper = unit(w, 'arc_trooper', 0);
    sim.command(0, { t: 'move', units: [man.id, trooper.id], x: FX * TILE, y: (FY + 20) * TILE });
    run(sim, 2);
    sim.command(0, { t: 'repair', units: [trooper.id], target: near.id });
    sim.command(0, { t: 'repair', units: [man.id], target: far.id });
    run(sim, 1);
    expect([man, trooper].map((u) => u.order?.k)).toEqual(['move', 'move']);
  });

  it('on an attack-move it stops for whoever is hurt on the way, on a move it doesn\'t', () => {
    for (const attackMove of [true, false]) {
      const { sim, w } = field();
      const man = unit(w, 'linesman', 0);
      const tank = wreck(w, 'tesla_tank', 6, 3);
      tank.maxHp = 1045;
      sim.command(0, { t: 'move', units: [man.id], x: (FX + 16) * TILE, y: FY * TILE, attackMove });
      run(sim, 20 * T);
      expect(mended(tank)).toBe(attackMove ? 45 : 0);
      expect(at(man)[0]).toBeGreaterThan(15);
    }
  });

  it('whoever watches sees what is being mended', () => {
    const { sim, w } = field();
    const man = unit(w, 'linesman', 0, 0);
    const tank = wreck(w, 'tesla_tank', 1.5);
    run(sim, T);
    const v = buildView(w, 0);
    expect(v.units.find((u) => u.id === tank.id)!.flags & UF.MENDING).toBeTruthy();
    expect(v.units.find((u) => u.id === man.id)!.beam).toBe(tank.id);
  });
});

describe('Coil Rover', () => {
  it('Guardians can go as far as 8 tiles from where it is parked', () => {
    const { sim, w } = field();
    const rover = unit(w, 'coil_rover', 0);
    run(sim, T);
    const held = (dx: number) => {
      const g = unit(w, 'spark_drone', 0, dx, 0);
      run(sim, 6);
      return !hasStatus(g, 'tether_lost');
    };
    expect([held(7.9), held(-9)]).toEqual([true, false]);
    // One that is sent farther stays at its edge.
    const g = unit(w, 'spark_drone', 0, 3);
    sim.command(0, { t: 'move', units: [g.id], x: rover.x + 20 * TILE, y: rover.y });
    run(sim, 8 * T);
    expect(at(g)[0]).toBeGreaterThan(6);
    expect(at(g)[0]).toBeLessThan(8);
  });
});

describe('Arclight', () => {
  const FRIENDS = ['arc_trooper', 'coil_rover', 'tesla_tank', 'stormcrow', 'arc_trooper', 'warden_mech', 'spark_drone'];
  /** What a shot of it takes off an aircraft with these around it. */
  const beside = (...more: ((w: World) => void)[]) => {
    const { sim, w } = field([VOLT, PLAIN, VOLT]);
    const lamp = unit(w, 'arclight', 0);
    for (const add of more) add(w);
    see(w);
    return shot(sim, lamp, dummy(w, 'gunship', 7));
  };
  /** One of P0's (or another's) that stands 2 tiles from it, or wherever. */
  const near = (def: string, i = 0, tiles = 2, pid = 0) => (w: World) => {
    const p = [[0, -1], [0, 1], [-1, 0], [-0.7, 0.7], [-0.7, -0.7], [0.7, 0.7], [0.7, -0.7]][i]!;
    return dummy(w, def, p[0]! * tiles, p[1]! * tiles, pid);
  };

  it('is on wheels, as fast as a Tesla Tank, and there before the first Gunship', () => {
    expect(unitDef('arclight')).toMatchObject({ faction: VOLT, archetype: 'aa_veh', tier: 1, cost: { cash: 700 }, producedAt: 'war_factory', armor: 'light', move: 'wheeled', supply: 2, hp: 320, speed: unitDef('tesla_tank').speed });
    expect(unitDef('gunship').tier).toBe(2);
  });

  it('shoots at aircraft only, from farther away than a Gunship can answer', () => {
    const { sim, w } = field();
    const lamp = unit(w, 'arclight', 0);
    const ship = dummy(w, 'gunship', 8.9);
    const buggy = dummy(w, 'gun_buggy', 3);
    see(w);
    run(sim, 2 * T);
    expect(lamp.targetId).toBe(ship.id);
    expect([ship, buggy].map((u) => lost(u) > 0)).toEqual([true, false]);
    expect(unitDef('gunship').weapons[0]!.range).toBeLessThan(8);
    expect(unitDef('arclight').vision).toBeGreaterThan(unitDef('arclight').weapons[0]!.range);
  });

  it('its lightning jumps on to two more aircraft, a quarter weaker each time, and to nobody on the ground', () => {
    const { sim, w } = field();
    const row = [4, 6, 8, 10].map((x) => dummy(w, 'gunship', x));
    const man = dummy(w, 'rifleman', 5);
    expect(shot(sim, unit(w, 'arclight', 0), row[0]!)).toBe(19);
    expect(row.map(lost)).toEqual([19, 14, 10, 0]);
    expect(lost(man)).toBe(0);
  });

  it('every other electric unit within 3 tiles makes it a fifth stronger, twice as strong at most', () => {
    const alone = beside();
    const by = (n: number) => beside(...FRIENDS.slice(0, n).map((def, i) => near(def, i))) / alone;
    expect([1, 2, 3, 4, 5, 7].map((n) => Number(by(n).toFixed(1)))).toEqual([1.2, 1.4, 1.6, 1.8, 2, 2]);
  });

  it.each<[string, (w: World) => unknown]>([
    ['another Arclight', near('arclight')],
    ['a Linesman, who has no gun', near('linesman')],
    ['a Thunder Walker: its cannon is none of that kind', near('thunder_walker')],
    ["an ally's", (w) => ((w.players[2]!.team = 0), near('arc_trooper', 0, 2, 2)(w))],
    ["an enemy's", near('arc_trooper', 0, 2, 2)],
    ['one that is farther away', near('arc_trooper', 0, 3.3)],
    ['one that is aboard something', (w) => void ((near('arc_trooper')(w) as Unit).inside = 9999)],
    ['one under an EMP', (w) => applyStatus(w, near('coil_rover')(w), 'emp', 1, 100, 0)],
    ['one whose battery is empty', (w) => applyStatus(w, near('coil_rover')(w), 'drained', 1, 100, 50)],
  ])('%s adds nothing', (_, add) => {
    expect(beside(add as never)).toBe(beside());
  });
});

describe('Tesla Tank', () => {
  it('its lightning jumps on to two more', () => {
    const { sim, w } = field();
    const row = [5, 7, 9, 11].map((x) => dummy(w, 'gun_buggy', x));
    shot(sim, unit(w, 'tesla_tank', 0), row[0]!);
    expect(row.map((u) => lost(u) > 0)).toEqual([true, true, true, false]);
  });

  it('Ground Out: reaches half as far again once it has set itself up', () => {
    const { sim, w } = field();
    const tank = unit(w, 'tesla_tank', 0);
    const reach = () => weaponRangeSub(w, tank, unitDef('tesla_tank').weapons[0]!) / TILE;
    expect(reach()).toBe(6);
    deploy(w, tank, true);
    run(sim, 2);
    expect([isSetUp(tank), reach()]).toEqual([false, 6]);
    run(sim, 1 * T);
    expect([isSetUp(tank), reach()]).toEqual([true, 9]);
    const foe = dummy(w, 'gun_buggy', 8.8);
    run(sim, 3 * T);
    expect(lost(foe)).toBeGreaterThan(0);
    deploy(w, tank, false);
    run(sim, 2);
    expect(reach()).toBe(6);
  });
});

describe('Stormcrow', () => {
  it('hits all enemies on the ground within 3 tiles at once: no buildings, no aircraft, nobody of its own', () => {
    const { sim, w } = field();
    const crow = unit(w, 'stormcrow', 0);
    crow.fx.scripted = true;
    const [a, b, c, far, up, own] = [dummy(w, 'gun_buggy', 1), dummy(w, 'gun_buggy', -2.8), dummy(w, 'rifleman', 0, 2), dummy(w, 'gun_buggy', 0, -3.3), dummy(w, 'skylifter', 0.5, 0.5), dummy(w, 'gun_buggy', 1, 1, 0)];
    const hut = placeBuilt(w, 'depot', 1, FX - 1, FY - 1);
    see(w);
    crow.targetId = a.id;
    const bolts = collect(sim, 30, (e) => e.t === 'fx' && e.id === 'stormcloud');
    expect([a, b, c].map((u) => lost(u) > 0)).toEqual([true, true, true]);
    expect(lost(a)).toBe(lost(b));
    expect([far, up, own, hut].map(lost)).toEqual([0, 0, 0, 0]);
    // A bolt for each of them, from where it hangs.
    const first = bolts.filter((e) => (e as unknown as { tick?: number }).tick === (bolts[0] as unknown as { tick?: number }).tick);
    expect(new Set(first.map((e) => (e as { x2?: number }).x2))).toEqual(new Set([a.x, b.x, c.x]));
  });

  it('flies over whoever it is after; it can\'t attack a building, but it goes along with those who do', () => {
    const { sim, w } = field();
    const crow = unit(w, 'stormcrow', 0, -8);
    const foe = dummy(w, 'gun_buggy', 2);
    const hut = placeBuilt(w, 'depot', 1, FX + 6, FY - 1);
    see(w);
    sim.command(0, { t: 'attack', units: [crow.id], target: foe.id });
    run(sim, 8 * T);
    expect(lost(foe)).toBeGreaterThan(0);
    expect(apart(crow, foe)).toBeLessThanOrEqual(3);
    crow.order = null;
    expect(buildView(w, 0).structures.some((s) => s.id === hut.id)).toBe(true);
    const lancer = unit(w, 'arc_trooper', 0, 1, 3);
    sim.command(0, { t: 'attack', units: [crow.id], target: hut.id });
    run(sim, 1);
    expect(crow.order).toBeNull();
    sim.command(0, { t: 'attack', units: [crow.id, lancer.id], target: hut.id });
    run(sim, 1);
    expect([crow, lancer].map((u) => u.order?.k)).toEqual(['attack', 'attack']);
  });
});

describe('Thunder Walker', () => {
  const scene = () => {
    const { sim, w } = field();
    const walker = unit(w, 'thunder_walker', 0);
    return { sim, w, walker };
  };

  it('its shot goes through everything in a line, not only what it is aimed at', () => {
    const { sim, w, walker } = scene();
    const [near, far, beside] = [dummy(w, 'gun_buggy', 4), dummy(w, 'gun_buggy', 7), dummy(w, 'gun_buggy', 5, 2)];
    shot(sim, walker, near);
    expect([near, far, beside].map((u) => lost(u) > 0)).toEqual([true, true, false]);
  });

  it('hits 1% harder for every 10 PU/s that nobody on the Main Grid needs, 60% at most', () => {
    const { sim, w, walker } = scene();
    const target = dummy(w, 'gun_buggy', 5);
    // Without any surplus: 10 PU/s from the Core, five times as much wanted. That takes nothing off it.
    for (let i = 0; i < 5; i++) wire(w, placeBuilt(w, 'locator_array', 0, 30 + 4 * i, 30));
    run(sim, 2);
    const spare = () => {
      const g = mainGridPower(w, 0);
      return (g.gen - g.demand) / 1000;
    };
    expect(spare()).toBe(-30);
    const plain = shot(sim, walker, target);
    expect(plain).toBe(176); // 110 a second, one shot in two, 80% of it to light armor
    let taps = 0;
    const tap = () => wire(w, placeBuilt(w, 'geothermal_tap', 0, 30 + 4 * taps++, 40));
    for (let i = 0; i < 3; i++) tap();
    run(sim, 2);
    expect(spare()).toBe(150);
    expect(shot(sim, walker, target) / plain).toBeCloseTo(1.15, 2);
    for (let i = 0; i < 10; i++) tap();
    run(sim, 2);
    expect(spare()).toBe(750);
    expect(shot(sim, walker, target) / plain).toBeCloseTo(1.6, 2);
  });
});
