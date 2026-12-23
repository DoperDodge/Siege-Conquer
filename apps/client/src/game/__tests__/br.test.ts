// Battle-royale display rules (game/br.ts): ping brightness and echo (§6.2), Deep Scan pips, revealed Cores
// (§13.1, §13.6), the cache mini drop (§13.2), Battle Smoke fading (§13.7), pattern markers (§18.9).
import '@fallpoint/shared';
import { LOCATOR, TICK_RATE } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import type { PickupView, ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import {
  BOUNTY_GLYPH,
  ECHO_MS,
  ECHO_PERIOD_MS,
  MARKER_GLYPHS,
  MINI_DROP_H,
  MINI_DROP_TICKS,
  SMOKE_FADE_TICKS,
  THREAT_GLYPH,
  armyPips,
  cacheDropHeight,
  cacheInbound,
  coreReveal,
  echoRadius,
  markerGlyph,
  pingAgeMs,
  pingBright,
  pingIsThreat,
  smokeStage,
  surgeStage,
  zoneColor,
  type PingView,
} from '../br';

const ping = (o: Partial<PingView> = {}): PingView => ({ target: 1, x: 0, y: 0, r: 4096 * 20, tick: 1000, ...o });

describe('Locator pings (§6.2)', () => {
  it('are bright for 30 s, then faint until the next one', () => {
    const bright = LOCATOR.pingBrightSec * TICK_RATE;
    expect(pingBright(ping(), 1000)).toBe(true);
    expect(pingBright(ping(), 1000 + bright - 1)).toBe(true);
    expect(pingBright(ping(), 1000 + bright)).toBe(false);
  });

  it('echo out to the edge over ECHO_MS, every ECHO_PERIOD_MS', () => {
    expect(echoRadius(-1, 100)).toBe(-1);
    expect(echoRadius(0, 100)).toBe(2);
    expect(echoRadius(ECHO_MS / 2, 100)).toBe(50);
    expect(echoRadius(ECHO_MS - 1, 100)).toBe(100);
    expect(echoRadius(ECHO_MS, 100)).toBe(-1);
    expect(echoRadius(ECHO_PERIOD_MS + ECHO_MS / 2, 100)).toBe(50);
    expect(echoRadius(10, 2)).toBe(-1); // too small to echo
    expect(pingAgeMs(ping(), 1010)).toBe(500);
  });

  it('Deep Scan buckets become 1–4 pips; superweapon detections are threats', () => {
    expect(['Small', 'Medium', 'Large', 'Huge', undefined, 'x'].map(armyPips)).toEqual([1, 2, 3, 4, 0, 0]);
    expect(LOCATOR.armyBuckets.map((b) => armyPips(b.label))).toEqual([1, 2, 3, 4]);
    expect(pingIsThreat(ping({ kind: 'superweapon' }))).toBe(true);
    expect(pingIsThreat(ping({ kind: 'locator' }))).toBe(false);
  });
});

describe('revealed Cores (§13.1, §13.6)', () => {
  const view = (exposure: boolean, wanted: number): ViewSnapshot =>
    ({ exposure, players: [0, 1, 2].map((id) => ({ id, alive: true, placement: 0, connected: true, wanted: id === wanted })) }) as unknown as ViewSnapshot;
  it('Most Wanted marks that player’s Core for everyone; Exposure marks enemy Cores', () => {
    expect(coreReveal(view(false, 2), 2, true)).toBe('wanted');
    expect(coreReveal(view(false, 2), 2, false)).toBe('wanted'); // a wanted teammate (or you) too
    expect(coreReveal(view(false, 2), 1, true)).toBeNull();
    expect(coreReveal(view(true, -1), 1, true)).toBe('exposed');
    expect(coreReveal(view(true, -1), 0, false)).toBeNull();
    expect(coreReveal(view(true, 1), 1, true)).toBe('wanted'); // the bounty wins
    expect(coreReveal(view(true, 1), -1, true)).toBeNull(); // neutral
  });
});

describe('Orbital Cache mini drop (§13.2)', () => {
  const cache = (landTick: number, kind = 'cache') => ({ id: 1, kind, x: 0, y: 0, beacon: true, relic: false, claim: 0, landTick }) as PickupView;
  it('a cache is in the sky until its landing tick; other pickups never are', () => {
    expect(cacheInbound(cache(500), 499.5)).toBe(true);
    expect(cacheInbound(cache(500), 500)).toBe(false);
    expect(cacheInbound(cache(500, 'vault'), 100)).toBe(false);
  });
  it('the pod falls the last MINI_DROP_TICKS from MINI_DROP_H px, faster as it nears the ground', () => {
    expect(cacheDropHeight(500, 500 - MINI_DROP_TICKS - 1)).toBe(-1);
    expect(cacheDropHeight(500, 500 - MINI_DROP_TICKS)).toBe(MINI_DROP_H);
    expect(cacheDropHeight(500, 500)).toBe(-1);
    // Falling, and falling faster each tick (whole px: allow 1 px of rounding).
    let last = MINI_DROP_H;
    let lastStep = 0;
    for (let t = 500 - MINI_DROP_TICKS + 1; t < 500; t++) {
      const h = cacheDropHeight(500, t);
      expect(h).toBeLessThanOrEqual(last);
      expect(last - h).toBeGreaterThanOrEqual(lastStep - 1);
      lastStep = last - h;
      last = h;
    }
    expect(cacheDropHeight(500, 500 - MINI_DROP_TICKS + 1)).toBeGreaterThan(MINI_DROP_H - 2); // a slow start
    expect(cacheDropHeight(500, 499)).toBeLessThan(MINI_DROP_H / 10);
  });
});

describe('Overcharge Surges (D-BR-32)', () => {
  it('are announced, then under way from the first tick that pays until the last', () => {
    const g = { tx: 10, ty: 47, w: 2, h: 2, from: 600, until: 2400 };
    expect(surgeStage(null, 100)).toBeNull();
    expect([0, 599].map((t) => surgeStage(g, t))).toEqual(['soon', 'soon']);
    expect([600, 2399].map((t) => surgeStage(g, t))).toEqual(['on', 'on']);
    expect(surgeStage(g, 2400)).toBeNull();
  });
});

describe('the zones of an Afterlife Vote (D-BR-34)', () => {
  it('are brighter with the most votes, alone or together, but not without any', () => {
    const leads = (...votes: number[]) => votes.map((_, i) => zoneColor({ until: 900, zones: votes.map((n) => ({ x: 0, y: 0, votes: n })), mine: -1 }, i) === P.yellow);
    expect(leads(0, 0, 0)).toEqual([false, false, false]);
    expect(leads(1, 3, 2)).toEqual([false, true, false]);
    expect(leads(2, 0, 2)).toEqual([true, false, true]);
  });
});

describe('Battle Smoke (§13.7)', () => {
  it('thick, then thinning for the last 5 s, then gone', () => {
    expect(smokeStage(1000, 1000 - SMOKE_FADE_TICKS - 1)).toBe(0);
    expect(smokeStage(1000, 1000 - SMOKE_FADE_TICKS)).toBe(1);
    expect(smokeStage(1000, 999)).toBe(1);
    expect(smokeStage(1000, 1000)).toBe(2);
  });
});

describe('pattern markers (§18.9)', () => {
  it('12 distinct 5×5 glyphs, wrapping past 12', () => {
    expect(MARKER_GLYPHS).toHaveLength(12);
    const keys = new Set<string>();
    for (const g of MARKER_GLYPHS) {
      expect(g).toHaveLength(5);
      for (const row of g) expect(row).toMatch(/^[.#]{5}$/);
      expect(g.join('')).toContain('#');
      keys.add(g.join('|'));
    }
    expect(keys.size).toBe(12);
    expect(markerGlyph(13)).toBe(MARKER_GLYPHS[1]);
    expect(markerGlyph(-1)).toBe(MARKER_GLYPHS[11]);
    expect(THREAT_GLYPH).toHaveLength(5);
    expect(BOUNTY_GLYPH).toHaveLength(7);
  });
});
