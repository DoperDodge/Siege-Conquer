import { describe, expect, it } from 'vitest';
import { DEFENSES, HEAL_HP_COUNTED } from '../../data/constants';
import { allStructureDefs, structureDef } from '../../data/registry';
import { T } from '../../data/terrain';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { damageEntity } from '../damage';
import { applyStatus, canAct, hasStatus, statusSpeedPct, statusStacks } from '../status';
import { placeBuilt } from '../systems/construction';
import { findTarget, inWeaponRange, weaponRangeSub, weaponsOf } from '../targeting';
import type { SimEvent, Unit, World } from '../types';
import { addStructure, spawnUnit } from '../world';
import { benchCommander, collect, placeUnit, player, rich, run, see, testSim, weaponsFree, wire } from './helpers';

/** An open field far from both cores (P0 core at 60,60; P1 at 190,190). */
const FX = 120;
const FY = 120;

function unitAt(w: World, def: string, owner: number, tx: number, ty: number): Unit {
  const u = spawnUnit(w, def, owner, 0, 0);
  placeUnit(u, tx, ty);
  u.fx.scripted = true; // these tests aim by hand: keep behavior's acquisition and chasing out of the way
  return u;
}

function setup() {
  const sim = testSim();
  const w = sim.world;
  weaponsFree(w);
  return { sim, w };
}

const shots = (id: string) => (ev: SimEvent) => ev.t === 'fx' && ev.id === id;

describe('combat: unit weapons (§11.4–§11.5)', () => {
  it('a rifleman kills an enemy rifleman with 5-damage shots every 10 ticks, and the killer is paid 20%', () => {
    const { sim, w } = setup();
    const a = unitAt(w, 'rifleman', 0, FX, FY);
    const b = unitAt(w, 'rifleman', 1, FX + 3, FY);
    see(w);
    a.targetId = b.id;
    const cash0 = player(sim, 0).cash;
    run(sim, 190); // shots on ticks 1, 11, ..., 181 → 19 × 5
    expect(b.hp).toBe(5);
    expect(a.lastFiredTick).toBe(w.tick - 9);
    run(sim, 1);
    expect(w.units.has(b.id)).toBe(false);
    expect(player(sim, 0).cash - cash0).toBe(191 * 150 + 20 * MILLI);
    expect(player(sim, 0).stats.kills).toBe(1);
    expect(player(sim, 1).stats.unitsLost).toBe(1);
    expect(a.kills).toBe(1);
    run(sim, 1);
    expect(a.targetId).toBe(0); // dropped once the target is gone
  });

  it('nobody can hurt enemies during grace', () => {
    const sim = testSim();
    const w = sim.world;
    const a = unitAt(w, 'rifleman', 0, FX, FY);
    const b = unitAt(w, 'rifleman', 1, FX + 3, FY);
    see(w);
    a.targetId = b.id;
    run(sim, 40);
    expect(b.hp).toBe(100);
    expect(a.targetId).toBe(0); // invalid targets are dropped
  });

  it('Heroic rank: +30% damage and +1 range', () => {
    const { sim, w } = setup();
    const a = unitAt(w, 'rifleman', 0, FX, FY);
    const b = unitAt(w, 'rifleman', 1, FX + 6, FY); // 6 tiles: out of a rookie's range 5
    see(w);
    a.targetId = b.id;
    run(sim, 1);
    expect(b.hp).toBe(100);
    a.rank = 3;
    run(sim, 1);
    expect(b.hp).toBe(100 - 6); // floor(5 × 1.3)
  });

  it('only targetsAir weapons can shoot aircraft', () => {
    const { sim, w } = setup();
    const jet = unitAt(w, 'strike_jet', 1, FX + 3, FY);
    const rifle = unitAt(w, 'rifleman', 0, FX, FY);
    const rocket = unitAt(w, 'rocket_trooper', 0, FX, FY + 1);
    see(w);
    rifle.targetId = jet.id;
    rocket.targetId = jet.id;
    run(sim, 30);
    expect(rifle.lastFiredTick).toBeLessThan(0);
    expect(rocket.lastFiredTick).toBeGreaterThan(0);
    expect(jet.hp).toBeLessThan(jet.maxHp);
  });

  it('artillery respects min range, lobs an arcing shell and splashes enemies (not friends) with falloff', () => {
    const { sim, w } = setup();
    const art = unitAt(w, 'artillery_truck', 0, FX, FY);
    const near = unitAt(w, 'rifleman', 1, FX + 3, FY + 6); // inside min range 4 of nothing: off to the side
    const a = unitAt(w, 'rifleman', 1, FX + 8, FY);
    const b = unitAt(w, 'rifleman', 1, FX + 9, FY);
    const friend = unitAt(w, 'rifleman', 0, FX + 8, FY + 1);
    const tooClose = unitAt(w, 'rifleman', 1, FX + 2, FY);
    see(w);
    art.targetId = tooClose.id;
    run(sim, 5);
    expect(w.projectiles.length).toBe(0);
    art.targetId = a.id;
    run(sim, 1);
    expect(w.projectiles.length).toBe(1);
    const shell = w.projectiles[0];
    expect(shell.arc).toBe(true);
    expect(shell.ttl).toBe(15); // 8 tiles at 10 t/s → 16 ticks, one already flown
    run(sim, 15);
    expect(w.projectiles.length).toBe(0);
    expect(a.hp).toBe(100 - 96); // 120 kinetic × 0.8 at the center
    expect(b.hp).toBeLessThan(100);
    expect(b.hp).toBeGreaterThan(a.hp);
    expect(friend.hp).toBe(100);
    expect(near.hp).toBe(100);
  });

  it('homing projectiles follow a moving target', () => {
    const { sim, w } = setup();
    const tank = unitAt(w, 'battle_tank', 0, FX, FY);
    const bike = unitAt(w, 'gun_buggy', 1, FX + 5, FY);
    see(w);
    tank.targetId = bike.id;
    run(sim, 1);
    expect(w.projectiles.length).toBe(1);
    tank.targetId = 0;
    bike.y += SUB_PER_TILE; // dodge sideways
    run(sim, 8);
    expect(w.projectiles.length).toBe(0);
    expect(bike.hp).toBeLessThan(bike.maxHp);
  });

  it('force-fire at the ground splashes the point', () => {
    const { sim, w } = setup();
    const art = unitAt(w, 'artillery_truck', 0, FX, FY);
    const victim = unitAt(w, 'rifleman', 1, FX + 8, FY);
    see(w);
    art.fx.groundTarget = { x: victim.x, y: victim.y };
    run(sim, 20);
    expect(victim.hp).toBeLessThan(100);
  });
});

describe('combat: turrets & defenses (§10.2)', () => {
  it('a powered Spark acquires and kills nearby infantry; an unpowered one does nothing', () => {
    const { sim, w } = setup();
    const c = w.structures.get(player(sim).coreId)!;
    const spark = wire(w, placeBuilt(w, 'spark', 0, c.tx + 4, c.ty + 1));
    const dead = placeBuilt(w, 'spark', 0, c.tx - 12, c.ty - 12); // its own Grid: no generation
    const r1 = unitAt(w, 'rifleman', 1, c.tx + 8, c.ty + 1);
    const r2 = unitAt(w, 'rifleman', 1, c.tx - 14, c.ty - 12);
    see(w);
    run(sim, 6);
    expect(spark.targetId).toBe(r1.id);
    run(sim, 200);
    expect(w.units.has(r1.id)).toBe(false);
    expect(dead.targetId).toBe(0);
    expect(r2.hp).toBe(100);
  });

  it('Coolant: +30% fire rate while engaged, drawing 0.5 water/s', () => {
    const count = (coolant: boolean) => {
      const { sim, w } = setup();
      rich(w);
      const c = w.structures.get(player(sim).coreId)!;
      const spark = wire(w, placeBuilt(w, 'spark', 0, c.tx + 4, c.ty + 1));
      spark.coolant = coolant;
      const tank = unitAt(w, 'battle_tank', 1, c.tx + 7, c.ty + 1);
      tank.hp = tank.maxHp = 100_000;
      see(w);
      const water0 = player(sim).materials.water;
      const n = collect(sim, 200, shots('spark_zap')).length;
      return { n, water: water0 - player(sim).materials.water };
    };
    const base = count(false);
    const cool = count(true);
    expect(base.water).toBe(0);
    expect(cool.n).toBeGreaterThanOrEqual(Math.floor(base.n * 1.25));
    expect(cool.water).toBeGreaterThan(190 * DEFENSES.coolantWaterPerTick);
  });

  it('Arc Coil chains to two more enemies with 25% falloff per bounce', () => {
    const { sim, w } = setup();
    const c = w.structures.get(player(sim).coreId)!;
    const coil = wire(w, placeBuilt(w, 'arc_coil', 0, c.tx + 4, c.ty));
    const xs = [c.tx + 8, c.tx + 10, c.tx + 12];
    const rs = xs.map((x) => unitAt(w, 'rifleman', 1, x, c.ty + 1));
    see(w);
    run(sim, 6);
    expect(coil.targetId).toBe(rs[0].id);
    const lost = rs.map((r) => 100 - r.hp);
    expect(lost[0]).toBe(28); // 24 electric × 1.2
    expect(lost[1]).toBe(21); // 18 × 1.2
    expect(lost[2]).toBe(15); // 13 × 1.2
  });

  it('an Arc Coil hits the Battle Tank that shoots at it: both reach 6 tiles', () => {
    const { sim, w } = setup();
    benchCommander(w, 0);
    const c = w.structures.get(player(sim).coreId)!;
    const coil = wire(w, placeBuilt(w, 'arc_coil', 0, c.tx + 6, c.ty));
    const tank = spawnUnit(w, 'battle_tank', 1, 0, 0);
    placeUnit(tank, c.tx + 15, c.ty);
    see(w);
    sim.command(1, { t: 'attack', units: [tank.id], target: coil.id });
    run(sim, 12 * 20);
    expect(coil.hp).toBeLessThan(coil.maxHp);
    expect(tank.hp).toBeLessThan(tank.maxHp);
  });

  it('Railgun charges, then pierces every enemy on the line', () => {
    const { sim, w } = setup();
    const c = w.structures.get(player(sim).coreId)!;
    const rail = wire(w, placeBuilt(w, 'railgun', 0, c.tx + 4, c.ty));
    const y = c.ty + 1;
    const a = unitAt(w, 'battle_tank', 1, c.tx + 12, y);
    const b = unitAt(w, 'battle_tank', 1, c.tx + 16, y);
    const off = unitAt(w, 'battle_tank', 1, c.tx + 14, y + 4);
    see(w);
    const beams = collect(sim, 400, shots('beam'));
    expect(rail.targetId === a.id || rail.targetId === 0 || !w.units.has(a.id)).toBe(true);
    expect(beams.length).toBeGreaterThan(0);
    expect(a.hp).toBeLessThan(a.maxHp);
    expect(b.hp).toBeLessThan(b.maxHp);
    expect(off.hp).toBe(off.maxHp);
  });

  it('Point Defense shoots down incoming shells', () => {
    const { sim, w } = setup();
    const c1 = w.structures.get(player(sim, 1).coreId)!;
    const pd = wire(w, placeBuilt(w, 'point_defense', 1, c1.tx - 3, c1.ty));
    const victim = unitAt(w, 'rifleman', 1, c1.tx - 2, c1.ty + 3);
    const art = unitAt(w, 'artillery_truck', 0, c1.tx - 8, c1.ty + 3); // within its own vision (7)
    see(w);
    art.targetId = victim.id;
    const hits = collect(sim, 120, shots('intercept'));
    expect(hits.length).toBeGreaterThan(0);
    expect(victim.hp).toBe(100);
    expect(pd.hp).toBe(pd.maxHp);
  });

  it('Shield Projector absorbs hits on allies inside it, then breaks and reboots', () => {
    const { sim, w } = setup();
    const c = w.structures.get(player(sim).coreId)!;
    const shield = wire(w, placeBuilt(w, 'shield_projector', 0, c.tx + 4, c.ty));
    const ally = unitAt(w, 'rifleman', 0, c.tx + 8, c.ty + 1);
    const foe = unitAt(w, 'rifleman', 1, c.tx + 12, c.ty + 1);
    see(w);
    foe.targetId = ally.id;
    run(sim, 11); // shots on ticks 1 and 11; the bubble regenerates 2.5 HP per tick in between
    expect(ally.hp).toBe(100);
    expect(shield.shieldHp).toBe(2500 - 5);
    expect(shield.fx.absorbUntil).toBeGreaterThan(w.tick);
    run(sim, 9);
    shield.shieldHp = 1;
    shield.fx.shAcc = 0;
    // Absorbing draws +20 PU/s, so on a T1 Core (10 PU/s) the bubble regenerates at 1/3 speed: no HP this tick.
    const lines = run(sim, 1); // a 5-damage shot: 1 absorbed, 4 land
    expect(lines).toContain('Shield down.');
    expect(shield.shieldHp).toBe(0);
    expect(shield.shieldRebootTick).toBe(w.tick + DEFENSES.shieldRebootSec * 20);
    expect(ally.hp).toBe(96);
    run(sim, 40);
    expect(ally.hp).toBe(96 - 4 * 5); // bubble down (rebooting): every shot lands
    expect(shield.shieldHp).toBe(0);
  });

  it('Aegis Drones shield nearby allies', () => {
    const { sim, w } = setup();
    const aegis = unitAt(w, 'aegis_drone', 0, FX, FY);
    const ally = unitAt(w, 'rifleman', 0, FX + 1, FY);
    const foe = unitAt(w, 'rifleman', 1, FX + 4, FY);
    see(w);
    foe.targetId = ally.id;
    run(sim, 21);
    expect(ally.hp).toBe(100);
    expect(aegis.fx.aegisHp).toBeLessThan(400);
  });

  it('Mender heals own damaged structures 8% every 3 s', () => {
    const { sim, w } = setup();
    benchCommander(w); // its auto-repair would heal the wall too
    const c = w.structures.get(player(sim).coreId)!;
    wire(w, placeBuilt(w, 'mender', 0, c.tx + 4, c.ty));
    const wall = placeBuilt(w, 'copper_wall', 0, c.tx + 6, c.ty);
    wall.hp = 100;
    run(sim, 1);
    expect(wall.hp).toBe(100 + Math.floor((wall.maxHp * 8) / 100));
    run(sim, 59);
    expect(wall.hp).toBe(100 + Math.floor((wall.maxHp * 8) / 100));
    run(sim, 1);
    expect(wall.hp).toBe(100 + 2 * Math.floor((wall.maxHp * 8) / 100));
  });

  it('several Menders don\'t add up, and a Core heals like a War Factory', () => {
    const { sim, w } = setup();
    benchCommander(w);
    const c = w.structures.get(player(sim).coreId)!;
    for (const dy of [0, 1, 2, 3]) wire(w, placeBuilt(w, 'mender', 0, c.tx + 4, c.ty + dy));
    const wall = placeBuilt(w, 'copper_wall', 0, c.tx + 6, c.ty);
    wall.hp = 100;
    c.hp = 1000;
    run(sim, 1);
    expect(wall.hp).toBe(100 + Math.floor((wall.maxHp * 8) / 100));
    expect(c.hp).toBe(1000 + (HEAL_HP_COUNTED * 8) / 100);
    run(sim, 60);
    expect(c.hp).toBe(1000 + 2 * ((HEAL_HP_COUNTED * 8) / 100));
  });

  it('landmines ignore friends and blow up under enemy ground units', () => {
    const { sim, w } = setup();
    const mine = placeBuilt(w, 'landmine', 0, FX, FY);
    const friend = unitAt(w, 'rifleman', 0, FX, FY);
    run(sim, 2);
    expect(w.structures.has(mine.id)).toBe(true);
    friend.x += 3 * SUB_PER_TILE;
    const foe = unitAt(w, 'battle_tank', 1, FX, FY);
    run(sim, 1);
    expect(w.structures.has(mine.id)).toBe(false);
    expect(foe.maxHp - foe.hp).toBe(360); // 300 explosive × 1.2 vs heavy
    expect(friend.hp).toBe(100);
    // It did its job; only one that gets shot is a lost building.
    expect(w.players[0].stats.structuresLost).toBe(0);
    const other = placeBuilt(w, 'landmine', 0, FX + 6, FY);
    damageEntity(w, other, 1000, { type: 'explosive', attackerId: foe.id, attackerOwner: 1 });
    run(sim, 1);
    expect(w.structures.has(other.id)).toBe(false);
    expect(w.players[0].stats.structuresLost).toBe(1);
  });

  it('an Engineer takes an enemy mine up before it goes off (§11.3)', () => {
    const { sim, w } = setup();
    const [mine, own] = [placeBuilt(w, 'landmine', 0, FX, FY), placeBuilt(w, 'landmine', 1, FX, FY + 4)];
    const men = [unitAt(w, 'battle_tank', 1, FX, FY), unitAt(w, 'engineer', 1, FX, FY), unitAt(w, 'engineer', 1, FX, FY + 4)];
    w.phase = 'grace';
    w.graceEndTick = w.tick + 3;
    run(sim, 2);
    expect(w.structures.has(mine.id)).toBe(true);
    w.phase = 'live';
    w.graceEndTick = w.tick;
    const fx = sim.step().filter((e) => e.t === 'fx');
    expect([w.structures.has(mine.id), w.structures.has(own.id)]).toEqual([false, true]);
    expect(men.map((u) => u.hp)).toEqual(men.map((u) => u.maxHp));
    expect(fx).toEqual([{ t: 'fx', id: 'defuse', x: mine.x, y: mine.y, owner: 1 }]);
    // Other infantry sets one off.
    const next = placeBuilt(w, 'landmine', 0, FX + 6, FY);
    const man = unitAt(w, 'rifleman', 1, FX + 6, FY);
    run(sim, 1);
    expect([w.structures.has(next.id), man.hp]).toEqual([false, 0]);
  });
});

describe('status effects (§11.7)', () => {
  it('chill stacks to Frozen; frozen units can’t act or move', () => {
    const { w } = setup();
    const u = unitAt(w, 'rifleman', 1, FX, FY);
    applyStatus(w, u, 'chill', 1, 100);
    expect(statusSpeedPct(u)).toBe(85);
    applyStatus(w, u, 'chill', 1, 100);
    expect(statusStacks(u, 'chill')).toBe(2);
    applyStatus(w, u, 'chill', 1, 100);
    expect(hasStatus(u, 'chill')).toBe(false);
    expect(hasStatus(u, 'frozen')).toBe(true);
    expect(canAct(u)).toBe(false);
    expect(statusSpeedPct(u)).toBe(0);
  });

  it('EMP ignores infantry; slow keeps the strongest magnitude; corrode caps at 4 stacks', () => {
    const { w } = setup();
    const inf = unitAt(w, 'rifleman', 1, FX, FY);
    const tank = unitAt(w, 'battle_tank', 1, FX + 2, FY);
    applyStatus(w, inf, 'emp', 1, 60);
    applyStatus(w, tank, 'emp', 1, 60);
    expect(canAct(inf)).toBe(true);
    expect(canAct(tank)).toBe(false);
    applyStatus(w, inf, 'slow', 1, 60, 40);
    applyStatus(w, inf, 'slow', 1, 60, 20);
    expect(statusSpeedPct(inf)).toBe(60);
    for (let i = 0; i < 6; i++) applyStatus(w, inf, 'corroded', 1, 60);
    expect(statusStacks(inf, 'corroded')).toBe(4);
  });

  it('burning deals 2% max HP/s for 5 s, credited to its source; water puts it out', () => {
    const { sim, w } = setup();
    const src = unitAt(w, 'rifleman', 0, FX - 3, FY);
    const tank = unitAt(w, 'battle_tank', 1, FX, FY);
    applyStatus(w, tank, 'burning', 1, 100, 0, src.id);
    run(sim, 100);
    expect(tank.maxHp - tank.hp).toBe(Math.floor((tank.maxHp * 2 * 5) / 100));
    run(sim, 1);
    expect(tank.maxHp - tank.hp).toBe(Math.floor((tank.maxHp * 2 * 5) / 100));
    expect(hasStatus(tank, 'burning')).toBe(false);
    expect(tank.damageLog.at(-1)?.attacker).toBe(src.id);
    const wet = unitAt(w, 'rifleman', 1, FX + 10, FY);
    w.map.terrain[FY * w.map.width + FX + 10] = T.ShallowWater;
    applyStatus(w, wet, 'burning', 1, 100);
    run(sim, 2);
    expect(hasStatus(wet, 'burning')).toBe(false);
    expect(wet.hp).toBe(100);
  });

  it('stunned units hold fire', () => {
    const { sim, w } = setup();
    const a = unitAt(w, 'rifleman', 0, FX, FY);
    const b = unitAt(w, 'rifleman', 1, FX + 3, FY);
    see(w);
    a.targetId = b.id;
    applyStatus(w, a, 'stun', 1, 20);
    run(sim, 19);
    expect(b.hp).toBe(100);
    run(sim, 2);
    expect(b.hp).toBe(95);
  });
});

describe('targeting', () => {
  it('every turret reaches its full range from the edge of its footprint, on all sides', () => {
    const { w } = setup();
    w.map.elevation.fill(0); // no high-ground bonus
    const u = unitAt(w, 'battle_tank', 1, FX, FY);
    const jet = unitAt(w, 'gunship', 1, FX, FY);
    for (const d of allStructureDefs()) {
      if (!d.turret) continue;
      const s = addStructure(w, d.id, 0, FX, FY, 0, 'active');
      const g = d.turret.targetsGround ? u : jet;
      const r = weaponRangeSub(w, s, d.turret);
      const at = (x: number, y: number): boolean => {
        g.x = x;
        g.y = y;
        return inWeaponRange(w, s, d.turret!, g);
      };
      const [x0, y0, x1, y1] = [s.tx * SUB_PER_TILE, s.ty * SUB_PER_TILE, (s.tx + s.w) * SUB_PER_TILE, (s.ty + s.h) * SUB_PER_TILE];
      expect([d.id, at(x1 + r - 9, s.y), at(x0 - r + 9, s.y), at(s.x, y1 + r - 9), at(s.x, y0 - r + 9)]).toEqual([d.id, true, true, true, true]);
      expect([d.id, at(x1 + r + 9, s.y), at(x0 - r - 9, s.y), at(s.x, y1 + r + 9), at(s.x, y0 - r - 9)]).toEqual([d.id, false, false, false, false]);
      w.structures.delete(s.id);
    }
  });

  it('distance is the same both ways: whoever has the same range can hit back', () => {
    const { w } = setup();
    const coil = addStructure(w, 'arc_coil', 0, FX, FY, 0, 'active');
    const tank = unitAt(w, 'battle_tank', 1, FX, FY);
    const [mine, theirs] = [structureDef('arc_coil').turret!, weaponsOf(tank)[0]];
    expect(theirs.range).toBe(mine.range);
    let hits = 0;
    for (let dy = -9; dy <= 9; dy++) {
      for (let dx = -9; dx <= 9; dx++) {
        placeUnit(tank, FX + dx, FY + dy);
        const hit = inWeaponRange(w, tank, theirs, coil);
        expect([dx, dy, inWeaponRange(w, coil, mine, tank)]).toEqual([dx, dy, hit]);
        if (hit) hits++;
      }
    }
    expect(hits).toBeGreaterThan(100);
    // Building against building: the gap between the two.
    const near = addStructure(w, 'arc_coil', 1, FX + 8, FY, 0, 'active');
    const far = addStructure(w, 'arc_coil', 1, FX + 9, FY + 4, 0, 'active');
    expect(inWeaponRange(w, coil, mine, near)).toBe(true);
    expect(inWeaponRange(w, near, mine, coil)).toBe(true);
    expect(inWeaponRange(w, coil, mine, far)).toBe(false);
    expect(inWeaponRange(w, far, mine, coil)).toBe(false);
  });

  it('findTarget prefers armed units, then honors the turret priority', () => {
    const { w } = setup();
    const t = unitAt(w, 'rifleman', 0, FX, FY);
    const eng = unitAt(w, 'engineer', 1, FX + 1, FY);
    const tank = unitAt(w, 'battle_tank', 1, FX + 4, FY);
    const inf = unitAt(w, 'rifleman', 1, FX + 3, FY);
    see(w);
    const r = 6 * SUB_PER_TILE;
    expect(findTarget(w, t, t.x, t.y, r)?.id).toBe(inf.id); // nearest armed unit beats the closer Engineer
    expect(findTarget(w, t, t.x, t.y, r, 'vehicles')?.id).toBe(tank.id);
    expect(findTarget(w, t, t.x, t.y, r, 'strongest')?.id).toBe(tank.id);
    expect(eng.hp).toBe(120);
  });
});
