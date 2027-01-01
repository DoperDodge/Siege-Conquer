// BULWARK's units (§15.6): Shieldwall Trooper, Mortar Team, Sapper, Rampart Walker, Siege Crawler, Bastion Colossus and the
// Gyro Observer, and the Rook (D-FAC-42).
import { describe, expect, it } from 'vitest';
import { COMMON_ROSTER, GENERIC_ROSTER, GUARDIAN_ROSTER, allStructureDefs, factionUnitId, ownRoster, rosterFor, unitDef } from '../../data/registry';
import { T } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { ARCHETYPES, type ArchetypeId } from '../../data/units';
import { weaponDps } from '../../data/weapons';
import { TICK_RATE } from '../../math/fixed';
import { polar } from '../../math/trig';
import { buildView } from '../../net/view';
import { hasAbilityHandler } from '../abilities';
import { damageArea } from '../damage';
import { placeBuilt } from '../systems/construction';
import type { Unit } from '../types';
import { teamSeesUnit } from '../vision/query';
import { removeStructure } from '../world';
import { PLAIN, collect, rich, run, see, testSim, wire } from './helpers';
import { FX, FY, TILE, at, dummy, openField as field, shot, unit, until } from './plunder_helpers';

const BULWARK: FactionId = 'bulwark';

describe('the garrison', () => {
  it('is the seven of the plan, in their factories, at their prices, and the Rook', () => {
    const TABLE: [string, string, number, number, string, string][] = [
      ['shieldwall', 'light_inf', 1, 140, 'barracks', 'foot'],
      ['mortar_team', 'special_inf', 1, 300, 'barracks', 'foot'],
      ['sapper', 'special_inf', 2, 450, 'barracks', 'foot'],
      ['rampart_walker', 'main', 2, 1100, 'war_factory', 'tracked'],
      ['siege_crawler', 'artillery', 2, 1300, 'war_factory', 'tracked'],
      ['bastion_colossus', 't3', 3, 3800, 'war_factory', 'tracked'],
      ['gyro_observer', 'scout_air', 1, 400, 'airpad', 'air'],
    ];
    expect(ownRoster(BULWARK)).toEqual(['shieldwall', 'mortar_team', 'sapper', 'rook', 'rampart_walker', 'siege_crawler', 'bastion_colossus', 'gyro_observer']);
    for (const [id, archetype, tier, cash, producedAt, move] of TABLE) {
      const d = unitDef(id);
      expect(d, id).toMatchObject({ faction: 'bulwark', archetype, tier, cost: { cash }, producedAt, move });
      expect(d.desc, id).toBeTruthy();
      for (const a of d.abilities) expect(a.id === 'deploy' ? !!d.deploy : hasAbilityHandler(a.id), `${id} ${a.id}`).toBe(true);
      // Whatever the plan doesn't say about it is what its archetype has; nobody else has anything like the Observer.
      const base = ARCHETYPES[archetype as ArchetypeId];
      if (!base) continue;
      expect([d.armor, d.hp, d.vision, d.supply, d.buildTimeSec], id).toEqual([base.armor, base.hp, base.vision, base.supply, base.build]);
      if (id !== 'siege_crawler') expect(d.speed, id).toBe(base.speed);
    }
  });

  it('takes the place of the common army; Engineers, Harvesters and the like stay', () => {
    const roster = rosterFor(BULWARK);
    for (const id of GENERIC_ROSTER) expect(roster, id).not.toContain(id);
    for (const id of [...COMMON_ROSTER, ...GUARDIAN_ROSTER]) expect(roster, id).toContain(id);
    expect(['rifleman', 'battle_tank', 'artillery_truck', 'titan_walker'].map((id) => factionUnitId(BULWARK, id))).toEqual(['shieldwall', 'rampart_walker', 'siege_crawler', 'bastion_colossus']);
    expect(rosterFor(PLAIN)).not.toContain('shieldwall');
  });

  it('can be picked from the build list, each with a letter of its own', () => {
    const { w } = field([BULWARK, PLAIN]);
    const mine = buildView(w, 0).you.buildables.filter((b) => ownRoster(BULWARK).includes(b.id));
    expect(mine).toHaveLength(8);
    for (const b of mine) expect(b.hotkey, b.id).toBe(unitDef(b.id).hotkey);
  });
});

describe('Rook', () => {
  it('is on tracks, as fast as a Rampart Walker, and there before the first Gunship', () => {
    const base = ARCHETYPES.aa_veh;
    const d = unitDef('rook');
    expect(d).toMatchObject({ faction: 'bulwark', archetype: 'aa_veh', tier: 1, cost: { cash: 600 }, producedAt: 'war_factory', move: 'tracked', speed: unitDef('rampart_walker').speed });
    expect([d.armor, d.hp, d.vision, d.supply, d.buildTimeSec, weaponDps(d.weapons[0]!), d.weapons[0]!.range]).toEqual([base.armor, base.hp, base.vision, base.supply, base.build, base.dps, base.range]);
    expect(unitDef('gunship').tier).toBe(2);
  });

  it('shoots at aircraft only, from farther away than a Gunship can answer; its flak hits whoever is close by as well', () => {
    const { sim, w } = field([BULWARK, PLAIN]);
    const rook = unit(w, 'rook', 0);
    const [ship, close, off, buggy] = [dummy(w, 'gunship', 7.9), dummy(w, 'gunship', 7.9, 0.8), dummy(w, 'gunship', 7.9, 2.5), dummy(w, 'gun_buggy', 7, 0.2)];
    see(w);
    run(sim, 2 * TICK_RATE);
    expect(rook.targetId).toBe(ship.id);
    expect([ship, close, off, buggy].map((u) => u.hp < u.maxHp)).toEqual([true, true, false, false]);
    expect(unitDef('gunship').weapons[0]!.range).toBeLessThan(unitDef('rook').weapons[0]!.range);
  });

  it('its flak bursts in the air, a Flak Array\'s too; a shell that hits the ground goes up there', () => {
    const { sim, w } = field([BULWARK, PLAIN]);
    const bursts = (by: Unit, at: Unit) => {
      by.fx.scripted = true;
      by.targetId = at.id;
      see(w);
      const ids = collect(sim, 30, (e) => e.t === 'fx' && (e.id === 'boom' || e.id === 'air_burst')) as { id: string; x: number; y: number; r: number; owner: number }[];
      by.targetId = 0;
      run(sim, 20);
      return ids[0];
    };
    const [ship, man] = [dummy(w, 'gunship', 6), dummy(w, 'rifleman', 0, 8)];
    expect(bursts(unit(w, 'rook', 0), ship)).toMatchObject({ id: 'air_burst', x: ship.x, y: ship.y, r: TILE, owner: 0 });
    expect(bursts(unit(w, 'titan_walker', 0, 0, 2), man)).toMatchObject({ id: 'boom', x: man.x, y: man.y });
    const array = wire(w, placeBuilt(w, 'flak_array', 0, FX + 2, FY + 2));
    wire(w, placeBuilt(w, 'geothermal_tap', 0, 30, 30));
    see(w);
    expect(collect(sim, 40, (e) => e.t === 'fx' && e.id === 'air_burst')[0]).toMatchObject({ owner: 0 });
    expect(array.hp).toBeGreaterThan(0);
  });
});

describe('Shieldwall Trooper', () => {
  /** What a shot takes off a trooper (or another), fired from this far off the way it looks. */
  const from = (by: string, off: number, target = 'shieldwall') => {
    const { sim, w } = field();
    const t = dummy(w, target, 0);
    t.facing = 200;
    const p = polar(200 + off, 4.5 * TILE);
    return shot(sim, unit(w, by, 0, p.x / TILE, p.y / TILE), t);
  };

  it('takes 60% less from the front third, all of it from the sides and from behind', () => {
    // Bullets that hit at once, a rocket that flies there, a shell with a blast.
    for (const by of ['rifleman', 'rocket_trooper', 'titan_walker']) {
      const full = from(by, 0, 'rifleman');
      for (const off of [0, 160, -160]) expect(from(by, off), `${by} ${off}`).toBe(Math.floor(full * 0.4));
      for (const off of [180, -180, 256, 512]) expect(from(by, off), `${by} ${off}`).toBe(full);
    }
  });

  it('has nothing over its head: shells that fall on it get past, wherever they were fired', () => {
    for (const off of [0, 512]) expect(from('artillery_truck', off), `${off}`).toBe(from('artillery_truck', off, 'rifleman'));
  });

  it('is hit by a blast from where that goes off', () => {
    const { w } = field();
    const t = dummy(w, 'shieldwall', 0);
    t.facing = 0;
    see(w);
    /** What a blast this many tiles ahead takes off it. */
    const blast = (ahead: number, trueDamage = false) => {
      const hp = t.hp;
      damageArea(w, t.x + ahead * TILE, t.y, 3 * TILE, 1000, { type: 'explosive', attackerOwner: 0, trueDamage });
      return hp - t.hp;
    };
    expect([blast(2), blast(0.6)]).toEqual([160, 160]);
    // From behind, or so close that there's no telling from where.
    expect([blast(-2), blast(-0.6), blast(0), blast(0.4)]).toEqual([400, 400, 400, 400]);
    // Where no armor helps, no shield does.
    expect(blast(2, true)).toBe(1000);
  });

  it('is hit by a spark from whomever that jumps off', () => {
    /** What the second link of a chain takes off a trooper that looks this way: the first is right north of it, the coil far to the west. */
    const jump = (facing: number, def = 'shieldwall') => {
      const { sim, w } = field();
      wire(w, placeBuilt(w, 'arc_coil', 0, FX, FY));
      const first = dummy(w, 'rifleman', 6, 1);
      const t = dummy(w, def, 6, 3.5);
      t.facing = facing;
      see(w);
      expect(until(sim, () => t.hp < t.maxHp, 20)).toBeGreaterThan(0);
      expect(first.hp).toBeLessThan(first.maxHp);
      return t.maxHp - t.hp;
    };
    const full = jump(768, 'rifleman');
    const [north, west] = [768, 512];
    expect(jump(north + 85)).toBe(Math.floor(full * 0.4)); // (30° off the one, 91° off the other)
    expect(jump(west - 60)).toBe(full);
  });

  it('is hit by a beam that goes through others from where that was fired', () => {
    const pierced = (facing: number) => {
      const { sim, w } = field();
      wire(w, placeBuilt(w, 'geothermal_tap', 0, FX, FY + 6));
      wire(w, placeBuilt(w, 'railgun', 0, FX, FY));
      dummy(w, 'rifleman', 8, 1.5);
      const t = dummy(w, 'shieldwall', 11, 1.5);
      t.facing = facing;
      see(w);
      expect(until(sim, () => t.hp < t.maxHp, 200)).toBeGreaterThan(0);
      return t.maxHp - t.hp;
    };
    const full = pierced(0);
    expect(full).toBe(720);
    expect(pierced(512)).toBe(full * 0.4);
  });
});

describe('Mortar Team', () => {
  /** A team in the middle of the field that fires at whatever it is told to. */
  const post = () => {
    const { sim, w } = field();
    const team = unit(w, 'mortar_team', 0);
    team.fx.scripted = true;
    /** Does it hit that within 4 s? */
    const hits = (t: Unit) => {
      see(w);
      team.targetId = t.id;
      team.cooldowns.fill(0);
      const hp = t.hp;
      return until(sim, () => t.hp < hp, 80) > 0;
    };
    return { sim, w, team, hits };
  };

  it('does 10 damage a second: for its price that is what artillery does', () => {
    const { weapons, cost } = unitDef('mortar_team');
    expect(weaponDps(weapons[0]!)).toBe(10);
    expect(10 / cost.cash!).toBeCloseTo(ARCHETYPES.artillery.dps / ARCHETYPES.artillery.cost, 2);
  });

  it('reaches 12 tiles, not closer than 3', () => {
    const { w, hits } = post();
    unit(w, 'scout_bike', 0, 6).fx.scripted = true;
    expect([2.8, 3.2, 11.8, 12.4].map((x) => hits(dummy(w, 'battle_tank', x)))).toEqual([false, true, true, false]);
  });

  it('needs somebody to see for it: it reaches further than it sees', () => {
    const { w, hits } = post();
    const tank = dummy(w, 'battle_tank', 10);
    expect(hits(tank)).toBe(false);
    unit(w, 'scout_bike', 0, 0, 3).fx.scripted = true;
    expect(hits(tank)).toBe(true);
  });

  it('drops shells: over walls, on everything within a tile, and not on whoever has moved on', () => {
    const { sim, w, hits } = post();
    const [tank, next, far] = [6, 6.8, 7.4].map((x) => dummy(w, 'battle_tank', x));
    expect(hits(tank)).toBe(true);
    expect(next.hp).toBeLessThan(next.maxHp);
    expect(far.hp).toBe(far.maxHp);
    // The shell is in the air when its target drives off.
    const buggy = dummy(w, 'gun_buggy', 0, 7);
    see(w);
    const team = [...w.units.values()].find((u) => u.def === 'mortar_team')!;
    team.targetId = buggy.id;
    team.cooldowns.fill(0);
    expect(until(sim, () => w.projectiles.length > 0, 5)).toBeGreaterThan(0);
    buggy.x += 3 * TILE;
    team.targetId = 0;
    expect(until(sim, () => !w.projectiles.length, 60)).toBeGreaterThan(0);
    expect(buggy.hp).toBe(buggy.maxHp);
  });
});

describe('Sapper', () => {
  /** A Sapper in the middle of the field. Whoever it works for is rich. */
  const crew = (faction = PLAIN) => {
    const { sim, w } = field([faction, PLAIN]);
    rich(w);
    const u = unit(w, 'sapper', 0, 0.5, 0.5);
    /** Told to use this at a spot so far from the middle of the field. */
    const use = (ability: string, dx: number, dy = 0.5) => {
      sim.command(0, { t: 'ability', units: [u.id], ability, x: Math.round((FX + dx) * TILE), y: Math.round((FY + dy) * TILE) });
      sim.step();
    };
    const built = (def: string) => [...w.structures.values()].filter((s) => s.def === def).map((s) => [s.tx - FX, s.ty - FY]);
    return { sim, w, u, use, built };
  };

  it('throws charges that do three times the harm to walls and gates', () => {
    const { sim, w, u } = crew();
    const hit = (def: string) => shot(sim, u, placeBuilt(w, def, 1, FX + 3, FY - 2));
    const near = (def: string) => shot(sim, u, dummy(w, def, 3, 2));
    expect([near('battle_tank'), near('rifleman')]).toEqual([54, 18]);
    expect(hit('refinery')).toBe(36);
    for (const s of [...w.structures.values()]) if (s.def === 'refinery') removeStructure(w, s);
    expect(hit('copper_wall')).toBe(81);
    expect(shot(sim, u, placeBuilt(w, 'gate', 1, FX + 3, FY - 3))).toBe(81);
  });

  it('puts up 3 Copper Walls or Tank Traps in a row across the way from it to the spot', () => {
    for (const [ability, def] of [['field_wall', 'copper_wall'], ['field_traps', 'tank_trap']] as const) {
      const { use, built } = crew();
      use(ability, 2.3);
      expect(built(def), ability).toEqual([[2, 0], [2, -1], [2, 1]]);
    }
  });

  it('walks up to it first; the row lies the way it did when it was told to', () => {
    const { sim, w, u, use, built } = crew();
    // The only way to the spot leads round and in from the north.
    for (let y = -4; y <= 3; y++) for (let x = 4; x <= 8; x++) if (x === 4 || x === 8 || y === 3) w.map.terrain[(FY + y) * w.map.width + FX + x] = T.Cliff;
    w.map.version++;
    use('field_wall', 6.5);
    expect(built('copper_wall')).toEqual([]);
    expect(until(sim, () => built('copper_wall').length > 0, 20 * TICK_RATE)).toBeGreaterThan(0);
    expect(at(u)[1]).toBeLessThan(-1);
    expect(built('copper_wall')).toEqual([[6, 0], [6, -1], [6, 1]]);
  });

  it('leaves the next spot to the closest of those who aren\'t on the way to one already', () => {
    const { sim, w, u, built } = crew();
    const three = [u, unit(w, 'sapper', 0, 0.5, 2.5), unit(w, 'sapper', 0, -6, 2.5)];
    for (const dy of [-1.5, 1.5]) sim.command(0, { t: 'ability', units: three.map((s) => s.id), ability: 'field_wall', x: (FX + 7) * TILE + 100, y: Math.round((FY + dy) * TILE) });
    run(sim, 8 * TICK_RATE);
    expect(built('copper_wall').length).toBe(6);
    expect(three.map((s) => 'field_wall' in s.abilityReady)).toEqual([true, true, false]);
  });

  it('needs 6 s before the next row, the walls and the traps each for themselves', () => {
    const { sim, w, use, built } = crew();
    use('field_wall', 1.5);
    const first = w.tick;
    use('field_wall', 0.5, 2.4);
    use('field_traps', -1.4);
    expect([built('copper_wall').length, built('tank_trap').length]).toEqual([3, 3]);
    while (w.tick < first + 6 * TICK_RATE - 2) sim.step();
    use('field_wall', 0.5, 2.4);
    expect(built('copper_wall').length).toBe(3);
    use('field_wall', 0.5, 2.4);
    expect(built('copper_wall').length).toBe(6);
    // (The traps came two ticks after the walls.)
    use('field_traps', 0.5, -1.4);
    expect(built('tank_trap').length).toBe(3);
    use('field_traps', 0.5, -1.4);
    expect(built('tank_trap').length).toBe(6);
  });

  it('is ready at once when there was nothing it could put up', () => {
    const { w, u, use, built } = crew();
    placeBuilt(w, 'refinery', 1, FX + 1, FY - 1);
    use('field_wall', 2.3);
    expect([built('copper_wall'), u.abilityReady]).toEqual([[], {}]);
  });

  it('carries two mines, and gets one after the other back in 30 s each', () => {
    const { sim, w, u, use, built } = crew();
    const mines = () => built('landmine').length;
    const spot = () => use('field_mine', 1.5 - mines(), 1.5);
    spot();
    const first = w.tick;
    run(sim, 5 * TICK_RATE);
    for (let i = 0; i < 3; i++) spot();
    expect(mines()).toBe(2);
    expect(buildView(w, 0).you.abilityReady[u.id].field_mine).toBe(first + 60 * TICK_RATE);
    // Half a minute after the first, not after the second.
    while (w.tick < first + 30 * TICK_RATE - 2) sim.step();
    spot();
    expect(mines()).toBe(2);
    spot();
    expect(mines()).toBe(3);
    spot();
    expect(mines()).toBe(3);
  });

  it('puts up what its faction builds, at its prices', () => {
    const { w, use, built } = crew(BULWARK);
    const { copper } = w.players[0].materials;
    use('field_wall', 2.3);
    expect(built('bastion_copper_wall').length).toBe(3);
    expect(copper - w.players[0].materials.copper).toBe(3 * 4500);
  });
});

describe('Siege Crawler', () => {
  it('outranges every turret but the Railgun, which reaches as far', () => {
    const range = unitDef('siege_crawler').weapons[0].range;
    expect(range).toBe(20);
    expect(allStructureDefs().filter((d) => d.turret && d.turret.range >= range).map((d) => d.id)).toEqual(['railgun']);
  });

  it('crawls: 0.9 tiles a second in Bulwark\'s hands', () => {
    const w = testSim({ factions: [BULWARK, PLAIN] }).world;
    expect((unit(w, 'siege_crawler', 0).speed * TICK_RATE) / TILE).toBeCloseTo(0.9, 1);
  });
});

describe('Gyro Observer', () => {
  it('sees from the air what nobody on the ground sees, and carries no gun, like everything Bulwark flies', () => {
    const { w } = field();
    placeBuilt(w, 'bastion_large_steel_wall', 1, FX + 3, FY - 1);
    const hidden = dummy(w, 'rifleman', 8);
    unit(w, 'shieldwall', 0);
    see(w);
    expect(teamSeesUnit(w, 0, hidden, PLAIN)).toBe(false);
    unit(w, 'gyro_observer', 0, 0, 5);
    see(w);
    expect(teamSeesUnit(w, 0, hidden, PLAIN)).toBe(true);
    const flying = rosterFor(BULWARK).map(unitDef).filter((d) => d.producedAt === 'airpad');
    expect(flying.map((d) => d.id)).toEqual(['skylifter', 'gyro_observer']);
    for (const d of flying) expect(d.weapons, d.id).toEqual([]);
  });

  it('is no answer to "a Strike Jet": Bulwark has none', () => {
    expect(factionUnitId(BULWARK, 'strike_jet')).toBe('strike_jet');
    expect(rosterFor(BULWARK)).not.toContain('strike_jet');
  });
});
