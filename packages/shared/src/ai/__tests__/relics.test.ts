// When bots spend their Relics (ai/relics.ts): one rule per Relic, each with the moment it is used in and one it is
// kept in, always through the ordinary relic_use command and without a look past the fog.
import { describe, expect, it } from 'vitest';
import { AI } from '../../data/ai';
import { RELIC_EFFECTS } from '../../data/constants';
import { RELIC_IDS } from '../../data/relics';
import { Ore } from '../../data/terrain';
import { SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { mainGrid } from '../../sim/grid';
import { placeBuilt } from '../../sim/systems/construction';
import { PLAIN, benchCommander, commander, core, placeUnit, player, run, see, weaponsFree, wire } from '../../sim/__tests__/helpers';
import { relicUse, strikeWorth } from '../relics';
import { army, botSim, peek } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;
const THINK = 20;

/** A bot after the grace period with a few buildings, its commander at home, and the Relics given. */
function holding(...relics: string[]) {
  const s = botSim('normal', 0, { factions: [PLAIN, PLAIN] });
  const { sim, bot } = s;
  const w = sim.world;
  w.tick += 60 * T;
  weaponsFree(w);
  const p = player(sim, 0);
  const c = core(sim, 0);
  const [cx, cy] = [Math.floor(c.x / S), Math.floor(c.y / S)];
  p.relics = [...relics];
  benchCommander(w, 1);
  placeUnit(commander(sim, 0), cx, cy);
  const b = peek(bot);
  /** What the bot would do now, with a fresh look at things. */
  const use = () => {
    see(w);
    b.perceive(w, p);
    b.senseThreat(w, p);
    if (b.threatSince >= 0) b.threatSince = w.tick - 10 * T; // it has had its reaction time
    s.sent.length = 0;
    b.tokens = b.tokenCap;
    b.relicRetry = 0;
    b.relicManager(w, p);
    return s.sent.find((o) => o.t === 'relic_use') as { slot: number; x?: number; y?: number; player?: number } | undefined;
  };
  return { ...s, w, p, b, c, cx, cy, use };
}

describe('Orbital Strike', () => {
  it('goes where it costs the enemy most, once that is worth it', () => {
    const { sim, w, cx, cy, use } = holding('orbital_strike');
    army(sim, 0, 'rifleman', 1, cx + 12, cy + 12)[0].stance = 'hold_fire';
    const [lone] = army(sim, 1, 'battle_tank', 1, cx + 12, cy + 7);
    expect(use()).toBeUndefined(); // $900
    const group = army(sim, 1, 'battle_tank', 4, cx + 16, cy + 15);
    const at = use()!;
    expect(at.slot).toBe(0);
    expect(group.some((u) => u.x === at.x && u.y === at.y)).toBe(true);
    run(sim, 2);
    expect(group.every((u) => u.hp <= 0 || !w.units.has(u.id))).toBe(true);
    expect(w.units.has(lone.id)).toBe(true);
    expect(player(sim, 0).relics).toEqual([]);
  });

  it('is content with less while both slots are taken', () => {
    const { sim, p, cx, cy, use } = holding('orbital_strike');
    army(sim, 0, 'rifleman', 1, cx + 12, cy + 12)[0].stance = 'hold_fire';
    army(sim, 1, 'battle_tank', 1, cx + 12, cy + 7);
    expect(use()).toBeUndefined();
    p.relics = ['phase_scanner', 'orbital_strike'];
    expect(use()).toMatchObject({ slot: 1 });
  });

  it('is not aimed at what the bot cannot see', () => {
    const { sim, use } = holding('orbital_strike');
    army(sim, 1, 'battle_tank', 8, 150, 40);
    expect(use()).toBeUndefined();
  });

  it('always goes to a Core it can bring down', () => {
    const { sim, w, use, b, p } = holding('orbital_strike');
    const far = core(sim, 1);
    army(sim, 0, 'scout_bike', 1, Math.floor(far.x / S) - 7, Math.floor(far.y / S))[0].stance = 'hold_fire';
    far.hp = RELIC_EFFECTS.orbitalStrike.damage + 500;
    see(w);
    b.perceive(w, p);
    expect(use()).toBeUndefined();
    far.hp = RELIC_EFFECTS.orbitalStrike.damage;
    expect(use()).toBeDefined();
    run(sim, 3);
    expect(w.players[1].coreId === 0 || !w.players[1].alive).toBe(true);
  });

  it('counts the dead in full and the survivors by the damage they take', () => {
    const { sim, w, b, p, cx, cy } = holding('orbital_strike');
    army(sim, 0, 'rifleman', 1, cx + 12, cy + 12);
    const [tank] = army(sim, 1, 'battle_tank', 1, cx + 16, cy + 12);
    see(w);
    b.perceive(w, p);
    const c = { ...b.crew(w, p), structs: b.enemyStructs };
    expect(strikeWorth(c, tank)).toBe(900);
    tank.maxHp = tank.hp = 3000;
    expect(strikeWorth(c, tank)).toBe(450);
    expect(strikeWorth(c, { x: tank.x + 4 * S, y: tank.y })).toBe(0);
  });
});

describe('Relics for a base under attack', () => {
  it('Cloak Field: hides the base from raiders that are too many for it', () => {
    const { sim, c, cx, cy, use } = holding('cloak_field');
    army(sim, 0, 'battle_tank', 6, cx + 6, cy + 5);
    army(sim, 1, 'battle_tank', 3, cx + 8, cy + 7);
    expect(use()).toBeUndefined(); // the guard is a match for them
    army(sim, 1, 'battle_tank', 8, cx + 8, cy + 8);
    expect(use()).toMatchObject({ x: c.x, y: c.y });
    run(sim, 2);
    expect(c.fx.cloakUntil).toBeGreaterThan(sim.world.tick + 80 * T);
  });

  it('Cloak Field: also from a few that nobody in the base can hit', () => {
    const { sim, cx, cy, use } = holding('cloak_field');
    army(sim, 0, 'battle_tank', 12, cx + 6, cy + 5);
    army(sim, 1, 'gunship', 2, cx + 8, cy + 9);
    expect(use()).toBeDefined();
  });

  it('Chrono Battery: powers a base that fights in the dark', () => {
    const { sim, w, c, cx, cy, use } = holding('chrono_battery');
    army(sim, 1, 'battle_tank', 2, cx + 8, cy + 7);
    run(sim, 1);
    expect(use()).toBeUndefined(); // power is fine
    for (const [dx, dy] of [[-8, -8], [-8, 0], [-8, 8], [0, -9], [6, -9], [12, -9]]) wire(w, placeBuilt(w, 'refinery', 0, c.tx + dx, c.ty + dy));
    run(sim, 1);
    expect(mainGrid(w, 0)!.satisfaction).toBeLessThan(AI.relics.lowPowerPct * 10_000);
    expect(use()).toBeDefined();
  });

  it('Nanite Cloud: when the Core is in danger, or there is enough to mend', () => {
    const { sim, w, c, cx, cy, use } = holding('nanite_cloud');
    c.hp = Math.floor(c.maxHp / 2);
    expect(use()).toBeUndefined(); // hurt, but nobody is there
    army(sim, 1, 'battle_tank', 2, cx + 8, cy + 7);
    expect(use()).toBeDefined();

    const calm = holding('nanite_cloud');
    const built = [[-8, -8], [-8, 0], [-8, 8]].map(([dx, dy]) => placeBuilt(calm.w, 'war_factory', 0, calm.c.tx + dx, calm.c.ty + dy));
    expect(calm.use()).toBeUndefined();
    for (const s of built) s.hp = Math.floor(s.maxHp / 3);
    expect(calm.use()).toBeDefined();
    expect(w.players[0].alive).toBe(true);
  });

  it('Mercenary Contract: against raiders the guard is not sure to beat, where the commander is', () => {
    const { sim, w, p, cx, cy, use } = holding('mercenary_contract');
    army(sim, 0, 'battle_tank', 8, cx + 6, cy + 5);
    army(sim, 1, 'battle_tank', 2, cx + 8, cy + 7);
    expect(use()).toBeUndefined();
    army(sim, 1, 'battle_tank', 8, cx + 8, cy + 8);
    placeUnit(commander(sim, 0), cx + 60, cy + 60);
    expect(use()).toBeUndefined(); // they would appear out there
    placeUnit(commander(sim, 0), cx, cy);
    expect(use()).toBeDefined();
    run(sim, 2);
    expect([...w.units.values()].filter((u) => u.owner === p.id && u.expiresTick).length).toBe(6);
  });
});

describe('Relics for the army and the economy', () => {
  it('Mercenary Contract: fills up the next wave', () => {
    const { sim, b, w, use } = holding('mercenary_contract');
    const m = b.muster(w);
    const [mx, my] = [Math.floor(m.x / S), Math.floor(m.y / S)];
    placeUnit(commander(sim, 0), mx, my);
    army(sim, 0, 'battle_tank', 1, mx, my);
    expect(use()).toBeUndefined(); // far from enough
    army(sim, 0, 'battle_tank', 2, mx + 1, my);
    army(sim, 0, 'rifleman', 4, mx, my + 2);
    expect(b.waveNeed(w)).toBeGreaterThan(3100);
    expect(use()).toBeDefined();
  });

  it('Prototype Walker: at once, but not where the commander is all alone', () => {
    const { sim, w, cx, cy, use } = holding('prototype_walker');
    placeUnit(commander(sim, 0), cx + 60, cy + 60);
    expect(use()).toBeUndefined();
    placeUnit(commander(sim, 0), cx + 4, cy);
    expect(use()).toBeDefined();
    run(sim, 2);
    expect([...w.units.values()].some((u) => u.owner === 0 && u.def === 'titan_walker')).toBe(true);
  });

  it('Phase Scanner: with a working Locator, as long as somebody is not found yet', () => {
    const { sim, w, b, c, use, detach } = holding('phase_scanner');
    expect(use()).toBeUndefined(); // no Locator
    detach();
    wire(w, placeBuilt(w, 'locator_array', 0, c.tx - 8, c.ty));
    run(sim, 1);
    const far = core(sim, 1);
    const ask = (r: number) => {
      const fixes = new Map([[1, { player: 1, x: far.x, y: far.y, r, tick: w.tick }]]);
      return relicUse({ ...b.crew(w, w.players[0]), structs: [], threat: null, raiders: 0, guard: 0, fixes, foe: 1, short: Infinity });
    };
    expect(ask(0)).toBeNull();
    expect(ask(20 * S)).toMatchObject({ t: 'relic_use', slot: 0 });
  });

  it('Signal Scrambler: someone it holds a ping on, above all one whose Locator it has seen', () => {
    const s = botSim('normal', 0, { factions: [PLAIN, PLAIN, PLAIN] });
    const w = s.sim.world;
    weaponsFree(w);
    w.tick += 60 * T;
    const p = w.players[0];
    p.relics = ['signal_scrambler'];
    const b = peek(s.bot);
    b.perceive(w, p);
    const ask = (structs: { id: number; def: string; owner: number; x: number; y: number }[] = []) =>
      relicUse({ ...b.crew(w, p), structs, threat: null, raiders: 0, guard: 0, fixes: b.intel.fixes, foe: 1, short: Infinity });
    expect(ask()).toBeNull();
    const ping = (target: number, tx: number) => ({ target, x: tx * S, y: 60 * S, r: 10 * S, tick: w.tick, kind: 'locator' }) as never;
    p.pings = [ping(2, 70), ping(1, 200)];
    expect(ask()).toMatchObject({ player: 1 }); // the one it is after
    expect(ask([{ id: 999, def: 'locator_array', owner: 2, x: 70 * S, y: 60 * S }])).toMatchObject({ player: 2 });
    s.sim.command(0, ask()!);
    run(s.sim, 1);
    expect(w.players[1].locatorOfflineUntil).toBeGreaterThan(w.tick + 200 * T);
  });

  it('Gold Seeder: next to a Refinery, on open ground it sees, clear of the Core', () => {
    const { sim, w, c, use } = holding('gold_seeder');
    expect(use()).toBeUndefined(); // nowhere to bring it
    const r = placeBuilt(w, 'refinery', 0, c.tx - 9, c.ty);
    const at = use()!;
    const tiles = (a: { x: number; y: number }) => Math.hypot(a.x - at.x!, a.y - at.y!) / S;
    expect(tiles(r)).toBeGreaterThanOrEqual(AI.relics.seedTiles[0]);
    expect(tiles(r)).toBeLessThanOrEqual(AI.relics.seedTiles[1]);
    expect(tiles(c)).toBeGreaterThan(AI.relics.seedCoreTiles);
    const gold = () => w.map.ore.reduce((n, o) => n + (o === Ore.Gold ? 1 : 0), 0);
    const before = gold();
    run(sim, 2);
    expect(gold() - before).toBe(RELIC_EFFECTS.goldSeeder.tiles);
  });
});

describe('Relics in a running match', () => {
  it('are used by the bot itself while it plays, one at a time', () => {
    const { sim, p, sent } = holding('prototype_walker', 'gold_seeder');
    placeBuilt(sim.world, 'refinery', 0, core(sim, 0).tx - 9, core(sim, 0).ty);
    sent.length = 0;
    run(sim, 3 * THINK);
    expect(p.relics).toHaveLength(1);
    run(sim, AI.relicRetrySec * T + 2 * THINK);
    expect(p.relics).toHaveLength(0);
    expect(sent.filter((o) => o.t === 'relic_use')).toHaveLength(2);
  });

  it('every Relic but the one for a lost base has its rule', () => {
    // A bot that held a Relic it never uses would have one slot less for the rest of the match.
    const { b, w, p } = holding();
    const c = { ...b.crew(w, p), structs: [], threat: null, raiders: 0, guard: 0, fixes: new Map(), foe: 1, short: Infinity };
    for (const id of RELIC_IDS) {
      p.relics = [id];
      expect(() => relicUse(c)).not.toThrow();
    }
  });
});
