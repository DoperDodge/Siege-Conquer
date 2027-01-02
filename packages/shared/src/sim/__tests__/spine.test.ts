import { describe, expect, it } from 'vitest';
import '../../index';
import { Sim } from '../sim';
import { defaultSettings } from '../settings';

function makeSim(seed = 1234, mapId = 'scrapyard_bowl') {
  return new Sim({
    seed,
    mapId,
    settings: defaultSettings({ skipDrop: true, mapId }),
    players: [
      { id: 0, name: 'A', faction: 'plunder', team: 0, color: 0 },
      { id: 1, name: 'B', faction: 'bulwark', team: 1, color: 1 },
    ],
  });
}

describe('sim spine', () => {
  it('creates a world with landed cores and commanders', () => {
    const sim = makeSim();
    const w = sim.world;
    expect(w.phase).toBe('grace');
    for (const p of w.players) {
      expect(p.coreId).toBeGreaterThan(0);
      expect(w.units.get(p.commanderId)).toBeTruthy();
    }
    const [a, b] = w.players.map((p) => w.structures.get(p.coreId)!);
    const dx = (a.tx - b.tx), dy = (a.ty - b.ty);
    expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(40 * 40);
  });

  it('is deterministic for the same seed', () => {
    const a = makeSim(7);
    const b = makeSim(7);
    for (let i = 0; i < 300; i++) {
      a.step();
      b.step();
      if (i % 100 === 0) expect(a.checksum()).toBe(b.checksum());
    }
    expect(a.checksum()).toBe(b.checksum());
  });

  it('generates the sandbox map', () => {
    const s = makeSim(3, 'sandbox');
    expect(s.world.map.width).toBe(256);
  });
});
