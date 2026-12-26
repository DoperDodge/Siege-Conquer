// Out of the match (§13.10, D-CLIENT-38): whose view it is, what that puts away, whom you ask to watch and where the
// camera goes, run by the real client and controller on synthetic snapshots.
import type { SpectateView, ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { COMMANDER, CORE, ENEMY, ENEMY_BARRACKS, PLAN, RIFLE_A, fallen, setup, types, type FixtureOptions } from '../../input/__tests__/helpers';
import { mapView } from '../../hud/layout';
import { GameClient } from '../client';
import { FINALE, FINALE_GLIDE_PX } from '../finale';
import { ZOOM_TACTICAL } from '../layout';
import { flightMode } from '../state';

/** World px in the fixture: your Core, the ship of player 1 and a building of theirs (their Core here). */
const MY_CORE = { x: 96, y: 96 };
const FOE_SHIP = { x: 424, y: 328 };
const FOE_CORE = { x: 656, y: 664 };
const live = (...players: number[]) => players.map((player) => ({ player, behind: 0 }));

/** A match of four (FFA, or the teams given), one frame in. */
function match(o: FixtureOptions & { teams?: number[] } = {}) {
  const f = setup({ controller: true, ...o });
  const ctl = f.ctl!;
  const { client, st, transport, clock } = f;
  const base = client.info!.players[1];
  client.info!.players = ['Me', 'Foe', 'Ann', 'Bo'].map((name, id) => ({ ...base, id, name, team: o.teams?.[id] ?? id, color: id, isBot: id > 0 }));
  client.info!.team = client.info!.players[0].team;
  const frame = (ms = 16) => {
    clock.t += ms;
    client.beginFrame(clock.t);
    ctl.update(clock.t, ms);
  };
  /** The next snapshot through the eyes of `pid`; only player 1 has a ship and a Core on the map. */
  const see = (pid: number, s: Partial<SpectateView> = {}, edit: (v: ViewSnapshot) => void = () => {}) => {
    fallen(f, pid, { placement: 4, options: live(1, 2, 3), ...s }, (v) => {
      v.structures = v.structures.filter((x) => x.id !== CORE);
      v.units = v.units.filter((x) => x.id !== COMMANDER);
      v.you = { ...v.you, commanderId: pid === 1 ? ENEMY : 0, coreId: pid === 1 ? ENEMY_BARRACKS : 0 };
      edit(v);
    });
    frame(0);
  };
  const cam = () => ({ x: st.camera.x, y: st.camera.y });
  /** What was sent to the match since the last call. */
  const sent = () => transport.sent.splice(0);
  frame();
  f.take();
  sent();
  return { ...f, ctl, frame, see, cam, sent, emit: client.intents.emit.bind(client.intents) };
}

describe('whose view it is', () => {
  it('yours, then that of whoever you watch', () => {
    const t = match();
    const { client, st } = t;
    expect([client.me, client.self, st.spectate, client.teamOut]).toEqual([0, 0, null, false]);
    t.see(0);
    expect([client.me, client.self, client.teamOut]).toEqual([0, 0, true]);
    expect(st.spectate).toEqual({ pick: -1 });
    expect(client.relation(1)).toBe('enemy');
    t.see(1);
    expect([client.me, client.self]).toEqual([1, 0]);
    expect([0, 1, 2, -1].map((p) => client.relation(p))).toEqual(['enemy', 'own', 'enemy', 'neutral']);
    expect([client.commander()?.id, client.core()?.id]).toEqual([ENEMY, ENEMY_BARRACKS]);
  });

  it('in a team: a team mate’s, with you as their ally', () => {
    const t = match({ teams: [0, 1, 0, 1] });
    t.see(2, { options: live(2) });
    expect([0, 1, 2, 3].map((p) => t.client.relation(p))).toEqual(['ally', 'enemy', 'own', 'enemy']);
    // Whoever still plays for your team reads what you write; without them you only talk to the others who are out.
    expect(t.client.teamOut).toBe(false);
    t.see(1, { options: live(1, 3) });
    expect(t.client.teamOut).toBe(true);
    expect([0, 1, 2, 3].map((p) => t.client.relation(p))).toEqual(['enemy', 'own', 'enemy', 'ally']);
  });

  it('puts away what playing left open, once per change of view', () => {
    const t = match();
    const { st, client } = t;
    const leave = () => {
      st.selection.add(RIFLE_A);
      st.placement = { def: 'barracks' } as never;
      st.mode = 'place';
      st.aim = { what: 'sweep' } as never;
      st.infoCard = { id: 'rifleman' } as never;
      st.overlays.grid = true;
      st.markers.push({ x: 0, y: 0, kind: 'move', time: t.clock.t });
      st.alerts.push({ kind: 'under_attack', x: 0, y: 0, time: t.clock.t } as never);
    };
    const open = () => [st.selection.size, st.placement, st.mode, st.aim, st.infoCard, st.overlays.grid, st.markers.length, st.alerts.length];
    const NONE = [0, null, 'normal', null, null, false, 0, 0];
    let ui = 0;
    client.onUi(() => ui++);
    leave();
    t.see(0);
    expect(open()).toEqual(NONE);
    leave();
    t.see(1);
    expect(open()).toEqual(NONE);
    // The menus and the chat depend on it too.
    expect(ui).toBe(2);
    st.markers.push({ x: 0, y: 0, kind: 'ping', time: t.clock.t });
    t.see(1);
    expect([ui, st.markers.length]).toEqual([2, 1]);
    t.see(2, { behind: 2400 });
    expect([ui, st.markers.length]).toEqual([3, 0]);
  });

  it('things are where the new view has them, without a slide from where they were', () => {
    const t = match();
    const at = (x: number) => (v: ViewSnapshot) => (v.units = v.units.map((u) => (u.id === RIFLE_A ? { ...u, x: x * 256 } : u)));
    const shown = () => t.client.interpolatedPos(RIFLE_A, t.clock.t)!.x;
    t.see(1, {}, at(300));
    expect(shown()).toBe(300);
    // Another player, the same one some time back, and a server that starts again a little earlier.
    t.see(2, {}, at(500));
    expect(shown()).toBe(500);
    t.see(2, { behind: 2400 }, at(200));
    expect(shown()).toBe(200);
    t.see(2, { behind: 2400 }, (v) => {
      at(700)(v);
      v.tick -= 50;
    });
    expect(shown()).toBe(700);
  });

  it('never predicts somebody else’s ship', () => {
    const t = match();
    const client = new GameClient({ transport: t.transport, state: t.st, now: () => t.clock.t, predict: true });
    const again = () => {
      const v = t.client.view!;
      t.transport.views.emit({ ...v, tick: v.tick + 1, you: { ...v.you, abilities: { boost: 0 } } as unknown as ViewSnapshot['you'] });
    };
    again();
    client.predictor!.input(1, 1024, 0, false, t.clock.t);
    expect(client.predictor!.active(t.clock.t)).toBe(true);
    t.see(1);
    expect(client.predictor!.active(t.clock.t)).toBe(false);
    client.predictor!.input(2, 1024, 0, false, t.clock.t);
    again();
    expect(client.predictor!.active(t.clock.t)).toBe(false);
  });

  it('says when the one you watch falls; you hear of your own end from the match', () => {
    const t = match();
    const falls = (player: number): ((v: ViewSnapshot) => void) => (v) => (v.events = [{ t: 'eliminated', player, by: 2, placement: 3 } as ViewEvent]);
    t.see(0, {}, falls(0));
    expect([t.st.banners.length, t.st.killFeed.length]).toEqual([0, 1]);
    t.see(1);
    t.see(1, {}, falls(3));
    expect(t.st.banners).toHaveLength(0);
    t.see(1, {}, falls(1));
    expect(t.st.banners).toMatchObject([{ text: 'Foe', sub: 'ELIMINATED #3 OF 4' }]);
  });

  it('shows who lost their link, but for yourself', () => {
    const t = match();
    const lost = (player: number): ((v: ViewSnapshot) => void) => (v) => (v.events = [{ t: 'presence', player, state: 'lost' } as unknown as ViewEvent]);
    t.see(1, {}, lost(0));
    expect(t.st.killFeed).toHaveLength(0);
    t.see(1, {}, lost(1));
    expect(t.st.killFeed).toMatchObject([{ victim: 1, what: 'presence' }]);
    // Whoever goes after the end has only left the results.
    t.see(0, {}, (v) => { v.phase = 'ended'; lost(2)(v); });
    expect(t.st.killFeed).toHaveLength(1);
  });

  it('is yours again when the match ends, and the last explosion takes over', () => {
    const t = match();
    t.see(1);
    t.see(0, {}, (v) => {
      v.phase = 'ended';
      v.winnerTeam = 1;
      v.you = { ...v.you, spectate: null };
      v.events = [{ t: 'fx', id: 'core_explosion', x: 500 * 256, y: 400 * 256, owner: 2 } as ViewEvent];
    });
    expect([t.client.me, t.st.spectate]).toEqual([0, null]);
    expect(t.st.finale).toMatchObject({ stage: 'cut', won: false, winner: 1, blast: { x: 500, y: 400 } });
  });
});

describe('the camera', () => {
  it('glides to the Core you lost when it is near, and cuts to it from afar', () => {
    const near = match();
    near.emit({ t: 'PanTo', x: 300, y: 200 });
    near.frame();
    near.see(0);
    expect(near.cam()).toEqual({ x: 300, y: 200 });
    let last = 300;
    for (let k = 0; k < 8; k++) {
      near.frame(FINALE.glideMs / 8);
      expect(near.cam().x).toBeLessThanOrEqual(last);
      last = near.cam().x;
    }
    near.frame(20);
    expect(near.cam()).toEqual(MY_CORE);
    expect(near.st.camera.follow).toBe(false);

    const far = match();
    far.emit({ t: 'PanTo', x: 900, y: 900 });
    far.frame();
    expect(Math.hypot(900 - MY_CORE.x, 900 - MY_CORE.y)).toBeGreaterThan(FINALE_GLIDE_PX);
    far.see(0);
    expect(far.cam()).toEqual(MY_CORE);
  });

  it('any move of yours ends that glide', () => {
    const t = match();
    t.emit({ t: 'PanTo', x: 300, y: 200 });
    t.frame();
    t.see(0);
    t.frame(FINALE.glideMs / 4);
    t.emit({ t: 'PanTo', x: 600, y: 500 });
    t.frame(FINALE.glideMs / 4);
    expect(t.cam()).toEqual({ x: 600, y: 500 });
  });

  it('an Exile’s is their ship: they have no Core', () => {
    const t = match();
    const noCore = (v: ViewSnapshot) => (v.structures = v.structures.filter((s) => s.id !== CORE));
    t.transport.views.emit({ ...t.client.view!, tick: 3, events: [], structures: t.client.view!.structures.filter((s) => s.id !== CORE) });
    t.frame(100);
    t.emit({ t: 'PanTo', x: 900, y: 900 });
    t.frame();
    t.see(0, {}, noCore);
    expect(t.cam()).toEqual({ x: 168, y: 168 });
  });

  it('stays on the ship of whoever you watch until you move it; F or their name goes back', () => {
    const t = match();
    const flies = (x: number) => (v: ViewSnapshot) => (v.units = v.units.map((u) => (u.id === ENEMY ? { ...u, x: x * 256 } : u)));
    t.see(0);
    t.see(1);
    expect([t.cam(), t.st.camera.follow]).toEqual([FOE_SHIP, true]);
    t.see(1, {}, flies(464));
    t.frame(1000);
    expect(t.cam()).toEqual({ x: 464, y: FOE_SHIP.y });
    t.emit({ t: 'Pan', dx: 40, dy: 0 });
    t.see(1, {}, flies(480));
    t.frame(1000);
    expect([t.cam().x, t.st.camera.follow]).toEqual([504, false]);
    t.emit({ t: 'CameraFollow' });
    t.frame();
    expect([t.cam().x, t.st.camera.follow]).toEqual([480, true]);
    // Asking for the one you watch already looks at them again.
    t.emit({ t: 'Pan', dx: 40, dy: 0 });
    t.sent();
    t.emit({ t: 'Spectate', player: 1 });
    expect([t.cam().x, t.st.camera.follow, t.sent()]).toEqual([480, true, []]);
    t.emit({ t: 'JumpCore' });
    expect([t.cam(), t.st.camera.follow]).toEqual([FOE_CORE, false]);
  });

  it('is on their Core while they have no ship, and on the ship once there is one', () => {
    const t = match();
    const grounded = (v: ViewSnapshot) => (v.you = { ...v.you, commanderId: 0 });
    t.see(0);
    t.see(1, {}, grounded);
    expect([t.cam(), t.st.camera.follow]).toEqual([FOE_CORE, true]);
    t.see(1);
    expect(t.cam()).toEqual(FOE_SHIP);
  });

  it('over the whole map there is no glide, and the view stays far out', () => {
    const t = match();
    t.emit({ t: 'PanTo', x: 300, y: 200 });
    t.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: true });
    t.frame();
    t.see(0);
    expect(t.st.camera.zoom).toBe(ZOOM_TACTICAL);
    const at = t.cam();
    t.frame(100);
    expect(t.cam()).toEqual(at);
    t.see(1);
    expect(t.st.camera.zoom).toBe(ZOOM_TACTICAL);
  });

  it('the whole map stands in the room your own HUD leaves it', () => {
    const t = match();
    const { screen, hudScale, layout } = t.st;
    const o = { screenW: screen.w, screenH: screen.h, hudScale, layout, leftHanded: false };
    const { mapW, mapH } = t.client.info!;
    t.see(1);
    const map = mapView({ ...o, spectate: true }, mapW, mapH);
    expect([t.st.camera.tacticalPx, t.st.camera.map]).toEqual([map.k, map]);
    expect(map.still && map.k > mapView(o, mapW, mapH).k).toBe(true); // no sidebar any more
    // The row of an Afterlife Vote takes some of it for as long as that is on.
    t.see(1, {}, (v) => (v.you.vote = { until: 900, zones: [{ x: 1, y: 1, votes: 0 }], mine: -1 }));
    const voting = mapView({ ...o, spectate: true, vote: true }, mapW, mapH);
    expect(voting).not.toEqual(map);
    expect(t.st.camera.map).toEqual(voting);
    t.see(1, {}, (v) => (v.you.vote = null));
    expect(t.st.camera.map).toEqual(map);
  });
});

describe('whom you watch', () => {
  it('asks for the next and the previous, round the list, going on from the last one asked for', () => {
    const t = match();
    const ask = (step: 1 | -1) => {
      t.emit({ t: 'Spectate', step });
      return [t.sent(), t.st.spectate!.pick];
    };
    t.see(1);
    t.sent();
    expect(ask(1)).toEqual([[{ t: 'spectate', player: 2 }], 2]);
    expect(ask(1)).toEqual([[{ t: 'spectate', player: 3 }], 3]);
    // Round to the one still on the screen: that takes the wish back.
    expect(ask(1)).toEqual([[{ t: 'spectate', player: 1 }], -1]);
    expect(ask(-1)).toEqual([[{ t: 'spectate', player: 3 }], 3]);
    // Asked for once is enough.
    t.emit({ t: 'Spectate', player: 3 });
    expect(t.sent()).toEqual([]);
    // It is here, or it isn't to be had any more.
    t.see(3);
    expect(t.st.spectate!.pick).toBe(-1);
    ask(-1);
    expect(t.st.spectate!.pick).toBe(2);
    t.see(3, { options: live(1, 3) });
    expect(t.st.spectate!.pick).toBe(-1);
  });

  it('starts at either end while your own view still runs on', () => {
    for (const [step, player] of [[1, 1], [-1, 3]] as const) {
      const t = match();
      t.see(0);
      t.sent();
      t.emit({ t: 'Spectate', step });
      expect(t.sent()).toEqual([{ t: 'spectate', player }]);
    }
  });

  it('nobody who isn’t on offer, and nobody while you play', () => {
    const t = match();
    t.emit({ t: 'Spectate', player: 1 });
    t.emit({ t: 'Spectate', step: 1 });
    t.see(0, { options: [] });
    t.emit({ t: 'Spectate', step: 1 });
    t.see(1, { options: live(1) });
    t.emit({ t: 'Spectate', player: 2 });
    t.emit({ t: 'Spectate', step: 1 });
    expect(t.sent().filter((c) => c.t === 'spectate')).toEqual([]);
  });
});

describe('the Afterlife Vote (docs/IDEAS.md #2, D-CLIENT-47)', () => {
  /** Three zones, their middles at these tiles. */
  const AT = [[20, 22], [40, 30], [30, 44]];
  const vote = (mine: number) => ({ until: 900, zones: AT.map(([x, y], i) => ({ x: x * 4096, y: y * 4096, votes: Number(i === mine) })), mine });
  const orders = (t: ReturnType<typeof match>) => t.sent().filter((c) => c.t !== 'camera');

  it('sends your vote; the zone you have voted for already is shown', () => {
    const t = match();
    t.see(1, {}, (v) => (v.you.vote = vote(-1)));
    t.sent();
    const before = t.cam();
    t.emit({ t: 'Vote', zone: 1 });
    t.emit({ t: 'Vote', zone: 0 });
    expect(orders(t)).toEqual([{ t: 'vote', zone: 1 }, { t: 'vote', zone: 0 }]);
    expect(t.cam()).toEqual(before);
    t.see(1, {}, (v) => (v.you.vote = vote(1)));
    t.emit({ t: 'Vote', zone: 1 });
    t.frame();
    expect(orders(t)).toEqual([]);
    expect([t.cam(), t.st.camera.follow]).toEqual([{ x: 40 * 16, y: 30 * 16 }, false]);
  });

  it('no zone of that number, no vote under way, or still in the match: nothing', () => {
    const t = match();
    t.see(1, {}, (v) => (v.you.vote = vote(-1)));
    t.sent();
    for (const zone of [-1, 3, 0.5]) t.emit({ t: 'Vote', zone });
    t.see(1, {}, (v) => (v.you.vote = null));
    t.emit({ t: 'Vote', zone: 0 });
    expect(orders(t)).toEqual([]);
    const playing = match();
    const v = playing.client.view!;
    playing.transport.views.emit({ ...v, tick: v.tick + 1, events: [], you: { ...v.you, vote: vote(-1) } });
    playing.emit({ t: 'Vote', zone: 0 });
    expect(orders(playing)).toEqual([]);
  });

  it('everybody’s feed says that a vote is on and what came of it', () => {
    const t = match();
    t.see(1, {}, (v) => (v.events = [{ t: 'vote', zone: -1, votes: 0 }]));
    t.see(1, {}, (v) => (v.events = [{ t: 'vote', zone: 2, votes: 3 }]));
    expect(t.st.killFeed).toMatchObject([{ big: true, vote: { zone: -1, votes: 0 } }, { big: true, vote: { zone: 2, votes: 3 } }]);
  });
});

describe('what still works', () => {
  it('gives no orders: nothing is selected, built, flown or sent', () => {
    const t = match();
    t.see(1);
    t.sent();
    for (const i of [
      { t: 'Select', id: ENEMY },
      { t: 'Command', x: 10, y: 10, target: ENEMY },
      { t: 'FlyVector', x: 1, y: 0 },
      { t: 'UnitOrder', order: 'stop' },
      { t: 'QuickBuild', letter: 'R' },
      { t: 'SidebarTab', tab: 'INF' },
      { t: 'SelectSpecial', what: 'army' },
      { t: 'Relic', slot: 0 },
      { t: 'Surrender' },
      { t: 'RemovePlan', id: PLAN },
    ]) t.emit(i as never);
    t.frame(200);
    expect(t.sent().filter((c) => c.t !== 'camera')).toEqual([]);
    expect([t.st.selection.size, t.st.placement, flightMode(t.st)]).toEqual([0, null, 'none']);
  });

  it('chat, the menu, the scoreboard, the map and the clock of an offline match', () => {
    const t = match();
    t.see(1);
    t.sent();
    t.emit({ t: 'Chat', text: 'gg', team: false });
    expect(t.sent()).toEqual([{ t: 'chat', text: 'gg', team: false }]);
    t.emit({ t: 'ToggleOverlay', overlay: 'scoreboard', on: true });
    t.emit({ t: 'ToggleOverlay', overlay: 'grid', on: true });
    expect([t.st.overlays.scoreboard, t.st.overlays.grid]).toEqual([true, false]);
    t.emit({ t: 'ToggleOverlay', overlay: 'tactical' });
    expect(t.st.camera.zoom).toBe(ZOOM_TACTICAL);
    t.emit({ t: 'Menu' });
    expect(t.st.menuOpen).toBe(true);
    expect(types(t.take())).toContain('Menu');
  });

  it('a ping is for a team mate you watch: nobody else would see it', () => {
    const t = match({ teams: [0, 1, 0, 1] });
    t.see(2, { options: live(2) });
    t.sent();
    t.emit({ t: 'Ping', x: 100, y: 50 });
    expect([t.sent(), t.st.markers.map((m) => m.kind)]).toEqual([[{ t: 'ping_mark', x: 100 * 256, y: 50 * 256 }], ['ping']]);
    t.see(1, { options: live(1, 3) });
    t.emit({ t: 'Ping', x: 100, y: 50 });
    expect([t.sent(), t.st.markers]).toEqual([[], []]);
  });

  it('there is no sidebar: the map goes on to the right edge of the screen', () => {
    const t = match();
    const width = () => t.ctl.visibleRect().x1 - t.ctl.visibleRect().x0;
    const playing = width();
    t.see(1);
    expect(width()).toBeGreaterThan(playing);
  });
});

