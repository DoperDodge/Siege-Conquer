// An offline match after you are out (§13.10): the real sim behind the real transport, client and controller. Your view
// runs on for a moment, then you see through whoever took you out, or whoever you ask for, until the match ends.
import { TICK_RATE } from '@fallpoint/shared';
import { SPECTATE } from '@fallpoint/shared/data/constants';
import type { World } from '@fallpoint/shared/sim/types';
import { describe, expect, it } from 'vitest';
import { GameClient } from '../../game/client';
import { GameController } from '../../game/controller';
import { NO_INSETS } from '../../game/layout';
import { DEFAULT_SETTINGS } from '../../game/settings';
import { DEFAULT_SKIRMISH, skirmishToConfig } from '../../game/skirmish';
import { createClientState } from '../../game/state';
import { MainThreadTransport } from '../localTransport';

const HOLD = SPECTATE.holdSec * TICK_RATE;

function match() {
  let now = 0;
  const transport = new MainThreadTransport(skirmishToConfig({ ...DEFAULT_SKIRMISH, mapId: 'scrapyard_bowl', bots: 3, skipDrop: true }, 7), { manual: true });
  const state = createClientState(DEFAULT_SETTINGS, 'desktop', { w: 1280, h: 720, cssW: 1280, cssH: 720, dpr: 1, safe: NO_INSETS }, 2, 2);
  const client = new GameClient({ transport, state, now: () => now });
  const ctl = new GameController(client);
  const w = (transport as unknown as { runner: { sim: { world: World } } }).runner.sim.world;
  /** `n` ticks in snapshots of `per`, a frame after each. */
  const run = (n: number, per = 1) => {
    for (let i = 0; i < n; i += per) {
      transport.step(per);
      now += per * 50;
      client.beginFrame(now);
      ctl.update(now, per * 50);
    }
  };
  /** `by` destroys the Core of `pid` for good. */
  const fell = (pid: number, by: number) => {
    const core = w.structures.get(w.players[pid].coreId)!;
    w.players[pid].exileUsed = true;
    core.damageLog = [{ attacker: 0, owner: by, amount: core.hp, tick: w.tick }];
    core.hp = 0;
    run(1);
    expect(w.players[pid].alive).toBe(false);
  };
  run(40, 2);
  return { transport, state, client, w, run, fell };
}

describe('an offline match after you are out', () => {
  it('shows your end, then whoever took you out, then whoever you ask for, live', () => {
    const t = match();
    const { client, state, w } = t;
    const options = () => client.view!.you.spectate!.options;
    expect([client.me, state.spectate]).toEqual([0, null]);
    t.fell(0, 2);
    // Your own view: everyone left is a bot, so nobody needs to be shown late.
    expect([client.me, client.view!.you.alive]).toEqual([0, false]);
    expect(options()).toEqual([2, 1, 3].map((player) => ({ player, behind: 0 })));
    expect(client.view!.you.spectate).toMatchObject({ placement: 4, behind: 0, until: w.tick + HOLD });
    t.run(HOLD - 1);
    expect(client.me).toBe(0);
    // A catch-up of several ticks can span the change.
    t.run(5, 5);
    expect([client.me, client.self]).toEqual([2, 0]);
    expect(client.relation(2)).toBe('own');
    expect(client.core()?.owner).toBe(2);
    const core = client.core()!;
    expect(client.fog![(core.ty + 1) * client.info!.mapW + core.tx + 1]).toBeGreaterThan(0);
    expect(state.camera.follow).toBe(true);
    expect(client.view!.tick).toBe(w.tick);

    client.intents.emit({ t: 'Spectate', step: 1 });
    expect(state.spectate!.pick).toBe(1);
    t.run(1);
    expect([client.me, state.spectate!.pick]).toEqual([1, -1]);
    // They fall: their end first, then whoever took them out.
    t.fell(1, 3);
    expect(state.banners.at(-1)).toMatchObject({ sub: 'ELIMINATED #3 OF 4' });
    expect(client.me).toBe(1);
    t.run(HOLD);
    expect(client.me).toBe(3);
    client.destroy();
  });

  it('gives the end of the match back to you, with the whole summary', () => {
    const t = match();
    const { client, state } = t;
    t.fell(0, 2);
    t.run(HOLD);
    expect(client.me).toBe(2);
    t.fell(1, 2);
    t.fell(3, 2);
    expect(client.view!.phase).toBe('ended');
    expect([client.me, state.spectate, client.view!.you.spectate]).toEqual([0, null, null]);
    expect(client.summary?.players.map((p) => p.placement)).toEqual([4, 3, 1, 2]);
    expect(state.finale).toMatchObject({ won: false, winner: 2 });
    client.destroy();
  });

  it('answers nobody who still plays', () => {
    const t = match();
    t.transport.send({ t: 'spectate', player: 2 });
    t.run(2);
    expect([t.client.me, t.client.view!.you.spectate]).toEqual([0, null]);
    expect(t.w.players[0].watch).toBeNull();
    t.client.destroy();
  });
});
