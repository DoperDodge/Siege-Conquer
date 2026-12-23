// Skirmish setup → MatchInit, URL test hooks, layout/HUD scale formulas (§17.0, §18.1).
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { computeHudScale, detectLayout, deviceInfo } from '../layout';
import { DEFAULT_SKIRMISH, loadSkirmishSetup, parseUrlLaunch, rematchConfig, saveSkirmishSetup, skirmishToConfig } from '../skirmish';

describe('skirmishToConfig', () => {
  it('builds an FFA vs bots match with you as player 0', () => {
    const cfg = skirmishToConfig({ ...DEFAULT_SKIRMISH, mapId: 'sandbox', bots: 3, botLevel: 'hard', faction: 'brood', fog: 'explored' }, 42);
    expect(cfg.you).toBe(0);
    expect(cfg.bots).toBe(true);
    expect(cfg.init.seed).toBe(42);
    expect(cfg.init.mapId).toBe('sandbox');
    expect(cfg.init.players.length).toBe(4);
    expect(cfg.init.players[0]).toMatchObject({ id: 0, faction: 'brood', team: 0, color: 0 });
    expect(cfg.init.players.slice(1).every((p) => p.isBot && p.botLevel === 'hard')).toBe(true);
    expect(new Set(cfg.init.players.map((p) => p.team)).size).toBe(4);
    expect(cfg.init.settings).toMatchObject({ mapId: 'sandbox', fog: 'explored', skipDrop: false, maxPlayers: 4 });
    expect(skirmishToConfig({ ...DEFAULT_SKIRMISH, skipDrop: true }, 1).init.settings.skipDrop).toBe(true);
    // Same seed → same lobby.
    expect(skirmishToConfig({ ...DEFAULT_SKIRMISH, faction: 'random' }, 7)).toEqual(skirmishToConfig({ ...DEFAULT_SKIRMISH, faction: 'random' }, 7));
  });

  it('draws random factions without doubles, and none that you chose', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const mine = skirmishToConfig({ ...DEFAULT_SKIRMISH, bots: 3, faction: 'brood' }, seed).init.players.map((p) => p.faction);
      expect(mine[0]).toBe('brood');
      expect(new Set(mine).size).toBe(4);
      const any = skirmishToConfig({ ...DEFAULT_SKIRMISH, bots: 3, faction: 'random' }, seed).init.players.map((p) => p.faction);
      expect(new Set(any).size).toBe(4);
      seen.add(any[3]);
    }
    expect(seen.size).toBe(10);
  });

  it('caps bots by the map and falls back on unknown maps', () => {
    const cfg = skirmishToConfig({ ...DEFAULT_SKIRMISH, mapId: 'nope', bots: 7 }, 1);
    expect(cfg.init.mapId).toBe(DEFAULT_SKIRMISH.mapId);
    expect(cfg.init.players.length).toBeLessThanOrEqual(4);
  });
});

describe('rematchConfig', () => {
  it('is the same match with another seed, and leaves the old one alone', () => {
    // Random factions stay the ones that were rolled: it is a rematch, not a new lobby.
    const cfg = skirmishToConfig({ ...DEFAULT_SKIRMISH, bots: 3, faction: 'random', botLevel: 'hard' }, 42);
    const before = structuredClone(cfg);
    const again = rematchConfig(cfg, 7);
    expect(again.init.seed).toBe(7);
    expect({ ...again, init: { ...again.init, seed: 42 } }).toEqual(before);
    expect(cfg).toEqual(before);
    const seeds = new Set(Array.from({ length: 8 }, () => rematchConfig(cfg).init.seed));
    expect(seeds.size).toBeGreaterThan(1);
  });
});

describe('parseUrlLaunch', () => {
  it('reads the test hooks', () => {
    const l = parseUrlLaunch('?skirmish=1&map=sandbox&bots=2&seed=123&grace=0&speed=4&worker=0');
    expect(l).toMatchObject({ skirmish: true, bench: 0, seed: 123, noWorker: true, speed: 4 });
    expect(l.setup).toEqual({ mapId: 'sandbox', bots: 2, graceSec: 0 });
    expect(parseUrlLaunch('?bench=1000').bench).toBe(1000);
    expect(parseUrlLaunch('').skirmish).toBe(false);
    expect(parseUrlLaunch('?skirmish=1&drop=1').setup.skipDrop).toBe(false);
    expect(parseUrlLaunch('?skirmish=1&drop=0').setup.skipDrop).toBe(true);
    expect(parseUrlLaunch('?skirmish=1').setup.skipDrop).toBeUndefined();
  });
});

describe('skirmish setup storage', () => {
  const memory = (init: Record<string, string> = {}) => {
    const m = new Map(Object.entries(init));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m };
  };

  it('plays the drop phase by default (M3: the Orbital View)', () => {
    expect(DEFAULT_SKIRMISH.skipDrop).toBe(false);
    expect(loadSkirmishSetup(memory()).skipDrop).toBe(false);
  });

  it('round-trips a saved setup', () => {
    const store = memory();
    saveSkirmishSetup({ ...DEFAULT_SKIRMISH, bots: 3, skipDrop: true, mapId: 'sandbox' }, store);
    expect(loadSkirmishSetup(store)).toMatchObject({ bots: 3, skipDrop: true, mapId: 'sandbox' });
  });

  it('keeps v1 preferences but not the old skip-the-drop default', () => {
    const store = memory({ 'fallpoint.skirmish.v1': JSON.stringify({ ...DEFAULT_SKIRMISH, bots: 2, fog: 'off', skipDrop: true }) });
    expect(loadSkirmishSetup(store)).toMatchObject({ bots: 2, fog: 'off', skipDrop: false });
  });
});

describe('layout & scales', () => {
  it('picks layouts per §17.0', () => {
    expect(detectLayout({ touchPrimary: false, shortSide: 400 })).toBe('desktop');
    expect(detectLayout({ touchPrimary: true, shortSide: 390 })).toBe('phone');
    expect(detectLayout({ touchPrimary: true, shortSide: 834 })).toBe('tablet');
  });
  it('a tablet that shares its screen with another app goes by its window (D-CLIENT-50)', () => {
    const iPad = (windowW: number) => detectLayout(deviceInfo(true, 820, 1180, windowW));
    expect([iPad(820), iPad(1180), iPad(782)]).toEqual(['tablet', 'tablet', 'tablet']); // upright, lying down, two thirds
    expect([iPad(590), iPad(375)]).toEqual(['phone', 'phone']);
    expect(detectLayout(deviceInfo(true, 390, 844, 844))).toBe('phone');
    expect(detectLayout(deviceInfo(false, 1920, 1080, 500))).toBe('desktop');
  });
  it('computes hudScale per §18.1 on physical pixels', () => {
    expect(computeHudScale(1920, 1080)).toBe(3);
    expect(computeHudScale(2560, 1440)).toBe(4);
    expect(computeHudScale(3840, 2160)).toBe(6);
    expect(computeHudScale(2752, 2064)).toBe(4); // iPad Pro 13"
    expect(computeHudScale(2868, 1320)).toBe(3); // big phone, landscape
    expect(computeHudScale(800, 300)).toBe(1);
    expect(computeHudScale(1920, 1080, -1)).toBe(2);
    expect(computeHudScale(640, 360, -1)).toBe(1);
  });
});
