import { describe, expect, it } from 'vitest';
import { COMMANDER, ECON } from '../../data/constants';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { damageEntity } from '../damage';
import { grantPickup } from '../pickups';
import { placeBuilt } from '../systems/construction';
import type { Entity, Unit, World } from '../types';
import { spawnUnit } from '../world';
import { benchCommander, collect, commander, core, placeUnit, player, run, see, testSim, weaponsFree, wire, type TestSimOptions } from './helpers';

const FX = 120;
const FY = 120;

function unitAt(w: World, def: string, owner: number, tx: number, ty: number): Unit {
  const u = spawnUnit(w, def, owner, 0, 0);
  placeUnit(u, tx, ty);
  u.fx.scripted = true; // these tests aim by hand: keep behavior's acquisition and chasing out of the way
  return u;
}

/** Record `amount` damage from `attacker` and drop the victim to 0 HP (deaths resolves it next tick). */
function killBy(w: World, victim: Entity, hits: [Unit | Entity, number][]): void {
  for (const [a, amount] of hits) victim.damageLog.push({ attacker: a.id, owner: a.owner, amount, tick: w.tick });
  victim.hp = 0;
}

function setup(factions?: TestSimOptions['factions']) {
  const sim = testSim({ factions });
  weaponsFree(sim.world);
  return { sim, w: sim.world };
}

describe('deaths: bounties, XP, wrecks (§8.2, §8.9, §11.5)', () => {
  it('pays 20% of the victim’s cash cost, splits XP by damage share and promotes', () => {
    const { sim, w } = setup();
    const a = unitAt(w, 'gun_buggy', 0, FX, FY); // $450
    const b = unitAt(w, 'gun_buggy', 0, FX, FY + 2);
    const tank = unitAt(w, 'battle_tank', 1, FX + 4, FY); // $900
    killBy(w, tank, [
      [b, 300],
      [a, 600],
    ]);
    const cash0 = player(sim, 0).cash;
    const lines = run(sim, 1, 1);
    expect(w.units.has(tank.id)).toBe(false);
    expect(player(sim, 0).cash - cash0).toBe(150 + 180 * MILLI);
    expect(a.rank).toBe(1); // 600k XP ≥ 1 × 450k
    expect(a.maxHp).toBe(308); // +10%
    expect(a.hp).toBe(308);
    expect(b.rank).toBe(0);
    expect(b.xp).toBe(300 * MILLI);
    expect(a.kills).toBe(1); // last hit
    expect(player(sim, 0).stats.mvpUnit).toEqual({ def: 'gun_buggy', kills: 1 });
    expect(lines).toContain('Unit lost.');
    // Vehicle wreck: $900 ÷ 20 = 45 scrap for 60 s.
    const wreck = [...w.pickups.values()].find((p) => p.kind === 'wreck')!;
    expect(wreck.materials.scrap).toBe(45 * MILLI);
    expect(wreck.expiresTick).toBe(w.tick + ECON.vehicleWreckSec * 20);
  });

  it('Elite units self-repair 1%/s once out of combat for 5 s', () => {
    const { sim, w } = setup();
    const u = unitAt(w, 'battle_tank', 0, FX, FY);
    u.rank = 2;
    u.hp = 500;
    u.lastDamagedTick = w.tick;
    run(sim, 99);
    expect(u.hp).toBe(500);
    run(sim, 21); // 1 s of repair: 1% of 750
    expect(u.hp).toBe(507);
  });

  it('infantry leave no wreck; a Salvager on the Main Grid collects wrecks within 6 tiles', () => {
    const { sim, w } = setup();
    const c = core(sim);
    const sal = wire(w, placeBuilt(w, 'salvager', 0, c.tx + 4, c.ty));
    const inf = unitAt(w, 'rifleman', 1, c.tx + 9, c.ty);
    const tank = unitAt(w, 'battle_tank', 1, c.tx + 8, c.ty + 2);
    killBy(w, inf, []);
    killBy(w, tank, []);
    run(sim, 1);
    expect(w.pickups.size).toBe(1);
    const scrap0 = player(sim).materials.scrap;
    run(sim, 40);
    expect(w.pickups.size).toBe(0);
    expect(player(sim).materials.scrap - scrap0).toBe(45 * MILLI);
    expect(sal.hp).toBe(sal.maxHp);
  });

  it('structures: 20% of their cash cost, a 30% materials wreck, a Rebuild Ghost and an alert', () => {
    const { sim, w } = setup();
    const c = core(sim);
    const bar = placeBuilt(w, 'barracks', 0, c.tx + 5, c.ty);
    const killer = unitAt(w, 'battle_tank', 1, c.tx + 12, c.ty);
    const copper = bar.spentMat.copper!;
    killBy(w, bar, [[killer, 500]]);
    const cash1 = player(sim, 1).cash;
    const ev = collect(sim, 1, () => true);
    expect(w.structures.has(bar.id)).toBe(false);
    expect(player(sim, 1).cash - cash1).toBe(150 + 100 * MILLI);
    expect(player(sim, 0).rebuildGhosts.map((g) => g.def)).toEqual(['barracks']);
    const wreck = [...w.pickups.values()].find((p) => p.kind === 'wreck')!;
    expect(wreck.materials.copper).toBe(Math.floor(copper * 0.3));
    expect(ev.some((e) => e.t === 'vox' && e.to === 0 && e.line === 'Structure lost.')).toBe(true);
    expect(ev.some((e) => e.t === 'alert' && e.to === 0 && e.kind === 'structure_lost')).toBe(true);
    expect(ev.some((e) => e.t === 'kill' && e.killer === 1 && e.victim === 0 && e.what === 'barracks')).toBe(true);
    expect(player(sim, 1).stats.structuresKilled).toBe(1);
  });

  it('enemy fire on a structure warns "Base under attack." at most every 20 s', () => {
    const { sim, w } = setup();
    benchCommander(w); // it would shoot the rifleman and repair the Core
    const c = core(sim);
    const foe = unitAt(w, 'rifleman', 1, c.tx + 6, c.ty + 1);
    see(w);
    foe.targetId = c.id;
    const lines = run(sim, 400);
    expect(lines.filter((l) => l === 'Base under attack.').length).toBe(1);
    expect(c.hp).toBeLessThan(c.maxHp);
  });
});

describe('deaths: commanders (§7.3)', () => {
  it('drops a loot pile, pays the killer by tier and schedules respawn 10 s + 5 s per earlier death', () => {
    const { sim, w } = setup();
    const p = player(sim, 0);
    const cmd = commander(sim, 0);
    cmd.gold = 30 * MILLI;
    cmd.cargo = { copper: 12 * MILLI };
    const foe = unitAt(w, 'rifleman', 1, 10, 10);
    killBy(w, cmd, [[foe, 100]]);
    const cash1 = player(sim, 1).cash;
    const lines = run(sim, 1);
    expect(lines).toContain('Commander down.');
    expect(p.commanderId).toBe(0);
    expect(p.commanderDeaths).toBe(1);
    expect(p.commanderRespawnTick).toBe(w.tick + COMMANDER.respawnBaseSec * 20);
    expect(player(sim, 1).cash - cash1).toBe(150 + 400 * MILLI);
    const loot = [...w.pickups.values()].find((k) => k.kind === 'loot')!;
    expect(loot.cash).toBe(30 * MILLI);
    expect(loot.materials.copper).toBe(12 * MILLI);
    // Anyone can grab it.
    const cash = player(sim, 1).cash;
    grantPickup(w, loot, 1);
    expect(player(sim, 1).cash - cash).toBe(30 * MILLI);
    expect(w.pickups.size).toBe(0);
    // Second death: 15 s.
    const again = spawnUnit(w, 'commander_t1', 0, 20 * SUB_PER_TILE, 20 * SUB_PER_TILE);
    again.isCommander = true;
    p.commanderId = again.id;
    killBy(w, again, []);
    run(sim, 1);
    expect(p.commanderRespawnTick).toBe(w.tick + (COMMANDER.respawnBaseSec + COMMANDER.respawnPerDeathSec) * 20);
  });
});

describe('deaths: Cores & elimination (§13.4)', () => {
  it('killer takes 20% cash, a Core Vault drops 50% cash + materials, units self-destruct after 10 s', () => {
    const { sim, w } = setup(['bulwark', 'voltwrights', 'starfall']);
    const p0 = player(sim, 0);
    p0.cash = 10_000 * MILLI;
    p0.materials.copper = 400 * MILLI;
    const c0 = core(sim, 0);
    const bar = placeBuilt(w, 'barracks', 0, c0.tx + 5, c0.ty);
    const grunt = unitAt(w, 'rifleman', 0, FX, FY);
    const killer = unitAt(w, 'battle_tank', 1, c0.tx + 8, c0.ty);
    killBy(w, c0, [[killer, 9999]]);
    const cash1 = player(sim, 1).cash;
    const ev = collect(sim, 1, () => true);
    expect(p0.alive).toBe(false);
    const atDeath = 10_000 * MILLI + 150; // this tick's stipend landed before deaths ran
    expect(player(sim, 1).cash - cash1).toBe(150 + Math.floor(atDeath / 5));
    const vault = [...w.pickups.values()].find((k) => k.kind === 'vault')!;
    expect(vault.cash).toBe(Math.floor(atDeath / 2));
    expect(vault.materials.copper).toBe(200 * MILLI);
    expect(vault.beaconUntil).toBe(w.tick + 30 * 20);
    expect(p0.cash).toBe(atDeath - Math.floor(atDeath / 5) - Math.floor(atDeath / 2));
    expect(bar.owner).toBe(-1);
    expect(bar.derelict).toBe(true);
    expect(ev.some((e) => e.t === 'eliminated' && e.player === 0 && e.by === 1)).toBe(true);
    expect(w.phase).toBe('live'); // two players remain
    const before = player(sim, 1).cash;
    run(sim, 200);
    expect(w.units.has(grunt.id)).toBe(false);
    expect(player(sim, 1).cash - before).toBe(200 * 150); // self-destructs pay no bounty
  });
});

describe('deaths: transports & summons (§11.9)', () => {
  it('passengers bail out of a destroyed transport and take 50% of the overkill', () => {
    const { sim, w } = setup();
    const sky = unitAt(w, 'skylifter', 0, FX, FY);
    const a = unitAt(w, 'rifleman', 0, FX, FY);
    const b = unitAt(w, 'rifleman', 0, FX, FY);
    for (const u of [a, b]) {
      u.inside = sky.id;
      sky.passengers.push(u.id);
    }
    damageEntity(w, sky, sky.hp + 80, { type: 'explosive', attackerOwner: -1, trueDamage: true, environment: true });
    run(sim, 1);
    expect(w.units.has(sky.id)).toBe(false);
    expect(a.inside).toBe(0);
    expect(a.hp).toBe(60);
    expect(b.hp).toBe(60);
  });

  it('summons expire silently', () => {
    const { sim, w } = setup();
    const u = unitAt(w, 'broodling_tmp', 0, FX, FY);
    u.expiresTick = w.tick + 5;
    run(sim, 4);
    expect(w.units.has(u.id)).toBe(true);
    run(sim, 1);
    expect(w.units.has(u.id)).toBe(false);
    expect(player(sim, 0).stats.unitsLost).toBe(0);
  });
});
