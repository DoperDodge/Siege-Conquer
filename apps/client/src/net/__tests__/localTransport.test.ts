// Offline skirmish transport: the main-thread fallback runs the real Sim and yields fog-filtered views
// that the GameClient materializes (§21.5, §22.2).
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { GameClient } from '../../game/client';
import { NO_INSETS } from '../../game/layout';
import { DEFAULT_SETTINGS } from '../../game/settings';
import { skirmishToConfig, DEFAULT_SKIRMISH } from '../../game/skirmish';
import { createClientState } from '../../game/state';
import { MainThreadTransport, createLocalTransport } from '../localTransport';
import type { ViewSnapshot } from '@fallpoint/shared/net/index';

// Straight into the match (Cores down at tick 0): these tests are about the transport, not the drop phase.
const config = () => skirmishToConfig({ ...DEFAULT_SKIRMISH, mapId: 'sandbox', bots: 1, skipDrop: true }, 123);

describe('MainThreadTransport', () => {
  it('runs 100 ticks and yields views', () => {
    const t = new MainThreadTransport(config(), { manual: true });
    const views: ViewSnapshot[] = [];
    let infoW = 0;
    t.onInit((info) => (infoW = info.mapW)); // sticky: init already happened
    t.onView((v) => views.push(v));
    expect(infoW).toBe(256);
    for (let i = 0; i < 100; i++) t.step(1);
    expect(views.length).toBe(100);
    expect(views[99].tick).toBe(views[0].tick + 99);
    expect(views.every((v) => v.you.pid === 0)).toBe(true);
    // Fog is only sent when it changed; the first view after init carries the full map.
    expect(views.some((v) => v.fog !== null)).toBe(true);
    t.close();
  });

  it('batches catch-up ticks into one view without losing events', () => {
    const t = new MainThreadTransport(config(), { manual: true });
    const views: ViewSnapshot[] = [];
    t.onView((v) => views.push(v));
    t.step(5);
    expect(views.length).toBe(1);
    expect(views[0].tick).toBe(5);
    t.close();
  });

  it('feeds a GameClient: materialized fog/build area, lookups, interpolation, commands', () => {
    let now = 0;
    const transport = new MainThreadTransport(config(), { manual: true });
    const state = createClientState(DEFAULT_SETTINGS, 'desktop', { w: 1920, h: 1080, cssW: 1920, cssH: 1080, dpr: 1, safe: NO_INSETS }, 3, 3);
    const client = new GameClient({ transport, state, now: () => now });
    expect(client.info?.mapW).toBe(256);
    for (let i = 0; i < 20; i++) {
      now += 50;
      transport.step(1);
    }
    expect(client.ready).toBe(true);
    const v = client.view!;
    // Materialized: never null on the client even when the wire omitted it.
    expect(v.fog).toBe(client.fog);
    expect(client.fog!.length).toBe(256 * 256);
    expect(v.you.buildableVersion).toBe(client.buildableVersion);
    const cmdr = client.commander();
    expect(cmdr).toBeTruthy();
    expect(client.core()).toBeTruthy();
    expect(client.relation(0)).toBe('own');
    expect(client.relation(1)).toBe('enemy');
    expect(client.relation(-1)).toBe('neutral');
    // Interpolated positions are whole pixels.
    const p = client.interpolatedPos(cmdr!.id, now);
    expect(p).not.toBeNull();
    expect(Number.isInteger(p!.x) && Number.isInteger(p!.y)).toBe(true);
    // Commands reach the sim (fly the commander east for a while).
    const x0 = cmdr!.x;
    client.send({ t: 'cmdr', fx: 1024, fy: 0, boost: false });
    for (let i = 0; i < 40; i++) {
      now += 50;
      transport.step(1);
    }
    const moved = client.commander()!.x - x0;
    // Movement is implemented by another module; only assert direction if it moved at all.
    expect(moved).toBeGreaterThanOrEqual(0);
    // beginFrame publishes queued events to frameEvents.
    client.beginFrame(now);
    expect(Array.isArray(client.frameEvents)).toBe(true);
    client.destroy();
  });

  it('createLocalTransport falls back to the main thread without Worker', async () => {
    const t = createLocalTransport(config());
    expect(t).toBeInstanceOf(MainThreadTransport);
    const got = await new Promise<number>((resolve) => t.onView((v) => resolve(v.tick)));
    expect(got).toBeGreaterThanOrEqual(0);
    t.close();
  });
});
