// §26 M1 acceptance: "Sandbox vs. a simple AI using common units only … Build → harvest → produce → fight
// loop works end to end." Two bots play on the real (non-flattened) sandbox map until their armies have met. (Whole
// matches, to the last Core: royale.test.ts. Two equal bots 200 tiles apart can wear each other down for hours.)
import { describe, expect, it } from 'vitest';
import '../../index';
import { rosterFor, structureRole, unitRole } from '../../data/registry';
import { Sim } from '../../sim/sim';
import { defaultSettings } from '../../sim/settings';
import type { World } from '../../sim/types';
import { attachBots } from '../runner';

const T = 20;
const MIN = 60 * T;

function botMatch(seed: number): Sim {
  const sim = new Sim({
    seed,
    mapId: 'sandbox',
    settings: defaultSettings({ skipDrop: true, mapId: 'sandbox' }),
    players: [
      { id: 0, name: 'Red', faction: 'bulwark', team: 0, color: 0, isBot: true, botLevel: 'normal' },
      { id: 1, name: 'Blue', faction: 'voltwrights', team: 1, color: 1, isBot: true, botLevel: 'normal' },
    ],
  });
  attachBots(sim);
  return sim;
}

const activeRoles = (w: World, pid: number): Set<string> => {
  const out = new Set<string>();
  for (const s of w.structures.values()) if (s.owner === pid && s.state === 'active') out.add(structureRole(s.def));
  return out;
};

describe('M1 end-to-end: bot vs bot on the sandbox', () => {
  it('builds, harvests, produces and fights', { timeout: 120_000 }, () => {
    const sim = botMatch(7);
    const w = sim.world;
    const produced = [new Set<string>(), new Set<string>()];
    const unitIds = [new Set<number>(), new Set<number>()];
    let base: { roles: Set<string>[]; harvesters: number[]; earned: number[] } | null = null;
    while (w.phase !== 'ended' && w.tick < 16 * MIN) {
      sim.step();
      if (w.tick % 100 === 0) {
        for (const u of w.units.values()) {
          if (u.owner < 0 || u.owner > 1 || u.isCommander) continue;
          produced[u.owner].add(unitRole(u.def));
          unitIds[u.owner].add(u.id);
        }
      }
      if (w.tick === 7 * MIN) {
        base = {
          roles: [activeRoles(w, 0), activeRoles(w, 1)],
          harvesters: w.players.map((p) => p.harvesters),
          earned: w.players.map((p) => p.stats.cashEarned),
        };
      }
    }
    // Build: by 7:00 (before the first waves get across the map) both bots run a full T1 base.
    expect(base).not.toBeNull();
    for (const pid of [0, 1]) {
      for (const r of ['barracks', 'refinery', 'war_factory', 'power_node', 'wind_turbine']) expect(base!.roles[pid].has(r), `P${pid} ${r}`).toBe(true);
      // Harvest: at least two Harvesters and income well beyond the $3/s stipend.
      expect(base!.harvesters[pid]).toBeGreaterThanOrEqual(2);
      expect(base!.earned[pid]).toBeGreaterThan(5_000_000); // $5,000 (the stipend alone is $1,260)
    }
    // Produce: a real army out of both factories, of the units its faction has (Guardians at home, §10.3).
    const army = [
      ['shieldwall', 'mortar_team', 'rampart_walker'],
      ['rifleman', 'rocket_trooper', 'battle_tank'],
    ];
    for (const { id: pid, faction } of w.players) {
      expect(unitIds[pid].size).toBeGreaterThan(30);
      for (const r of army[pid]) expect(produced[pid].has(r), `P${pid} ${r}`).toBe(true);
      const allowed = rosterFor(faction).map(unitRole);
      for (const r of produced[pid]) expect(allowed, `P${pid}`).toContain(r);
    }
    // Fight: whole waves have met, and both sides have paid for it.
    for (const p of w.players) expect(p.stats.kills, p.name).toBeGreaterThan(20);
  });
});
