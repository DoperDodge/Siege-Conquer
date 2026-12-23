// The end of the match (§3.3, D-CLIENT-35): slow motion, where the camera goes, whose title it is, and the three stages
// run by the real controller on synthetic snapshots.
import { UF, type MatchInfo, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { mapView } from '../../hud/layout';
import { CORE, ENEMY, RIFLE_A, setup, types } from '../../input/__tests__/helpers';
import { FINALE, FINALE_GLIDE_PX, FINALE_LOWER, finaleShot, finaleTitle, finaleWinner, resultsAt, slowRate } from '../finale';
import { ZOOM_TACTICAL } from '../layout';
import { flightMode } from '../state';

const fx = (id: string, x: number, y: number, owner: number): ViewEvent => ({ t: 'fx', id, x: x * 256, y: y * 256, owner }) as ViewEvent;
const out = (player: number): ViewEvent => ({ t: 'eliminated', player, by: 0, placement: 2 }) as ViewEvent;

function over(o: { controller?: boolean } = {}) {
  const f = setup({ controller: true, ...o });
  const ctl = f.ctl!;
  const frame = (ms = 16) => {
    f.clock.t += ms;
    f.client.beginFrame(f.clock.t);
    ctl.update(f.clock.t, ms);
  };
  /** The next snapshot, one tick on. */
  const push = (edit: (v: ViewSnapshot) => void = () => {}) => {
    const v = { ...f.client.view!, tick: f.client.view!.tick + 1, events: [] } as ViewSnapshot;
    edit(v);
    f.transport.views.emit(v);
    frame(0);
  };
  const end = (winner: number, events: ViewEvent[] = []) =>
    push((v) => {
      v.phase = 'ended';
      v.winnerTeam = winner;
      v.events = events;
      v.you = { ...v.you, placement: winner === 0 ? 1 : 2 };
    });
  frame();
  f.take();
  return { ...f, ctl, frame, push, end };
}

describe('slow motion', () => {
  it('starts at full speed, holds the slow rate, then eases back without a jump', () => {
    expect(slowRate(0)).toBe(1);
    expect(slowRate(FINALE.slowAt)).toBe(FINALE.slowRate);
    expect(slowRate(FINALE.easeAt - 1)).toBe(FINALE.slowRate);
    let last: number = FINALE.slowRate;
    for (let t = FINALE.easeAt; t < FINALE.fullAt; t += 20) {
      const r = slowRate(t);
      expect(r).toBeGreaterThanOrEqual(last);
      expect(r - last).toBeLessThan(0.05);
      last = r;
    }
    expect(last).toBeGreaterThan(0.95);
    expect(slowRate(FINALE.fullAt)).toBe(1);
    expect(slowRate(1e6)).toBe(1);
  });

  it('leaves the explosion time to finish before the results open', () => {
    // Effect time played by then: the last blast's rings and pieces live up to about 1.5 s.
    let played = 0;
    for (let t = 0; t < resultsAt({ blast: { x: 0, y: 0 } }); t += 10) played += 10 * slowRate(t);
    expect(played).toBeGreaterThan(3000);
    expect(resultsAt({ blast: null })).toBeLessThan(resultsAt({ blast: { x: 0, y: 0 } }));
  });
});

describe('what the camera shows', () => {
  const f = setup();
  const info = f.client.info!;
  const view = { ...f.client.view!, winnerTeam: 0 };

  it('the last Core to blow up', () => {
    expect(finaleShot([fx('core_explosion', 100, 200, 1), out(1), fx('core_explosion', 300, 400, 1)], view, info)).toEqual({ x: 300, y: 400, blast: true });
  });

  it('or the ship of an Exile shot down, not some other unit that died with it', () => {
    const ev = [fx('death', 10, 20, 0), fx('death', 500, 600, 1), out(1), fx('death', 30, 40, 0)];
    expect(finaleShot(ev, view, info)).toEqual({ x: 500, y: 600, blast: true });
  });

  it('with nothing blown up: the Core still standing, else its owner’s ship, else nothing', () => {
    // The fixture's own Core: 4×4 tiles at (4, 4).
    expect(finaleShot([out(1)], view, info)).toEqual({ x: 96, y: 96, blast: false });
    const packed = { ...view, structures: view.structures.map((s) => (s.id === CORE ? { ...s, state: 'plan' as const } : s)) };
    expect(finaleShot([], packed, info)).toEqual({ x: 168, y: 168, blast: false });
    expect(finaleShot([], { ...packed, units: [] }, info)).toBeNull();
    expect(finaleShot([], { ...view, winnerTeam: -1 }, info)).toBeNull();
  });
});

describe('the title', () => {
  const base = setup().client.info!;
  const p = (id: number, name: string, team: number) => ({ id, name, team, faction: 'plunder', color: id, isBot: false });
  const info = (players: ReturnType<typeof p>[], teams = 'ffa') => ({ ...base, players, team: players[0].team, settings: { ...base.settings, teams } }) as unknown as MatchInfo;
  const status = (id: number, placement: number) => ({ id, placement, alive: placement === 1, connected: true, wanted: false });

  it('is yours when your team won, else the best-placed winner’s', () => {
    const i = info([p(0, 'Me', 0), p(1, 'Ada', 1), p(2, 'Bo', 1)], '2s');
    const players = [status(0, 3), status(1, 2), status(2, 1)] as unknown as ViewSnapshot['players'];
    expect(finaleWinner({ winnerTeam: 1, players }, i)).toBe(2);
    expect(finaleWinner({ winnerTeam: 0, players }, i)).toBe(0);
    expect(finaleWinner({ winnerTeam: -1, players }, i)).toBe(-1);
  });

  it('says who won and where you came', () => {
    const ffa = info([p(0, 'Me', 0), p(1, 'Ada', 1), p(2, 'Bo', 2)]);
    expect(finaleTitle({ won: true, winner: 0 }, ffa, 1)).toEqual({ title: 'VICTORY', sub: 'LAST CORE STANDING' });
    expect(finaleTitle({ won: false, winner: 1 }, ffa, 3)).toEqual({ title: 'ADA WINS', sub: 'YOU PLACED #3 OF 3' });
    expect(finaleTitle({ won: false, winner: -1 }, ffa, 0)).toEqual({ title: 'MATCH OVER', sub: '' });
    const duo = info([p(0, 'Me', 0), p(1, 'Ada', 1), p(2, 'Bo', 1)], '2s');
    expect(finaleTitle({ won: true, winner: 0 }, duo, 1).sub).toBe('LAST TEAM STANDING');
    expect(finaleTitle({ won: false, winner: 2 }, duo, 2).title).toBe('ADA & BO WIN');
    const trio = info([p(0, 'Me', 0), p(1, 'Ada', 3), p(2, 'Bo', 3), p(3, 'Cy', 3)], '3s');
    expect(finaleTitle({ won: false, winner: 2 }, trio, 2).title).toBe('TEAM 4 WINS');
  });
});

describe('the stages (controller)', () => {
  it('cuts to a far explosion, puts the match away and opens the results by itself', () => {
    const t = over();
    const { st } = t;
    st.selection.add(RIFLE_A);
    st.markers.push({ x: 0, y: 0, kind: 'move', time: t.clock.t } as never);
    st.overlays.scoreboard = true;
    st.menuOpen = true;
    let ui = 0;
    t.client.onUi(() => ui++);
    t.end(0, [fx('core_explosion', 900, 800, 1), out(1)]);
    expect(st.finale).toMatchObject({ stage: 'cut', won: true, winner: 0, blast: { x: 900, y: 800 }, t0: t.clock.t });
    // A little under the middle of the screen: the title is above it.
    expect([st.camera.x, st.camera.y]).toEqual([900, 800 - Math.round((st.screen.h * FINALE_LOWER) / st.camera.zoom)]);
    expect([st.selection.size, st.markers.length, st.menuOpen, st.overlays.scoreboard, st.focus, st.camera.follow]).toEqual([0, 0, false, false, null, false]);
    expect(ui).toBeGreaterThan(0);
    t.frame(FINALE.resultsAt - 20);
    expect(st.finale!.stage).toBe('cut');
    ui = 0;
    t.frame(30);
    expect(st.finale!.stage).toBe('results');
    expect(ui).toBe(1);
  });

  it('glides to an explosion nearby, starting from what was on screen', () => {
    const t = over();
    const { st } = t;
    st.camera.follow = false;
    st.camera.x = 400;
    st.camera.y = 400;
    t.frame();
    // The HUD's focus is left of the screen's middle: the point in the middle now is a little right of the camera's.
    const s = st.camera.zoom;
    const mid = 400 + Math.round((st.screen.w / 2 - st.focus!.x) / s);
    expect(mid).toBeGreaterThan(400);
    t.end(0, [fx('core_explosion', 600, 400, 1), out(1)]);
    expect(Math.abs(st.camera.x - mid)).toBeLessThanOrEqual(1);
    let last = st.camera.x;
    for (let k = 0; k < 8; k++) {
      t.frame(FINALE.glideMs / 8);
      expect(st.camera.x).toBeGreaterThanOrEqual(last);
      last = st.camera.x;
    }
    t.frame(20);
    expect([st.camera.x, st.camera.y]).toEqual([600, 400 - Math.round((st.screen.h * FINALE_LOWER) / s)]);
    expect(FINALE_GLIDE_PX).toBeGreaterThan(200);
  });

  it('leaves the Tactical View for the explosion', () => {
    const t = over();
    t.st.camera.lastZoom = 3;
    t.st.camera.zoom = ZOOM_TACTICAL;
    t.end(1, [fx('core_explosion', 100, 100, 0), out(0)]);
    expect(t.st.camera.zoom).toBe(3);
    expect(t.st.finale).toMatchObject({ won: false, winner: 1 });
  });

  it('with nothing to show, it goes from the Tactical View to where the camera was', () => {
    const t = over();
    t.client.intents.emit({ t: 'PanTo', x: 700, y: 300 });
    t.client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: true });
    t.frame();
    expect(t.st.camera.map!.still).toBe(true);
    t.end(-1);
    expect([t.st.camera.x, t.st.camera.y]).toEqual([700, 300]);
    expect(t.st.camera.zoom).toBeGreaterThan(0);
  });

  it('looking around, the whole map has the whole screen', () => {
    const t = over();
    const { st, client } = t;
    const { mapW, mapH } = client.info!;
    t.end(1, [fx('core_explosion', 500, 500, 0), out(0)]);
    client.intents.emit({ t: 'PostMatch', show: 'look' });
    client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: true });
    t.frame();
    const o = { screenW: st.screen.w, screenH: st.screen.h, hudScale: st.hudScale, layout: st.layout, leftHanded: false };
    const map = mapView({ ...o, finale: true }, mapW, mapH);
    expect([map.still, st.camera.tacticalPx, st.camera.map]).toEqual([true, map.k, map]);
    // In the middle, now that the sidebar is gone.
    expect(Math.abs(map.x + (map.k * mapW) / 2 - st.screen.w / 2)).toBeLessThanOrEqual(1);
  });

  it('a rejoin after the end goes straight to the results', () => {
    const f = setup({ controller: true });
    f.transport.views.emit({ ...f.client.view!, tick: 3, phase: 'ended', winnerTeam: 1, events: [fx('core_explosion', 900, 800, 0)] } as ViewSnapshot);
    f.client.beginFrame(f.clock.t);
    f.ctl!.update(f.clock.t, 16);
    expect(f.st.finale).toMatchObject({ stage: 'results', blast: null });
  });

  it('skips to the results, puts them away to look around, and brings them back', () => {
    const t = over();
    const { st, client } = t;
    const emit = client.intents.emit.bind(client.intents);
    t.end(1, [fx('core_explosion', 500, 500, 0), out(0)]);
    emit({ t: 'PostMatch', show: 'results' });
    expect(st.finale!.stage).toBe('results');
    // The results cover the map: the camera stays put.
    const cam = [st.camera.x, st.camera.y, st.camera.zoom];
    emit({ t: 'Pan', dx: 50, dy: 0 });
    emit({ t: 'Zoom', delta: 1 });
    expect([st.camera.x, st.camera.y, st.camera.zoom]).toEqual(cam);
    emit({ t: 'PostMatch', show: 'look' });
    expect(st.finale!.stage).toBe('look');
    emit({ t: 'Pan', dx: 50, dy: 0 });
    expect(st.camera.x).toBe(cam[0] + 50);
    // It stays put away, whatever the time.
    t.frame(60_000);
    expect(st.finale!.stage).toBe('look');
    emit({ t: 'Cancel' }); // Esc
    expect(st.finale!.stage).toBe('results');
    expect(st.menuOpen).toBe(false);
  });

  it('gives no more orders: nothing is selected, sent or flown', () => {
    const t = over();
    const { client, transport } = t;
    t.end(0, [fx('core_explosion', 500, 500, 1), out(1)]);
    client.intents.emit({ t: 'PostMatch', show: 'look' });
    transport.sent.length = 0;
    const emit = client.intents.emit.bind(client.intents);
    emit({ t: 'Select', id: RIFLE_A });
    emit({ t: 'Command', x: 10, y: 10, target: ENEMY });
    emit({ t: 'FlyVector', x: 1, y: 0 });
    emit({ t: 'Surrender' });
    emit({ t: 'Build', id: 'barracks' } as never);
    t.frame(500);
    expect(t.st.selection.size).toBe(0);
    expect(transport.sent).toEqual([]);
    expect(flightMode(t.st)).toBe('none');
    // Chat still works.
    emit({ t: 'Chat', text: 'gg', team: false });
    expect(transport.sent.map((c) => c.t)).toEqual(['chat']);
    expect(types(t.take())).toContain('PostMatch');
  });

  it('keeps the first summary, and tells the menus when it comes after the end', () => {
    const t = over();
    let told = 0;
    t.client.onUi(() => told++);
    const push = (summary: unknown) => {
      told = 0;
      t.push((v) => {
        v.phase = 'ended';
        v.winnerTeam = 1;
        v.you = { ...v.you, summary } as ViewSnapshot['you'];
      });
      return told;
    };
    push(null);
    expect(t.client.summary).toBeNull();
    const first = { players: [] };
    expect(push(first)).toBeGreaterThan(0);
    expect(t.client.summary).toBe(first);
    // A server sends it with every snapshot, a local match only once.
    expect(push({ players: [] })).toBe(0);
    expect(push(null)).toBe(0);
    expect(t.client.summary).toBe(first);
  });

  it('survives an end with nobody left', () => {
    const t = over();
    t.push((v) => {
      v.phase = 'ended';
      v.winnerTeam = -1;
      v.units = v.units.filter((u) => (u.flags & UF.COMMANDER) === 0);
      v.structures = [];
    });
    expect(t.st.finale).toMatchObject({ won: false, winner: -1, blast: null, stage: 'cut' });
    t.frame(FINALE.resultsAtQuiet + 1);
    expect(t.st.finale!.stage).toBe('results');
  });
});
