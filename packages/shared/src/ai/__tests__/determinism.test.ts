// §25.1 / §26 M1: "run a 20-minute bot match twice with the same seed and inputs → identical checksums every
// 100 ticks." Both runs are stepped in lockstep so the first divergence is reported at its tick. A match that is won
// before the 20 minutes are up is followed by another one.
import { describe, expect, it } from 'vitest';
import '../../index';
import { CHECKSUM_EVERY, Sim } from '../../sim/sim';
import { defaultSettings } from '../../sim/settings';
import { attachBots } from '../runner';

const T = 20;

function botMatch(seed: number): Sim {
  const sim = new Sim({
    seed,
    mapId: 'sandbox',
    settings: defaultSettings({ skipDrop: true, mapId: 'sandbox', maxPlayers: 4 }),
    // Four-way free-for-all with mixed levels and factions: the most state to keep in step.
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

describe('determinism (§25.1)', () => {
  it('20 minutes of bot matches replay to identical checksums every 100 ticks', { timeout: 300_000 }, () => {
    const ticks = 20 * 60 * T;
    let compared = 0;
    for (let seed = 1234; compared * CHECKSUM_EVERY < ticks; seed++) {
      expect(seed).toBeLessThan(1238); // matches last many minutes: a handful is plenty
      const a = botMatch(seed);
      const b = botMatch(seed);
      for (let i = 1; compared * CHECKSUM_EVERY < ticks && a.world.phase !== 'ended'; i++) {
        a.step();
        b.step();
        if (i % CHECKSUM_EVERY !== 0) continue;
        const ca = a.checksum();
        const cb = b.checksum();
        if (ca !== cb) expect.fail(`checksums diverged at tick ${i} of seed ${seed}: ${ca} vs ${cb}`);
        compared++;
      }
      if (seed > 1234) continue;
      // Not vacuous: the bots actually played (bases, armies, fighting).
      const w = a.world;
      expect(w.players.every((p) => p.stats.commands > 50)).toBe(true);
      expect(w.players.reduce((n, p) => n + p.stats.unitsLost, 0)).toBeGreaterThan(30);
      expect(w.players.some((p) => p.stats.kills > 0)).toBe(true);
    }
    expect(compared).toBe(ticks / CHECKSUM_EVERY); // the full 20 minutes were played
  });

  it('different seeds play out differently', () => {
    const a = botMatch(1);
    const b = botMatch(2);
    for (let i = 0; i < 2000; i++) {
      a.step();
      b.step();
    }
    expect(a.checksum()).not.toBe(b.checksum());
  });
});
