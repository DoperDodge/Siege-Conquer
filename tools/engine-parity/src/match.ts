// The reference bot match for engine-parity checks (§25.1): a four-way free-for-all with mixed levels and
// factions, the same shape as the Node determinism test. It runs unchanged in Node and in a browser bundle.
import { CHECKSUM_EVERY, defaultSettings, Sim } from '@fallpoint/shared';
import { attachBots } from '@fallpoint/shared/ai/runner';

export function botMatch(seed: number): Sim {
  const sim = new Sim({
    seed,
    mapId: 'sandbox',
    settings: defaultSettings({ skipDrop: true, mapId: 'sandbox', maxPlayers: 4 }),
    players: [
      { id: 0, name: 'Red', faction: 'bulwark', team: 0, color: 0, isBot: true, botLevel: 'hard' },
      { id: 1, name: 'Blue', faction: 'voltwrights', team: 1, color: 1, isBot: true, botLevel: 'normal' },
      { id: 2, name: 'Green', faction: 'plunder', team: 2, color: 2, isBot: true, botLevel: 'easy' },
      { id: 3, name: 'Gold', faction: 'brood', team: 3, color: 3, isBot: true, botLevel: 'brutal' },
    ],
  });
  attachBots(sim);
  return sim;
}

export interface ParityRun {
  /** World checksum every CHECKSUM_EVERY ticks. */
  checksums: number[];
  /** Enough of the end state to show the match wasn't vacuous. */
  units: number;
  kills: number;
  commands: number;
}

/** Play `ticks` ticks of the reference match and record the checksum trail. */
export function parityRun(seed: number, ticks: number): ParityRun {
  const sim = botMatch(seed);
  const checksums: number[] = [];
  for (let i = 1; i <= ticks; i++) {
    sim.step();
    if (i % CHECKSUM_EVERY === 0) checksums.push(sim.checksum());
    if (sim.world.phase === 'ended') break;
  }
  const w = sim.world;
  let units = 0;
  for (const u of w.units.values()) if (u.owner >= 0) units++;
  return {
    checksums,
    units,
    kills: w.players.reduce((n, p) => n + p.stats.kills, 0),
    commands: w.players.reduce((n, p) => n + p.stats.commands, 0),
  };
}
