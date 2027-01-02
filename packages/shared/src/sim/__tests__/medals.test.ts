// Medals (docs/IDEAS.md #3, D-BR-31): what earns each of them, that each comes once, and who hears about it.
import { describe, expect, it } from 'vitest';
import { MEDALS, MEDAL_IDS, MEDAL_RULES as R, type MedalId } from '../../data/medals';
import { MILLI, SUB_PER_TILE } from '../../math/fixed';
import { filterEvents } from '../../net/view';
import { damageEntity } from '../damage';
import { spawnVault, grantPickup } from '../pickups';
import { matchSummary } from '../royale/stats';
import { bundleDown } from '../systems/massdriver';
import type { Projectile, SimEvent, World } from '../types';
import { spawnUnit } from '../world';
import type { Sim } from '../sim';
import { benchCommander, commander, core, placeUnit, player, rich, testSim, weaponsFree, type TestSimOptions } from './helpers';

const SUB = SUB_PER_TILE;
const T = 20;
const FOUR: TestSimOptions['factions'] = ['bulwark', 'voltwrights', 'plunder', 'brood'];
/** Whoever landed the hit is no longer there. */
const GONE = 999_999;

/** Four players, weapons free, no commanders in the way and no Exile unless asked for. */
function setup(opts: TestSimOptions = {}) {
  const sim = testSim({ factions: FOUR, ...opts, settings: { exileProtocol: false, ...opts.settings } });
  const w = sim.world;
  weaponsFree(w);
  for (const p of w.players) benchCommander(w, p.id);
  return { sim, w };
}

const has = (w: World, pid: number): MedalId[] => w.players[pid].stats.medals.map((m) => m.id);

/** `by` destroys `pid`'s Core this tick. */
function breakCore(w: World, pid: number, by: number): void {
  const c = w.structures.get(w.players[pid].coreId)!;
  damageEntity(w, c, c.maxHp * 10, { type: 'kinetic', attackerId: GONE, attackerOwner: by, trueDamage: true });
}

/** `by` destroys `n` fresh riflemen of `pid` this tick; `killer` landed the hits. */
function mow(w: World, pid: number, by: number, n: number, killer = GONE): void {
  for (let i = 0; i < n; i++) {
    const u = spawnUnit(w, 'rifleman', pid, (100 + i) * SUB, 100 * SUB);
    damageEntity(w, u, 10_000, { type: 'bullet', attackerId: killer, attackerOwner: by, trueDamage: true });
  }
}

function step(sim: Sim, n = 1): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...sim.step());
  return out;
}

describe('medals for Cores', () => {
  it('Base Breaker for the first one, once', () => {
    const { sim, w } = setup();
    breakCore(w, 1, 0);
    step(sim);
    expect(has(w, 0)).toContain('base_breaker');
    expect(w.players[0].stats.medals.find((m) => m.id === 'base_breaker')!.tick).toBe(w.tick);
    step(sim, (R.doubleSec + 1) * T);
    breakCore(w, 2, 0);
    step(sim);
    expect(has(w, 0).filter((m) => m === 'base_breaker')).toHaveLength(1);
    // Too far apart for a Double Kill.
    expect(has(w, 0)).not.toContain('double_kill');
    expect(has(w, 1)).toEqual([]);
  });

  it('Double Kill for two within its time, Conqueror for the third', () => {
    const { sim, w } = setup();
    breakCore(w, 1, 0);
    step(sim, (R.doubleSec - 1) * T);
    breakCore(w, 2, 0);
    step(sim);
    expect(has(w, 0)).toContain('double_kill');
    expect(has(w, 0)).not.toContain('conqueror');
    breakCore(w, 3, 0);
    step(sim);
    expect(has(w, 0)).toContain('conqueror');
    expect(w.players[0].stats.coreKills).toHaveLength(3);
  });

  it('Bounty Hunter while the victim is Most Wanted, not afterwards', () => {
    const { sim, w } = setup();
    w.players[1].mostWantedUntil = w.tick + 50;
    w.players[2].mostWantedUntil = w.tick;
    breakCore(w, 2, 3);
    breakCore(w, 1, 0);
    step(sim);
    expect(has(w, 0)).toContain('bounty_hunter');
    expect(has(w, 3)).not.toContain('bounty_hunter');
  });

  /** What a player had (cash, materials, army) `agoSec` before now, in dollars; nothing since. */
  function hadThen(w: World, pid: number, dollars: [number, number, number], agoSec: number = R.giant.agoSec): void {
    w.players[pid].stats.history = [[w.tick - agoSec * T, ...dollars.map((d) => d * MILLI)], [w.tick - T, 0, 0, 0]];
  }

  it('Giant Slayer for somebody who was well ahead some minutes before the fall, when their army still stood', () => {
    const { sim, w } = setup();
    const { pct, minWorth } = R.giant;
    const far = (minWorth * pct) / 100;
    hadThen(w, 0, [minWorth, 0, 0]);
    hadThen(w, 1, [100, 200, far - 300]);
    hadThen(w, 2, [minWorth, 0, 0]);
    hadThen(w, 3, [far - 1, 0, 0]);
    breakCore(w, 1, 0);
    breakCore(w, 3, 2);
    step(sim);
    expect(has(w, 0)).toContain('giant_slayer');
    expect(has(w, 2)).toContain('base_breaker');
    expect(has(w, 2)).not.toContain('giant_slayer');
  });

  it('nobody is a giant with next to nothing, or before there is anything to compare', () => {
    const { sim, w } = setup();
    hadThen(w, 0, [0, 0, 0]);
    hadThen(w, 1, [R.giant.minWorth - 1, 0, 0]);
    hadThen(w, 2, [0, 0, 0], R.giant.agoSec - 1);
    hadThen(w, 3, [R.giant.minWorth * 10, 0, 0], R.giant.agoSec - 1);
    breakCore(w, 1, 0);
    breakCore(w, 3, 2);
    step(sim);
    for (const pid of [0, 2]) {
      expect(has(w, pid)).toContain('base_breaker');
      expect(has(w, pid)).not.toContain('giant_slayer');
    }
  });

  it('Untouchable for a Core that cost few units, counted from the start or from your last Core', () => {
    const { sim, w } = setup();
    mow(w, 0, 3, R.untouchableUnits);
    mow(w, 2, 3, R.untouchableUnits - 1);
    step(sim);
    breakCore(w, 1, 0);
    step(sim);
    expect(has(w, 0)).toContain('base_breaker');
    expect(has(w, 0)).not.toContain('untouchable');
    // What the last Core cost doesn't count against the next one.
    breakCore(w, 3, 0);
    step(sim);
    expect(has(w, 0)).toContain('untouchable');
    const other = setup();
    mow(other.w, 2, 3, R.untouchableUnits - 1);
    step(other.sim);
    breakCore(other.w, 1, 2);
    step(other.sim);
    expect(has(other.w, 2)).toContain('untouchable');
  });

  it('Payback for the one who broke your Core; Back from the Dead for the reboot in between', () => {
    const { sim, w } = setup({ keepNeutrals: true, settings: { exileProtocol: true } });
    breakCore(w, 0, 1);
    step(sim);
    expect(w.players[0].exile).not.toBeNull();
    expect(has(w, 0)).toEqual([]);
    const site = [...w.structures.values()].find((s) => s.site?.type === 'derelict_core')!;
    placeUnit(commander(sim, 0), site.tx - 1, site.ty + 1);
    step(sim, 12 * T);
    expect(core(sim, 0)).toBeDefined();
    expect(has(w, 0)).toEqual(['back_from_the_dead']);
    w.players[1].exileUsed = true;
    w.players[2].exileUsed = true;
    breakCore(w, 2, 0);
    step(sim);
    expect(has(w, 0)).not.toContain('payback');
    breakCore(w, 1, 0);
    step(sim);
    expect(has(w, 0)).toContain('payback');
  });

  it('Close Call when the Core was almost gone and is safe again', () => {
    const { sim, w } = setup();
    const c = core(sim, 0);
    c.hp = Math.floor((c.maxHp * (R.closeCall.underPct + 2)) / 100);
    step(sim, T);
    c.hp = c.maxHp;
    step(sim, T);
    expect(has(w, 0)).toEqual([]);
    c.hp = Math.floor((c.maxHp * (R.closeCall.underPct - 2)) / 100);
    step(sim, T);
    c.hp = Math.floor((c.maxHp * (R.closeCall.safePct - 5)) / 100);
    step(sim, T);
    expect(has(w, 0)).toEqual([]);
    c.hp = Math.floor((c.maxHp * (R.closeCall.safePct + 1)) / 100);
    step(sim, T);
    expect(has(w, 0)).toEqual(['close_call']);
  });
});

describe('medals for fights', () => {
  it('First Blood goes to one player only, for an enemy player’s unit', () => {
    const { sim, w } = setup();
    const guard = spawnUnit(w, 'rifleman', -1, 90 * SUB, 90 * SUB);
    damageEntity(w, guard, 10_000, { type: 'bullet', attackerId: GONE, attackerOwner: 2, trueDamage: true });
    step(sim);
    expect(has(w, 2)).toEqual([]);
    mow(w, 1, 0, 1);
    step(sim);
    mow(w, 1, 3, 1);
    step(sim);
    expect(has(w, 0)).toEqual(['first_blood']);
    expect(has(w, 3)).toEqual([]);
  });

  it('Massacre for many units in a short time', () => {
    const { sim, w } = setup();
    const { kills, sec } = R.massacre;
    mow(w, 1, 0, kills - 1);
    step(sim, sec * T + 1);
    mow(w, 1, 0, 1);
    step(sim);
    expect(has(w, 0)).not.toContain('massacre');
    mow(w, 1, 0, kills - 1);
    step(sim);
    expect(has(w, 0)).toContain('massacre');
  });

  it('Ace when one commander shoots down another', () => {
    const { sim, w } = setup();
    const mine = spawnUnit(w, 'commander_t1', 0, 100 * SUB, 100 * SUB);
    const theirs = spawnUnit(w, 'commander_t1', 1, 102 * SUB, 100 * SUB);
    damageEntity(w, theirs, 10_000, { type: 'bullet', attackerId: mine.id, attackerOwner: 0, trueDamage: true });
    const other = spawnUnit(w, 'commander_t1', 1, 104 * SUB, 100 * SUB);
    damageEntity(w, other, 10_000, { type: 'bullet', attackerId: GONE, attackerOwner: 2, trueDamage: true });
    step(sim);
    expect(has(w, 0)).toContain('ace');
    expect(has(w, 2)).not.toContain('ace');
  });

  it('Living Legend for one unit that has destroyed many', () => {
    const { sim, w } = setup();
    const u = spawnUnit(w, 'battle_tank', 0, 60 * SUB, 140 * SUB);
    const second = spawnUnit(w, 'battle_tank', 0, 62 * SUB, 140 * SUB);
    mow(w, 1, 0, R.legendKills - 1, u.id);
    mow(w, 1, 0, R.legendKills - 1, second.id);
    step(sim);
    expect([u.kills, second.kills]).toEqual([R.legendKills - 1, R.legendKills - 1]);
    expect(has(w, 0)).not.toContain('living_legend');
    mow(w, 1, 0, 1, u.id);
    step(sim);
    expect(has(w, 0)).toContain('living_legend');
  });
});

describe('medals for thieves', () => {
  it('Grave Robber for a Vault that somebody else fought for', () => {
    const { sim, w } = setup();
    rich(w, 1);
    breakCore(w, 1, 0);
    step(sim);
    const vault = [...w.pickups.values()].find((p) => p.kind === 'vault')!;
    grantPickup(w, vault, 2);
    expect(has(w, 2)).toEqual(['grave_robber']);
    // Your own prize is no theft, nor is a Vault that nobody won.
    rich(w, 3);
    breakCore(w, 3, 0);
    step(sim);
    grantPickup(w, [...w.pickups.values()].find((p) => p.kind === 'vault')!, 0);
    expect(has(w, 0)).not.toContain('grave_robber');
    const nobodys = spawnVault(w, 100 * SUB, 100 * SUB, 1000, {}, 3)!;
    grantPickup(w, nobodys, 0);
    expect(has(w, 0)).not.toContain('grave_robber');
  });

  it('Highwayman for a supply bundle', () => {
    const { w } = setup();
    const pr = { id: 1, owner: 1, target: 0, x: 0, y: 0, hp: 50, cargo: { mat: 'iron', milli: 40_000 } } as unknown as Projectile;
    bundleDown(w, pr, 0);
    expect(has(w, 0)).toEqual(['highwayman']);
  });
});

describe('who hears about a medal', () => {
  const medals = (w: World, pid: number, ev: SimEvent[]) => filterEvents(w, pid, w.players[pid].team, ev).flatMap((e) => (e.t === 'medal' ? [`${e.player}:${e.id}`] : []));

  it('everybody about the greatest of the deeds the feed tells them anyway, only you about the rest', () => {
    const { sim, w } = setup();
    w.players[1].mostWantedUntil = w.tick + 50;
    breakCore(w, 1, 0);
    const ev = step(sim);
    const mine = medals(w, 0, ev);
    expect(mine).toEqual(expect.arrayContaining(['0:base_breaker', '0:bounty_hunter', '0:untouchable']));
    // One line in everybody else's feed, not three.
    expect(medals(w, 2, ev)).toEqual(['0:untouchable']);
    const c = core(sim, 0);
    c.hp = 1;
    step(sim, T);
    c.hp = c.maxHp;
    const quiet = step(sim, T);
    expect(medals(w, 0, quiet)).toEqual(['0:close_call']);
    expect(medals(w, 2, quiet)).toEqual([]);
  });

  it('a medal that everybody hears about always follows from something in the feed', () => {
    const open = MEDAL_IDS.filter((id) => MEDALS[id].open);
    expect(open.sort()).toEqual(['base_breaker', 'bounty_hunter', 'conqueror', 'double_kill', 'first_blood', 'giant_slayer', 'payback', 'untouchable']);
  });

  it('the results list them with their times', () => {
    const { sim, w } = setup();
    step(sim, 30 * T);
    breakCore(w, 1, 0);
    step(sim);
    const s = matchSummary(w).players[0];
    expect(s.cores).toBe(1);
    expect(s.medals.map((m) => m.id)).toEqual(expect.arrayContaining(['base_breaker', 'untouchable']));
    for (const m of s.medals) expect(m.sec).toBe(Math.floor((w.tick - w.touchdownTick) / T));
  });

  it('none with the switch off, and nothing else changes', () => {
    const { sim, w } = setup({ settings: { medals: false } });
    breakCore(w, 1, 0);
    mow(w, 2, 0, R.massacre.kills);
    const ev = step(sim, T);
    expect(ev.some((e) => e.t === 'medal')).toBe(false);
    expect(has(w, 0)).toEqual([]);
    expect(player(sim, 0).stats.coreKills).toHaveLength(1);
  });
});
