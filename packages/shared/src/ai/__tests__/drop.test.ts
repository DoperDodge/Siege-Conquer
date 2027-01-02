// Where bots drop (§4.1 to §4.3): next to gold, each at a time of its own, as secretly as everybody else.
import { describe, expect, it } from 'vitest';
import '../../index';
import { AI, BOT_LEVELS, type BotLevel } from '../../data/ai';
import { CORE_SIZE, DROP_PHASE_SEC, DROP_RESOLVE_SEC } from '../../data/constants';
import { allMapDefs } from '../../data/registry';
import { Ore } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { TICK_RATE } from '../../math/fixed';
import { Sim } from '../../sim/sim';
import { defaultSettings } from '../../sim/settings';
import { isLandable } from '../../sim/systems/matchflow';
import type { Player, World } from '../../sim/types';
import { attachBots } from '../runner';
import { dropSpots, dropTimes } from '../spots';

const T = TICK_RATE;
const FACTIONS: FactionId[] = ['bulwark', 'voltwrights', 'starfall', 'cipher'];

interface Seat {
  level?: BotLevel;
  team?: number;
  human?: boolean;
}

/** A match in its drop phase, bots attached. */
function drop(seed: number, seats: Seat[], mapId = 'scrapyard_bowl'): { sim: Sim; w: World } {
  const sim = new Sim({
    seed,
    mapId,
    settings: defaultSettings({ mapId, maxPlayers: seats.length }),
    players: seats.map((s, id) => ({ id, name: `P${id}`, faction: FACTIONS[id], team: s.team ?? id, color: id, isBot: !s.human, botLevel: s.level ?? ('normal' as const) })),
  });
  attachBots(sim);
  return { sim, w: sim.world };
}

function run(sim: Sim, ticks: number): void {
  for (let i = 0; i < ticks; i++) sim.step();
}

const bots = (n: number): Seat[] => Array.from({ length: n }, () => ({}));
const gap = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
const landed = (p: Player): { x: number; y: number } => ({ x: p.stats.dropX!, y: p.stats.dropY! });

describe('where to drop', () => {
  for (const def of allMapDefs()) {
    it(`finds good places on ${def.id}, enough for everybody`, () => {
      const { w } = drop(1, bots(Math.min(4, def.players.max)), def.id);
      const spots = dropSpots(w);
      expect(spots.length).toBeGreaterThanOrEqual(def.players.max);
      for (const a of spots) {
        expect(isLandable(w, a.x - CORE_SIZE / 2, a.y - CORE_SIZE / 2), `${a.x},${a.y}`).toBe(true);
        for (const b of spots) if (a !== b) expect(gap(a, b)).toBeGreaterThanOrEqual(AI.spots.apartTiles);
        let gold = 0;
        for (let i = 0; i < w.map.ore.length; i++) if (w.map.ore[i] === Ore.Gold && gap(a, { x: i % w.map.width, y: Math.floor(i / w.map.width) }) <= 20) gold++;
        expect(gold, `gold near ${a.x},${a.y}`).toBeGreaterThan(12); // a vein
      }
    });
  }
});

describe('bots in the drop phase', () => {
  it('put a pin down, lock it in at a time that fits their level, and land there', () => {
    const levels: BotLevel[] = ['easy', 'normal', 'hard', 'brutal'];
    const { sim, w } = drop(5, levels.map((level) => ({ level })));
    const pinned = levels.map(() => -1);
    const locked = levels.map(() => -1);
    for (let i = 0; i < DROP_PHASE_SEC * T; i++) {
      for (const p of w.players) {
        if (pinned[p.id] < 0 && p.dropPick) pinned[p.id] = w.tick;
        if (locked[p.id] < 0 && p.dropPick && p.dropPick.lockTick >= 0) locked[p.id] = w.tick;
      }
      sim.step();
    }
    const places = dropSpots(w);
    levels.forEach((level, i) => {
      const [from, to] = BOT_LEVELS[level].dropSec;
      expect(pinned[i], level).toBeGreaterThan(0);
      expect(pinned[i], level).toBeLessThan(locked[i]);
      expect(locked[i], level).toBeGreaterThanOrEqual(from * T);
      expect(locked[i], level).toBeLessThanOrEqual(to * T + 1);
      expect(locked[i], level).toBe(dropTimes(w, i, BOT_LEVELS[level]).lock + 1);
      expect(places.some((a) => gap(a, w.players[i].dropPick!) === 0), level).toBe(true);
    });
    run(sim, DROP_RESOLVE_SEC * T + 2);
    expect(w.phase).toBe('grace');
    for (const p of w.players) {
      if (!p.dropRerouted) expect(gap(landed(p), p.dropPick!)).toBe(0);
      // Sent elsewhere only because somebody was faster (§4.3).
      else expect(w.players.some((q) => q !== p && q.dropPick!.lockTick <= p.dropPick!.lockTick && gap(landed(q), p.dropPick!) < 40)).toBe(true);
    }
    expect(w.players.filter((p) => !p.dropRerouted).length).toBeGreaterThan(0);
  });

  it('go somewhere else in another match, but not in the same one', () => {
    const pins = (seed: number): string => {
      const { sim, w } = drop(seed, bots(2));
      run(sim, DROP_PHASE_SEC * T - 1);
      return w.players.map((p) => `${p.dropPick!.x},${p.dropPick!.y}`).join(' ');
    };
    const all = [1, 2, 3, 4, 5, 6, 7, 8].map(pins);
    expect(new Set(all.map((s) => s.split(' ')[0])).size).toBeGreaterThan(2);
    expect(pins(3)).toBe(all[2]);
  });

  it('do not know what an enemy has picked (§4.1)', () => {
    const pin = (rival: { x: number; y: number } | null): { x: number; y: number } => {
      const { sim, w } = drop(2, [{}, { human: true }]);
      if (rival) {
        sim.command(1, { t: 'drop_pick', ...rival });
        sim.command(1, { t: 'drop_lock' });
      }
      run(sim, DROP_PHASE_SEC * T - 1);
      return { x: w.players[0].dropPick!.x, y: w.players[0].dropPick!.y };
    };
    const alone = pin(null);
    expect(pin(alone)).toEqual(alone); // right on top of it
  });

  it('drop beside a teammate, wherever that one goes', () => {
    const [near, far] = AI.spots.mateTiles;
    for (const seed of [1, 2, 3]) {
      const { sim, w } = drop(seed, [{ team: 0 }, { team: 0, human: true }, { team: 1 }, { team: 1 }], 'sandbox');
      // The human changes their mind while the bot is still thinking.
      const spots = dropSpots(w);
      const [first, last] = [spots[0], spots[spots.length - 1]];
      sim.command(1, { t: 'drop_pick', x: first.x, y: first.y });
      const at = dropTimes(w, 0, BOT_LEVELS.normal);
      run(sim, at.pick + 2);
      expect(gap(w.players[0].dropPick!, first)).toBeLessThanOrEqual(far);
      sim.command(1, { t: 'drop_pick', x: last.x, y: last.y });
      run(sim, DROP_PHASE_SEC * T - 1 - w.tick);
      expect(w.players[0].dropPick!.lockTick).toBeGreaterThan(0);
      for (const [a, b] of [[0, 1], [2, 3]]) {
        const d = gap(w.players[a].dropPick!, w.players[b].dropPick!);
        expect(d).toBeGreaterThanOrEqual(near);
        expect(d).toBeLessThanOrEqual(far);
      }
    }
  });
});
