// §26 M3 acceptance: "A full Royale match with bots on Scrapyard Bowl runs start to finish." Four Normal bots, default
// rules, from the drop phase to the last Core standing. (That every §3.1 timer fires on its tick: sim timeline.test.ts.)
import { describe, expect, it } from 'vitest';
import '../../index';
import { DROP_PHASE_SEC, DROP_RESOLVE_SEC, EXILE } from '../../data/constants';
import type { FactionId } from '../../data/types';
import { TICK_RATE } from '../../math/fixed';
import { Sim } from '../../sim/sim';
import { defaultSettings } from '../../sim/settings';
import type { SimEvent } from '../../sim/types';
import { attachBots } from '../runner';

const T = TICK_RATE;
const MIN = 60 * T;

interface Seen {
  tick: number;
  ev: SimEvent;
}

describe('M3 end-to-end: four bots play a Royale match', () => {
  it('runs from the drop to a winner, and the bots play the battle royale layer', { timeout: 240_000 }, () => {
    const factions: FactionId[] = ['bulwark', 'voltwrights', 'starfall', 'cipher'];
    const sim = new Sim({
      seed: 3,
      mapId: 'scrapyard_bowl',
      settings: defaultSettings({ mapId: 'scrapyard_bowl', maxPlayers: 4 }),
      players: factions.map((faction, id) => ({ id, name: `P${id}`, faction, team: id, color: id, isBot: true, botLevel: 'normal' as const })),
    });
    attachBots(sim);
    const w = sim.world;
    const phases: [number, string][] = [[0, w.phase]];
    const seen: Seen[] = [];
    /** Structure and unit kinds each player ever had. */
    const built = factions.map(() => new Set<string>());
    const start = (DROP_PHASE_SEC + DROP_RESOLVE_SEC) * T;
    while (w.phase !== 'ended' && w.tick < start + 45 * MIN) {
      for (const ev of sim.step()) if (ev.t === 'vox' || ev.t === 'eliminated' || ev.t === 'kill') seen.push({ tick: w.tick, ev });
      if (phases[phases.length - 1][1] !== w.phase) phases.push([w.tick, w.phase]);
      if (w.tick % MIN === 0) for (const s of w.structures.values()) if (s.owner >= 0 && s.state === 'active') built[s.owner].add(s.def);
    }
    const heard = (line: string) => new Set(seen.flatMap(({ ev }) => (ev.t === 'vox' && ev.line === line ? [ev.to] : [])));

    // Start to finish: every phase in order, one player left at the end of a Small map's match, everybody ranked.
    expect(phases.map(([, p]) => p)).toEqual(['drop', 'landing', 'grace', 'live', 'ended']);
    expect(w.touchdownTick).toBe(start);
    const alive = w.players.filter((p) => p.alive);
    expect(alive).toHaveLength(1);
    expect(w.winnerTeam).toBe(alive[0].team);
    expect(w.players.map((p) => p.placement).sort()).toEqual([1, 2, 3, 4]);
    expect(alive[0].placement).toBe(1);

    // Everybody else lost their Core to another player, in the live phase, and was out for good only once: at the first
    // loss as long as a Derelict Core is open they get a second chance (§13.5).
    const out = seen.flatMap(({ tick, ev }) => (ev.t === 'eliminated' ? [{ tick, ...ev }] : []));
    expect(out).toHaveLength(3);
    for (const o of out) {
      expect(o.tick).toBeGreaterThan(start + w.settings.graceSec * T);
      expect(o.by, `who beat P${o.player}`).toBeGreaterThanOrEqual(0);
      expect(o.by).not.toBe(o.player);
    }
    const exiles = seen.flatMap(({ tick, ev }) => (ev.t === 'kill' && ev.what === 'exile' ? [{ tick, player: ev.victim }] : []));
    expect(exiles.length).toBeGreaterThan(0);
    for (const e of exiles) {
      const end = out.find((o) => o.player === e.player)?.tick ?? Infinity;
      if (!heard('Core rebooted.').has(e.player)) expect(end).toBeLessThanOrEqual(e.tick + EXILE.durationSec * T + 1);
    }

    // They play the layer on top: Locators, caches or Vaults, Guardians at home, and every one of them fights: a kill for
    // every two minutes of war it was in (in 16 matches the least was one a minute; whoever is out early has fewer).
    for (const p of w.players) {
      const war = ((p.eliminatedTick < 0 ? w.tick : p.eliminatedTick) - start) / MIN - w.settings.graceSec / 60;
      expect([...built[p.id]].some((d) => d === 'locator_array') || p.eliminatedTick < start + 10 * MIN, `P${p.id} Locator`).toBe(true);
      expect(built[p.id].has('guardian_bay'), `P${p.id} Guardians`).toBe(true);
      expect(p.stats.kills, `P${p.id} kills in ${Math.round(war)} min of war`).toBeGreaterThan(war / 2);
    }
    expect(heard('Cache secured.').size + heard('Relic acquired.').size + heard('Reinforcements have arrived.').size).toBeGreaterThan(1);
  });
});
