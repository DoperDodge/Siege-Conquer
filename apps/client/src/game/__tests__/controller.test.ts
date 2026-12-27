// Hit testing + intent → command translation on synthetic view data (no sim, no Pixi).
import '@fallpoint/shared';
import { Sim, defaultSettings, type Command } from '@fallpoint/shared';
import { FOG_VISIBLE, SF, UF, buildMatchInfo, type DropView, type MatchInfo, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { Listeners, type MatchTransport, type TransportStatus } from '../../net/transport';
import { GameClient } from '../client';
import { mapView, viewFocus, type LayoutOptions } from '../../hud/layout';
import { alertText } from '../../hud/model';
import { pixelFrame } from '../camera';
import { FOCUS_GLIDE_MS, GameController, REROUTE_PAN_MS, ZOOM_STAY_MS } from '../controller';
import { pickValid } from '../drop';
import { NO_INSETS, ZOOM_TACTICAL, effectiveScale } from '../layout';
import { entitiesInRect, pickEntityAt } from '../hittest';
import { DEFAULT_SETTINGS, mergeSettings } from '../settings';
import { cameraAnchor, createClientState, flightMode, mapStill, setSelection, type ClientState } from '../state';

const W = 64;
const H = 64;
const PX = 256;

class FakeTransport implements MatchTransport {
  readonly kind = 'local' as const;
  sent: Command[] = [];
  paused: boolean[] = [];
  inits = new Listeners<MatchInfo>(true);
  views = new Listeners<ViewSnapshot>(false);
  statuses = new Listeners<TransportStatus>(true);
  send(cmd: Command) {
    this.sent.push(cmd);
  }
  onInit(cb: (i: MatchInfo) => void) {
    return this.inits.add(cb);
  }
  onView(cb: (v: ViewSnapshot) => void) {
    return this.views.add(cb);
  }
  onStatus(cb: (s: TransportStatus) => void) {
    return this.statuses.add(cb);
  }
  setPaused(p: boolean) {
    this.paused.push(p);
  }
  setSpeed() {}
  close() {}
}

function info(): MatchInfo {
  const n = W * H;
  return {
    version: 1, mapId: 't', mapName: 'T', seed: 1, settings: defaultSettings(),
    players: [
      { id: 0, name: 'Me', faction: 'plunder', team: 0, color: 0, isBot: false },
      { id: 1, name: 'Foe', faction: 'bulwark', team: 1, color: 1, isBot: true },
    ],
    you: 0, team: 0, mapW: W, mapH: H,
    terrain: new Uint8Array(n), elevation: new Uint8Array(n), ore: new Uint8Array(n), oreAmount: new Uint8Array(n), coreRadius: 18, sites: [], tick: 0,
  };
}

function unit(id: number, owner: number, def: string, tx: number, ty: number, flags = 0): UnitView {
  const rel = owner === 0 ? UF.OWN | UF.SELECTABLE : UF.HOSTILE;
  return { id, owner, def, x: (tx * 16 + 8) * PX, y: (ty * 16 + 8) * PX, facing: 0, turret: 0, hp: 100, maxHp: 100, rank: 0, flags: flags | rel, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0, cast: null, charge: -1 };
}

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, state: StructureView['state'] = 'active'): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state, progress: 1000, hp: 1, maxHp: 1, flags: owner === 0 ? SF.OWN : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest' };
}

function view(tick: number): ViewSnapshot {
  const n = W * H;
  const you = {
    pid: 0, coreId: 50, coreTier: 1, commanderId: 1, buildableVersion: 1, buildable: new Uint8Array(n).fill(1), severed: null, autoBuy: false, abilityReady: {},
    buildables: [
      { id: 'rifleman', kind: 'unit', tab: 'INF', cat: 'infantry', cost: {}, enabled: true, reason: null, afford: true, hotkey: 'R', queued: 0, progress: 0 },
      { id: 'barracks', kind: 'structure', tab: 'CMD', cat: null, cost: {}, enabled: true, reason: null, afford: true, hotkey: 'B', queued: 0, progress: 0 },
      { id: 'copper_wall', kind: 'structure', tab: 'DEF', cat: null, cost: {}, enabled: true, reason: null, afford: true, hotkey: 'W', queued: 0, progress: 0 },
    ],
  } as unknown as PrivateState;
  return {
    tick, phase: 'live', matchSec: 0, touchdownTick: 0, graceEndTick: 0, night: false, winnerTeam: -1, exposure: false, players: [],
    units: [unit(1, 0, 'commander_t1', 10, 10, UF.COMMANDER | UF.AIR), unit(2, 0, 'rifleman', 12, 10, UF.IDLE), unit(3, 0, 'rifleman', 13, 10), unit(4, 0, 'harvester', 14, 12), unit(9, 1, 'rifleman', 30, 30)],
    structures: [struct(50, 0, 'core', 4, 4, 4, 4), struct(60, 1, 'barracks', 40, 40, 2, 3)],
    ghosts: [], projectiles: [], pickups: [], fogVersion: tick, fog: new Uint8Array(n).fill(FOG_VISIBLE), tilePatches: null, events: [], you,
  };
}

function setup() {
  const t = new FakeTransport();
  const state = createClientState(DEFAULT_SETTINGS, 'desktop', { w: 1920, h: 1080, cssW: 1920, cssH: 1080, dpr: 1, safe: NO_INSETS }, 3, 3);
  let now = 1000;
  const client = new GameClient({ transport: t, state, now: () => now });
  const ctl = new GameController(client);
  t.inits.emit(info());
  t.views.emit(view(1));
  now += 50;
  t.views.emit(view(2));
  now += 200;
  return { t, client, ctl, state, wait: (ms: number) => (now += ms) };
}

describe('view focus (D-CLIENT-34)', () => {
  it('is the layout’s from the first frame, and follows the screen, the HUD scale and the hand', () => {
    const { ctl, state } = setup();
    const of = () => viewFocus({ screenW: state.screen.w, screenH: state.screen.h, hudScale: state.hudScale, layout: state.layout, leftHanded: state.settings.leftHanded, safe: state.screen.safe });
    ctl.update(2000, 16);
    expect(state.focus).toEqual(of());
    expect(state.focus!.x).toBe(768); // 1920 px, the sidebar takes 384 on the right
    for (const change of [
      () => (state.hudScale = 2),
      () => (state.screen = { w: 2250, h: 1026, cssW: 750, cssH: 342, dpr: 3, safe: NO_INSETS }),
      () => ((state.layout = 'phone'), (state.hudScale = 5)),
      () => (state.screen = { ...state.screen, w: 2532, cssW: 844, safe: { l: 141, t: 0, r: 141, b: 39 } }),
      () => (state.settings = { ...state.settings, leftHanded: true }),
    ]) {
      const before = state.focus;
      change();
      ctl.update(2016, 16);
      expect(state.focus).toEqual(of());
      expect(before).not.toBeNull();
    }
    // iPhone 13 in landscape: above the build panel (its top edge is at 495 px), which covers the screen's own centre (513).
    expect(state.focus!.y).toBeLessThan(400);
    expect(state.focus!.x).toBe(141 + 225 * 5);
  });

  it('zooming keeps the point under the pinch or the wheel in place around it', () => {
    const { client, ctl, state } = setup();
    ctl.update(2000, 16);
    state.camera.follow = false;
    state.camera.x = 400;
    state.camera.y = 300;
    state.camera.zoom = 2;
    const at = cameraAnchor(state);
    const world = (sx: number, sy: number) => [state.camera.x + (sx - at.x) / state.camera.zoom, state.camera.y + (sy - at.y) / state.camera.zoom];
    const [x0, y0] = world(1100, 700);
    client.intents.emit({ t: 'Zoom', delta: 1, anchorX: 1100, anchorY: 700 });
    expect(state.camera.zoom).toBe(3);
    const [x1, y1] = world(1100, 700);
    expect(Math.abs(x1 - x0)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(y1 - y0)).toBeLessThanOrEqual(0.5);
  });

  it('counts only the map left of the sidebar as on screen', () => {
    const { ctl, state } = setup();
    ctl.update(2000, 16);
    const r = ctl.visibleRect();
    const s = state.camera.zoom;
    expect(r.x1 - r.x0).toBeCloseTo((1920 - 384) / s, 6);
    expect(r.y1 - r.y0).toBeCloseTo(1080 / s, 6);
    // The camera's point is in its middle.
    expect((r.x0 + r.x1) / 2).toBeCloseTo(state.camera.x, 6);
    expect((r.y0 + r.y1) / 2).toBeCloseTo(state.camera.y, 6);
  });
});

describe('the Tactical View (§18.6, D-CLIENT-46)', () => {
  const optionsOf = (st: ClientState): LayoutOptions => ({ screenW: st.screen.w, screenH: st.screen.h, hudScale: st.hudScale, layout: st.layout, leftHanded: st.settings.leftHanded, safe: st.screen.safe });
  const scaleOf = (st: ClientState) => effectiveScale(st.camera.zoom, st.hudScale, st.camera.tacticalPx);
  const toScreen = (st: ClientState, wx: number, wy: number) => ({ x: cameraAnchor(st).x + (wx - st.camera.x) * scaleOf(st), y: cameraAnchor(st).y + (wy - st.camera.y) * scaleOf(st) });
  const toWorld = (st: ClientState, p: { x: number; y: number }) => ({ x: st.camera.x + (p.x - cameraAnchor(st).x) / scaleOf(st), y: st.camera.y + (p.y - cameraAnchor(st).y) / scaleOf(st) });
  const LYING = { w: 2250, h: 1026, cssW: 750, cssH: 342, dpr: 3, safe: NO_INSETS };

  /** The whole map on screen, one frame in; the camera's point where it was asked for, or on the ship at (168, 168). */
  function open(o: { phone?: boolean; at?: [number, number]; size?: number } = {}) {
    const f = setup();
    const { client, ctl, state } = f;
    if (o.size) client.info!.mapW = client.info!.mapH = o.size;
    if (o.phone) {
      state.layout = 'phone';
      state.screen = LYING;
      state.hudScale = 5;
    }
    state.camera.follow = !o.at;
    [state.camera.x, state.camera.y] = o.at ?? [168, 168];
    const frame = () => ctl.update((f.wait(16), client.now()), 16);
    frame();
    f.wait(ZOOM_STAY_MS);
    client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical' });
    frame();
    const zoomAt = (delta: number, wx: number, wy: number) => {
      const p = toScreen(state, wx, wy);
      client.intents.emit({ t: 'Zoom', delta, anchorX: p.x, anchorY: p.y });
      return p;
    };
    return { ...f, frame, zoomAt };
  }

  it('knows at every zoom where the map would stand, and follows the screen, the HUD scale and the hand', () => {
    const { client, ctl, state } = setup();
    for (const change of [
      () => {},
      () => (state.hudScale = 2),
      () => ((state.layout = 'phone'), (state.screen = LYING), (state.hudScale = 5)),
      () => (state.settings = { ...state.settings, leftHanded: true }),
      () => (client.info!.mapW = client.info!.mapH = 96),
      () => (state.camera.zoom = ZOOM_TACTICAL),
    ]) {
      change();
      ctl.update(2000, 16);
      const map = mapView(optionsOf(state), client.info!.mapW, client.info!.mapH);
      expect([state.camera.tacticalPx, state.camera.map]).toEqual([map.k, map]);
    }
  });

  it('a map that fits stands still: the camera’s point moves over it', () => {
    const { client, ctl, state, frame } = open({ at: [300, 200] });
    const { x, y, still } = state.camera.map!;
    expect([still, mapStill(state)]).toEqual([true, true]);
    for (const [cx, cy] of [[300, 200], [0, 0], [1024, 1024], [701, 333]]) {
      client.intents.emit({ t: 'PanTo', x: cx, y: cy });
      frame();
      const corner = toScreen(state, 0, 0);
      expect([Math.abs(corner.x - x) <= 1, Math.abs(corner.y - y) <= 1]).toEqual([true, true]);
      const at = cameraAnchor(state);
      expect([Number.isInteger(at.x), Number.isInteger(at.y)]).toEqual([true, true]);
      const r = ctl.visibleRect();
      expect(r.x0 <= 0 && r.y0 <= 0 && r.x1 >= 1024 && r.y1 >= 1024).toBe(true);
    }
  });

  it('a map too big for the screen scrolls under the camera’s point', () => {
    const { client, state, frame } = open({ phone: true, size: 320, at: [300, 200] });
    const { x, y, still } = state.camera.map!;
    expect([still, mapStill(state)]).toEqual([false, false]);
    client.intents.emit({ t: 'PanTo', x: 2000, y: 1500 });
    frame();
    expect(cameraAnchor(state)).toEqual({ x, y });
  });

  it('the frame on it is what the pixel zoom will show', () => {
    for (const phone of [false, true]) {
      const { client, ctl, state, frame } = open({ phone, at: [400, 500] });
      const f = pixelFrame(state);
      client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: false });
      frame();
      expect(mapStill(state)).toBe(false);
      const r = ctl.visibleRect();
      for (const k of ['x0', 'y0', 'x1', 'y1'] as const) expect(f[k]).toBeCloseTo(r[k], 6);
    }
  });

  it('zooming in goes where you point, with the place under the cursor', () => {
    for (const [wx, wy] of [[800, 700], [420, 420]]) {
      const { state, zoomAt } = open({ at: [400, 400] });
      const p = zoomAt(1, wx, wy);
      expect(state.camera.zoom).toBe(1);
      const w = toWorld(state, p);
      expect(Math.abs(w.x - wx)).toBeLessThanOrEqual(1);
      expect(Math.abs(w.y - wy)).toBeLessThanOrEqual(1);
    }
  });

  it('following your ship, it stays with it if you point inside its frame; elsewhere it lets go', () => {
    const inside = open();
    inside.zoomAt(1, 200, 180);
    inside.frame();
    expect([inside.state.camera.x, inside.state.camera.y, inside.state.camera.follow]).toEqual([168, 168, true]);
    const away = open();
    const p = away.zoomAt(1, 800, 700);
    away.frame();
    expect(away.state.camera.follow).toBe(false);
    expect(Math.abs(toWorld(away.state, p).x - 800)).toBeLessThanOrEqual(1);
  });

  it('on touch the ship flies to the camera’s point: only pointing outside the frame moves it', () => {
    const inside = open({ phone: true });
    expect(flightMode(inside.state)).toBe('follow_camera');
    inside.zoomAt(3, 180, 200);
    expect([inside.state.camera.x, inside.state.camera.y, inside.state.camera.zoom]).toEqual([168, 168, 3]);
    const away = open({ phone: true });
    const p = away.zoomAt(3, 800, 700);
    expect(Math.abs(toWorld(away.state, p).x - 800)).toBeLessThanOrEqual(1);
    expect(away.state.camera.follow).toBe(true); // means nothing here, and is kept
    // Between pixel zooms the pinch never sends the ship away, whatever was tapped before; a locked ship stays anyway.
    away.client.intents.emit({ t: 'PanTo', x: 500, y: 500 });
    away.client.intents.emit({ t: 'Zoom', delta: 1, anchorX: 200, anchorY: 100 });
    expect([away.state.camera.x, away.state.camera.y]).toEqual([500, 500]);
    away.state.shipLocked = true;
    away.client.intents.emit({ t: 'Zoom', delta: 1, anchorX: 200, anchorY: 100 });
    expect([away.state.camera.x, away.state.camera.y]).not.toEqual([500, 500]);
  });

  it('the keys and the button go back to where you were', () => {
    for (const phone of [false, true]) {
      const { client, state } = open({ phone, at: [400, 500] });
      client.intents.emit({ t: 'Zoom', delta: 1 });
      expect([state.camera.x, state.camera.y, state.camera.zoom]).toEqual([400, 500, 1]);
    }
  });

  it('comes back to the place you played at: the steps out round the cursor don’t shift it', () => {
    // The camera's place, how far you move on between the steps, and where that takes you back to.
    for (const [x, pan, back] of [[400, 0, 400], [10, 0, 10], [400, 30, 430]]) {
      const { client, ctl, state, wait } = setup();
      const frame = () => ctl.update((wait(16), client.now()), 16);
      client.intents.emit({ t: 'PanTo', x: x!, y: 500 });
      frame();
      wait(ZOOM_STAY_MS);
      for (let i = 0; i < 3; i++) {
        client.intents.emit({ t: 'Zoom', delta: -1, anchorX: 1500, anchorY: 900 });
        if (i === 1 && pan) client.intents.emit({ t: 'Pan', dx: pan, dy: 0 });
        frame();
      }
      expect([state.camera.zoom, state.camera.x, state.camera.y], `${x} ${pan}`).toEqual([ZOOM_TACTICAL, back, 500]);
      client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: false });
      expect([state.camera.zoom, state.camera.x, state.camera.y]).toEqual([3, back, 500]);
    }
  });

  it('comes back at the zoom you played at, not at the last step on the way out', () => {
    const { client, state, wait } = setup();
    const zoom = (delta: number) => client.intents.emit({ t: 'Zoom', delta });
    const back = () => {
      client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: false });
      return state.camera.zoom;
    };
    wait(ZOOM_STAY_MS); // at 3, the zoom of the start
    for (let i = 0; i < 3; i++) zoom(-1);
    expect(state.camera.zoom).toBe(ZOOM_TACTICAL);
    expect(back()).toBe(3);
    // Pinches take their time: a second or two between them is no stay.
    wait(ZOOM_STAY_MS);
    for (let i = 0; i < 3; i++, wait(1800)) zoom(-1);
    expect(state.camera.zoom).toBe(ZOOM_TACTICAL);
    expect(back()).toBe(3);
    // Stayed a while on the way: that is the one.
    zoom(-1);
    wait(ZOOM_STAY_MS);
    zoom(-1);
    zoom(-1);
    expect(back()).toBe(2);
    // Zoomed in on purpose: there, however short.
    zoom(3);
    for (let i = 0; i < 5; i++) zoom(-1);
    expect(state.camera.zoom).toBe(ZOOM_TACTICAL);
    expect(back()).toBe(5);
  });
});

describe('hit testing', () => {
  it('picks units by radius (above structures) and structures by footprint', () => {
    const { client } = setup();
    expect(pickEntityAt(client, 12 * 16 + 8, 10 * 16 + 8)).toBe(2);
    expect(pickEntityAt(client, 12 * 16 + 8 + 3, 10 * 16 + 8 - 2)).toBe(2);
    expect(pickEntityAt(client, 5 * 16, 5 * 16)).toBe(50);
    expect(pickEntityAt(client, 41 * 16, 42 * 16)).toBe(60);
    expect(pickEntityAt(client, 41 * 16, 42 * 16, { filter: 'own' })).toBe(0);
    expect(pickEntityAt(client, 30 * 16 + 8, 30 * 16 + 8, { filter: 'enemy' })).toBe(9);
    expect(pickEntityAt(client, 60 * 16, 60 * 16)).toBe(0);
  });

  it('the ships of your side hide nothing that is under them: they are hit where there is nothing else', () => {
    const { t, client, wait } = setup();
    client.info!.players.push({ ...client.info!.players[1], id: 2, team: 0 });
    /** Somebody's ship over a tile, and what is hit there. */
    const over = (owner: number, tx: number, ty: number, dx = 0) => {
      const v = view(client.view!.tick + 1);
      v.units[0] = unit(1, owner, 'commander_t1', tx, ty, UF.COMMANDER | UF.AIR);
      t.views.emit(v);
      wait(500);
      return pickEntityAt(client, tx * 16 + 8 + dx, ty * 16 + 8);
    };
    for (const owner of [0, 2]) {
      expect(over(owner, 5, 5), 'a building of yours').toBe(50);
      expect(over(owner, 41, 41), 'an enemy building').toBe(60);
      expect(over(owner, 12, 10), 'a unit of yours').toBe(2);
      expect(over(owner, 30, 30), 'an enemy').toBe(9);
      expect(over(owner, 20, 40), 'open ground').toBe(1);
      expect(over(owner, 20, 40, 30), 'beside it').toBe(0);
    }
    // An enemy's ship is a target of its own.
    expect([over(1, 41, 41), over(1, 5, 5), over(1, 20, 40)]).toEqual([1, 1, 1]);
    // Of two the closer one.
    const v = view(client.view!.tick + 1);
    v.units[0] = unit(1, 0, 'commander_t1', 20, 40, UF.COMMANDER | UF.AIR);
    v.units.push(unit(7, 2, 'commander_t1', 20.25, 40, UF.COMMANDER | UF.AIR));
    t.views.emit(v);
    wait(500);
    expect([328, 332].map((x) => pickEntityAt(client, x, 648))).toEqual([1, 7]);
  });

  it('looks through a Core in flight: it has left the ground', () => {
    const { client } = setup();
    client.view!.structures.find((s) => s.id === 50)!.state = 'packed';
    expect(pickEntityAt(client, 5 * 16, 5 * 16)).toBe(0);
    expect(pickEntityAt(client, 41 * 16, 42 * 16)).toBe(60);
  });

  it('a unit that has made a wall of itself is hit on every tile of it (§15.6)', () => {
    const { client } = setup();
    const set = (id: number, flags: number, facing: number) => {
      const u = client.view!.units.find((o) => o.id === id)!;
      Object.assign(u, { def: 'rampart_walker', facing, flags: (u.flags & ~(UF.DEPLOYED | UF.DEPLOYING)) | flags });
    };
    // 9 is in the middle of tile (30, 30).
    const at = (dx: number, dy: number, filter: 'any' | 'own' = 'any') => pickEntityAt(client, 30 * 16 + 8 + dx, 30 * 16 + 8 + dy, { filter });
    const ends = () => [at(-22, 5), at(22, -5), at(5, -22), at(-5, 22), at(0, 0)];
    for (const [flags, facing, hit] of [
      [0, 4, [0, 0, 0, 0, 9]],
      [UF.DEPLOYING, 4, [0, 0, 0, 0, 9]],
      [UF.DEPLOYED, 4, [9, 9, 0, 0, 9]],
      [UF.DEPLOYED, 12, [9, 9, 0, 0, 9]],
      [UF.DEPLOYED, 0, [0, 0, 9, 9, 9]],
      [UF.DEPLOYED | UF.DEPLOYING, 4, [0, 0, 0, 0, 9]],
    ] as const) {
      set(9, flags, facing);
      expect(ends(), `${flags} ${facing}`).toEqual(hit);
    }
    set(9, UF.DEPLOYED, 4);
    expect(at(-27, 0)).toBe(0); // beyond the end
    expect(at(16, 0, 'own')).toBe(0);
    // Whoever stands in the middle of one of its tiles (its own side can) is hit there, the wall beside.
    set(2, UF.DEPLOYED, 4); // at (12, 10), and 3 at (13, 10)
    expect([13, 11].map((tx) => pickEntityAt(client, tx * 16 + 8, 10 * 16 + 8))).toEqual([3, 2]);
  });

  it('box-selects own selectable units only, excluding the commander by default', () => {
    const { client } = setup();
    const ids = entitiesInRect(client, 0, 0, 40 * 16, 40 * 16);
    expect(ids.sort()).toEqual([2, 3, 4]);
    expect(entitiesInRect(client, 40 * 16, 40 * 16, 0, 0, { includeCommander: true }).sort()).toEqual([1, 2, 3, 4]);
  });
});

describe('GameController', () => {
  it('selects, commands and assigns control groups', () => {
    const { t, client, state } = setup();
    client.intents.emit({ t: 'BoxSelect', x0: 11 * 16, y0: 9 * 16, x1: 14 * 16, y1: 11 * 16 });
    expect([...state.selection].sort()).toEqual([2, 3]);
    client.intents.emit({ t: 'Command', x: 20 * 16, y: 20 * 16, queue: true });
    expect(t.sent.at(-1)).toMatchObject({ t: 'move', units: [2, 3], x: 20 * 16 * PX, y: 20 * 16 * PX, queue: true, formation: true });
    client.intents.emit({ t: 'Command', x: 30 * 16 + 8, y: 30 * 16 + 8, target: 9 });
    expect(t.sent.at(-1)).toMatchObject({ t: 'attack', units: [2, 3], target: 9 });
    expect(state.markers.length).toBe(2);
    client.intents.emit({ t: 'ControlGroup', index: 1, op: 'assign' });
    expect(t.sent.at(-1)).toEqual({ t: 'control_group', index: 1, units: [2, 3] });
    client.intents.emit({ t: 'Select', id: null });
    expect(state.selection.size).toBe(0);
    client.intents.emit({ t: 'ControlGroup', index: 1, op: 'recall' });
    expect([...state.selection].sort()).toEqual([2, 3]);
    client.intents.emit({ t: 'Select', id: 4, add: true });
    expect(state.selection.size).toBe(3);
    client.intents.emit({ t: 'SelectSpecial', what: 'idle_builders' });
    expect(state.selection.size).toBe(0); // no builders in this view
  });

  it('your ship selected by itself goes for what you click on, as with nothing selected', () => {
    for (const preset of ['commander', 'classic'] as const) {
      const { t, client, state } = setup();
      state.preset = preset;
      const at = (tx: number, ty: number) => ({ x: tx * 16 + 8, y: ty * 16 + 8 });
      client.info!.ore[40 * W + 20] = 1;
      client.info!.oreAmount[40 * W + 20] = 100;
      setSelection(state, [1]);
      client.intents.emit({ t: 'Command', ...at(30, 30), target: 9 });
      expect(t.sent.at(-1), preset).toMatchObject({ t: 'cmdr', priority: 9 });
      client.intents.emit({ t: 'Command', ...at(20, 40) });
      expect(t.sent.at(-1), preset).toMatchObject({ t: 'cmdr', mineTile: 40 * W + 20 });
      // Among others it stays out of their orders.
      setSelection(state, [1, 2]);
      client.intents.emit({ t: 'Command', ...at(30, 30), target: 9 });
      expect(t.sent.at(-1), preset).toEqual({ t: 'attack', units: [2], target: 9, queue: false });
    }
  });

  it('with nothing selected, RMB on an enemy sets the commander priority target', () => {
    const { t, client } = setup();
    client.intents.emit({ t: 'Command', x: 30 * 16 + 8, y: 30 * 16 + 8, target: 9 });
    expect(t.sent.at(-1)).toMatchObject({ t: 'cmdr', priority: 9 });
  });

  describe('units that have set themselves up (§15.6, D-BEHAV-16)', () => {
    /** Rampart Walkers 2 and 3 of yours, whatever they are at, both selected. */
    const two = (a: number, b: number) => {
      const s = setup();
      [a, b].forEach((flags, i) => {
        const u = s.client.view!.units.find((o) => o.id === 2 + i)!;
        Object.assign(u, { def: 'rampart_walker', flags: u.flags | flags });
      });
      setSelection(s.state, [2, 3]);
      const { sent } = s.t;
      sent.length = 0;
      return { ...s, emit: s.client.intents.emit.bind(s.client.intents), take: () => sent.splice(0), told: () => s.state.alerts.map((a) => alertText(a.kind)) };
    };
    const [UNFOLDS, SET_UP, FOLDS] = [UF.DEPLOYING, UF.DEPLOYED, UF.DEPLOYING | UF.DEPLOYED];
    const THERE = { x: 20 * 16, y: 20 * 16 };

    it('say so instead of going nowhere', () => {
      for (const [a, b] of [[SET_UP, SET_UP], [UNFOLDS, SET_UP]]) {
        const s = two(a, b);
        s.emit({ t: 'Command', ...THERE });
        s.emit({ t: 'Command', ...THERE, queue: true });
        s.emit({ t: 'Command', ...THERE, attackMove: true });
        for (const mode of ['attack_move', 'guard', 'patrol'] as const) {
          s.emit({ t: 'SetMode', mode });
          s.emit({ t: 'Command', ...THERE });
          expect(s.state.mode, mode).toBe('normal');
        }
        expect([s.take(), s.state.markers, s.told()]).toEqual([[], [], ['PACK UP FIRST']]);
      }
    });

    it('as long as one can go, the order is for that one', () => {
      for (const [a, b] of [[SET_UP, 0], [FOLDS, SET_UP]]) {
        const s = two(a, b);
        s.emit({ t: 'Command', ...THERE });
        expect(s.take()).toMatchObject([{ t: 'move', units: [2, 3] }]);
        expect([s.state.markers.length, s.told()]).toEqual([1, []]);
      }
    });

    it('do from there what they can: shoot, stop, hold', () => {
      const s = two(SET_UP, SET_UP);
      s.emit({ t: 'Command', x: 30 * 16 + 8, y: 30 * 16 + 8, target: 9 });
      s.emit({ t: 'Command', ...THERE, forceFire: true });
      s.emit({ t: 'SetMode', mode: 'force_fire' });
      s.emit({ t: 'Command', ...THERE });
      s.emit({ t: 'UnitOrder', order: 'stop' });
      s.emit({ t: 'UnitOrder', order: 'hold' });
      expect(s.take().map((c) => c.t)).toEqual(['attack', 'attack_ground', 'attack_ground', 'stop', 'stance']);
      expect(s.told()).toEqual([]);
    });

    it('go where they are sent right after the order to pack up, before a view shows it', () => {
      const s = two(SET_UP, SET_UP);
      s.emit({ t: 'Ability', slot: 'Z' });
      s.emit({ t: 'Command', ...THERE });
      expect(s.take().map((c) => c.t)).toEqual(['deploy', 'move']);
      // And no more once they are told to set up again.
      s.emit({ t: 'Ability', slot: 'Z' });
      s.emit({ t: 'Command', ...THERE });
      expect([s.take().map((c) => c.t), s.told()]).toEqual([['deploy'], ['PACK UP FIRST']]);
      // One order for the group: with one of them on the move it means set up, for the other too, which stays as it is.
      const g = two(SET_UP, 0);
      g.emit({ t: 'Ability', slot: 'Z' });
      setSelection(g.state, [2]);
      g.emit({ t: 'Command', ...THERE });
      expect([g.take().map((c) => c.t), g.told()]).toEqual([['deploy'], ['PACK UP FIRST']]);
    });

    it('Z sets up or packs up, with Shift or QUEUE behind the orders before it', () => {
      const s = two(0, SET_UP);
      s.emit({ t: 'Ability', slot: 'Z', x: 5, y: 5, hold: true });
      s.emit({ t: 'Ability', slot: 'Z', x: 5, y: 5, hold: false });
      expect(s.take()).toEqual([{ t: 'deploy', units: [2, 3] }]);
      s.emit({ t: 'Ability', slot: 'Z', x: 5, y: 5, hold: true, queue: true });
      expect(s.take()).toEqual([{ t: 'deploy', units: [2, 3], queue: true }]);
      s.emit({ t: 'QueueToggle' });
      s.emit({ t: 'Ability', slot: 'Z' });
      expect(s.take()).toEqual([{ t: 'deploy', units: [2, 3], queue: true }]);
    });
  });

  it('sends the hurt ones to your Repair Depot, and only aircraft to an Airpad (§9.2)', () => {
    const { t, client, state } = setup();
    const v = view(3);
    v.units[1].hp = 40; // a rifleman; unit 3 is whole
    v.units.push({ ...unit(5, 0, 'gunship', 20, 20, UF.AIR), hp: 10 });
    v.structures.push(struct(70, 0, 'repair_depot', 20, 20, 3, 3), struct(71, 0, 'airpad', 30, 20, 3, 3), struct(72, 1, 'repair_depot', 40, 20, 3, 3), struct(73, 0, 'repair_depot', 50, 20, 3, 3, 'building'));
    t.views.emit(v);
    const click = (ids: number[], target: number, tx: number) => {
      state.selection = new Set(ids);
      t.sent.length = 0;
      client.intents.emit({ t: 'Command', x: tx * 16 + 24, y: 20 * 16 + 24, target });
      return t.sent;
    };
    expect(click([2, 3, 5], 70, 20)).toMatchObject([{ t: 'repair', units: [2, 5], target: 70 }]);
    expect(click([2, 3, 5], 71, 30)).toMatchObject([{ t: 'repair', units: [5], target: 71 }]);
    // Nobody hurt, nobody it mends, or it isn't finished yet: just go there.
    expect(click([3], 70, 20)).toMatchObject([{ t: 'move', units: [3] }]);
    expect(click([2, 3], 71, 30)).toMatchObject([{ t: 'move', units: [2, 3] }]);
    expect(click([2], 73, 50)).toMatchObject([{ t: 'move', units: [2] }]);
    // An enemy's Depot is a target like any other.
    expect(click([2], 72, 40)).toMatchObject([{ t: 'attack', units: [2], target: 72 }]);
  });

  it('queues units and places plans (desktop immediate, phone plan-then-confirm)', () => {
    const { t, client, state } = setup();
    client.intents.emit({ t: 'Build', id: 'rifleman', count: 5 });
    expect(t.sent.at(-1)).toEqual({ t: 'produce', def: 'rifleman', count: 5 });
    client.intents.emit({ t: 'QuickBuild', letter: 'b' });
    expect(state.mode).toBe('place');
    expect(state.placement?.defId).toBe('barracks');
    client.intents.emit({ t: 'PlacePlan', x: 9 * 16, y: 5 * 16 + 8 }); // just east of the core
    expect(t.sent.at(-1)).toEqual({ t: 'plan_add', plans: [{ def: 'barracks', tx: 8, ty: 4, rot: 0 }] });
    expect(state.mode).toBe('normal');

    state.layout = 'phone';
    client.intents.emit({ t: 'Build', id: 'copper_wall' });
    expect(state.placement?.confirm).toBe(true);
    const before = t.sent.length;
    client.intents.emit({ t: 'PlaceLine', x0: 20 * 16 + 8, y0: 20 * 16 + 8, x1: 24 * 16 + 8, y1: 20 * 16 + 8 });
    expect(state.placement?.ghosts.length).toBe(5);
    expect(t.sent.length).toBe(before);
    client.intents.emit({ t: 'RemovePlanAt', x: 22 * 16 + 4, y: 20 * 16 + 4 });
    expect(state.placement?.ghosts.length).toBe(4);
    client.intents.emit({ t: 'ConfirmPlans' });
    const add = t.sent.at(-1) as Extract<Command, { t: 'plan_add' }>;
    expect(add.t).toBe('plan_add');
    expect(add.plans.length).toBe(4);
    // Plans shifted onto blocked tiles stay pending instead of being sent (the server would reject them).
    client.intents.emit({ t: 'PlaceLine', x0: 20 * 16 + 8, y0: 26 * 16 + 8, x1: 21 * 16 + 8, y1: 26 * 16 + 8 });
    expect(state.placement?.ghosts.length).toBe(2);
    client.intents.emit({ t: 'ShiftPlans', dx: -10_000, dy: 0 }); // off the map
    const sent = t.sent.length;
    client.intents.emit({ t: 'ConfirmPlans' });
    expect(t.sent.length).toBe(sent);
    expect(state.placement?.ghosts.length).toBe(2);
    client.intents.emit({ t: 'ShiftPlans', dx: 10_000, dy: 0 });
    client.intents.emit({ t: 'ConfirmPlans' });
    expect((t.sent.at(-1) as Extract<Command, { t: 'plan_add' }>).plans.length).toBe(2);
    expect(state.placement?.ghosts.length).toBe(0);
    client.intents.emit({ t: 'Cancel' });
    expect(state.placement).toBeNull();
  });

  it('zooms in integer steps into Tactical View, Esc opens the menu and pauses offline', () => {
    const { t, client, state } = setup();
    state.camera.zoom = 2;
    client.intents.emit({ t: 'Zoom', delta: -1 });
    expect(state.camera.zoom).toBe(1);
    client.intents.emit({ t: 'Zoom', delta: -1 });
    expect(state.camera.zoom).toBe(0);
    expect(state.overlays.tactical).toBe(true);
    client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical' });
    expect(state.camera.zoom).toBe(2); // where the steps out began
    client.intents.emit({ t: 'Zoom', delta: 10 });
    expect(state.camera.zoom).toBe(6);
    client.intents.emit({ t: 'Cancel' });
    expect(state.menuOpen).toBe(true);
    expect(t.paused.at(-1)).toBe(true);
  });
});

describe('settings', () => {
  it('merges stored settings over defaults and drops wrong types', () => {
    const s = mergeSettings({ preset: 'classic', edgePanSpeed: 'fast', volume: { master: 30, music: 500 }, bindings: { fly_up: 'KeyI', bad: 3 } });
    expect(s.preset).toBe('classic');
    expect(s.edgePanSpeed).toBe(DEFAULT_SETTINGS.edgePanSpeed);
    expect(s.volume).toEqual({ ...DEFAULT_SETTINGS.volume, master: 30 });
    expect(s.bindings).toEqual({ fly_up: 'KeyI' });
  });

  it('ability keys show where it goes until you choose otherwise; what the old setting had saved by itself doesn\'t count (D-CLIENT-56)', () => {
    expect([mergeSettings({}), mergeSettings({ smartCast: 'press' }), mergeSettings({ castOn: 'press' })].map((s) => s.castOn)).toEqual(['release', 'release', 'press']);
  });

  it('kill feed shows big kills and kills involving you; Full kill feed adds team kills', () => {
    const { t, state } = setup();
    const kills = (tick: number) => ({
      ...view(tick),
      events: [
        { t: 'kill' as const, killer: 0, victim: 1, what: 'rifleman' },
        { t: 'kill' as const, killer: 2, victim: 1, what: 'rifleman' },
        { t: 'kill' as const, killer: 3, victim: 4, what: 'titan', big: true },
      ],
    });
    t.views.emit(kills(3));
    expect(state.killFeed.map((k) => k.killer)).toEqual([0, 3]);
    state.settings = { ...state.settings, fullKillFeed: true };
    t.views.emit(kills(4));
    expect(state.killFeed.map((k) => k.killer)).toEqual([0, 3, 0, 2, 3]);
  });
});

// ------------------------------------------------------------------------------------------ Orbital View (§4.1–§4.4)
describe('drop phase and landing', () => {
  function bowlInfo(): MatchInfo {
    const sim = new Sim({
      seed: 7,
      mapId: 'scrapyard_bowl',
      settings: defaultSettings({ mapId: 'scrapyard_bowl' }),
      players: [0, 1].map((id) => ({ id, name: `P${id}`, faction: 'plunder' as const, team: id, color: id })),
    });
    return buildMatchInfo(sim.world, 0);
  }

  function dropView(info: MatchInfo, tick: number, phase: ViewSnapshot['phase'], drop: DropView | null): ViewSnapshot {
    const n = info.mapW * info.mapH;
    const you = { pid: 0, coreId: 0, coreTier: 1, commanderId: 0, buildableVersion: 1, buildable: new Uint8Array(n), severed: null, buildables: [], autoBuy: false, drop } as unknown as PrivateState;
    return {
      tick, phase, matchSec: 0, touchdownTick: 0, graceEndTick: 0, night: false, winnerTeam: -1, exposure: false, players: [],
      units: [], structures: [], ghosts: [], projectiles: [], pickups: [], fogVersion: tick, fog: new Uint8Array(n), tilePatches: null, events: [], you,
    };
  }

  function dropSetup() {
    const info = bowlInfo();
    const t = new FakeTransport();
    const state = createClientState(DEFAULT_SETTINGS, 'desktop', { w: 1280, h: 720, cssW: 1280, cssH: 720, dpr: 1, safe: NO_INSETS }, 2, 3);
    let now = 1000;
    const client = new GameClient({ transport: t, state, now: () => now });
    const ctl = new GameController(client);
    t.inits.emit(info);
    let tick = 0;
    const emit = (phase: ViewSnapshot['phase'], drop: DropView | null) => {
      t.views.emit(dropView(info, ++tick, phase, drop));
      now += 50;
      ctl.update(now, 50);
    };
    const step = (ms: number) => {
      now += ms;
      ctl.update(now, ms);
    };
    return { info, t, client, ctl, state, emit, step };
  }

  const base = (o: Partial<DropView> = {}): DropView => ({ endTick: 600, pick: null, locked: false, pins: [], land: null, ...o });

  it('shows the whole map at an integer tile size and sends snapped picks', () => {
    const { info, t, client, state, emit } = dropSetup();
    state.selection.add(5);
    emit('drop', base());
    expect(state.camera.zoom).toBe(ZOOM_TACTICAL);
    expect(state.camera.tacticalPx).toBeGreaterThanOrEqual(2);
    expect(state.camera.follow).toBe(false);
    expect(state.selection.size).toBe(0);
    // A click on the map edge (invalid ground) is moved to the nearest valid centre before it is sent.
    client.intents.emit({ t: 'DropPick', x: 0, y: 0 });
    const pick = t.sent.at(-1) as Extract<Command, { t: 'drop_pick' }>;
    expect(pick.t).toBe('drop_pick');
    expect(pickValid(info, pick.x, pick.y)).toBe(true);
    expect(state.drop).toEqual({ x: pick.x, y: pick.y, locked: false });
    // RANDOM SPOT picks valid ground too.
    client.intents.emit({ t: 'DropRandom' });
    const rnd = t.sent.at(-1) as Extract<Command, { t: 'drop_pick' }>;
    expect(rnd.t).toBe('drop_pick');
    expect(pickValid(info, rnd.x, rnd.y)).toBe(true);
  });

  it('locks in once, then ignores new picks; only drop and menu intents work in orbit', () => {
    const { t, client, state, emit } = dropSetup();
    emit('drop', base());
    client.intents.emit({ t: 'DropLock' });
    expect(t.sent.length).toBe(0); // nothing picked yet
    client.intents.emit({ t: 'DropPick', x: 40 * 16, y: 40 * 16 });
    client.intents.emit({ t: 'DropLock' });
    expect(t.sent.at(-1)).toEqual({ t: 'drop_lock' });
    expect(state.drop?.locked).toBe(true);
    const n = t.sent.length;
    client.intents.emit({ t: 'DropPick', x: 60 * 16, y: 60 * 16 });
    client.intents.emit({ t: 'DropRandom' });
    client.intents.emit({ t: 'DropLock' });
    client.intents.emit({ t: 'Build', id: 'rifleman', count: 5 });
    client.intents.emit({ t: 'Command', x: 50 * 16, y: 50 * 16 });
    client.intents.emit({ t: 'Zoom', delta: 1 });
    expect(t.sent.length).toBe(n);
    expect(state.camera.zoom).toBe(ZOOM_TACTICAL);
    client.intents.emit({ t: 'Cancel' });
    expect(state.menuOpen).toBe(true);
  });

  it('already tells the match about auto-buy (D-ECON-13)', () => {
    const { t, state, emit } = dropSetup();
    state.settings = { ...state.settings, autoBuy: true };
    emit('drop', base());
    expect(t.sent).toEqual([{ t: 'auto_buy', on: true }]);
  });

  it('centres the landing on your spot, pans from the pin when rerouted, and hands back the camera at touchdown', () => {
    const { t, client, state, emit, step } = dropSetup();
    state.camera.zoom = 3;
    emit('drop', base());
    client.intents.emit({ t: 'DropPick', x: 40 * 16, y: 40 * 16 });
    const pin = { x: (t.sent.at(-1) as { x: number }).x, y: (t.sent.at(-1) as { y: number }).y };
    // Rerouted: the camera starts on the pin and eases to the Core's real centre.
    const land = { tx: 60, ty: 30, rerouted: true, startTick: 600, impactTick: 650 };
    expect(state.camera.map).toBeNull(); // the Orbital View places the map its own way
    emit('landing', base({ pick: pin, land }));
    expect(state.camera.zoom).toBe(3);
    expect([state.camera.tacticalPx, state.camera.map]).toEqual([0, null]);
    expect(Math.abs(state.camera.x - pin.x * 16)).toBeLessThanOrEqual(8 * 16 * 0.2 + 16);
    step(REROUTE_PAN_MS / 2);
    const mid = state.camera.x;
    expect(mid).toBeGreaterThan(pin.x * 16);
    expect(mid).toBeLessThan((land.tx + 2) * 16);
    step(REROUTE_PAN_MS);
    expect(state.camera.x).toBe((land.tx + 2) * 16);
    expect(state.camera.y).toBe((land.ty + 2) * 16);
    // Touchdown: the match proper; the pick state goes away and the pixel zoom stays.
    emit('grace', null);
    expect(state.drop).toBeNull();
    expect(state.camera.zoom).toBe(3);
    expect(state.camera.map).toMatchObject({ still: true });
  });

  it('uses the whole screen in orbit and for the landing, then glides the view to the HUD’s focus (D-CLIENT-34)', () => {
    const { state, emit, step } = dropSetup();
    const { w, h } = state.screen;
    const centre = { x: Math.floor(w / 2), y: Math.floor(h / 2) };
    const focus = viewFocus({ screenW: w, screenH: h, hudScale: state.hudScale, layout: state.layout, leftHanded: false });
    expect(focus.x).toBeLessThan(centre.x); // left of the raw centre: the sidebar covers the right
    emit('drop', base());
    expect(state.focus).toBeNull();
    emit('landing', base({ land: { tx: 20, ty: 70, rerouted: false, startTick: 600, impactTick: 650 } }));
    expect(cameraAnchor(state)).toEqual(centre);
    const cam = { ...state.camera };
    emit('grace', null);
    // On the way: monotonic, whole px, no jump at the start.
    let last = centre.x;
    expect(centre.x - cameraAnchor(state).x).toBeLessThan((centre.x - focus.x) * 0.5);
    for (let i = 0; i < 12; i++) {
      step(FOCUS_GLIDE_MS / 10);
      const at = cameraAnchor(state);
      expect(at.x).toBeLessThanOrEqual(last);
      expect(at.x).toBeGreaterThanOrEqual(focus.x);
      expect([Number.isInteger(at.x), Number.isInteger(at.y)]).toEqual([true, true]);
      last = at.x;
    }
    expect(state.focus).toEqual(focus);
    // Only the picture moved: the camera still looks at the same place.
    expect([state.camera.x, state.camera.y]).toEqual([cam.x, cam.y]);
  });

  it('a landing that was not rerouted starts centred on the spot', () => {
    const { state, emit } = dropSetup();
    emit('drop', base());
    emit('landing', base({ land: { tx: 20, ty: 70, rerouted: false, startTick: 600, impactTick: 650 } }));
    expect(state.camera.x).toBe(22 * 16);
    expect(state.camera.y).toBe(72 * 16);
    expect(state.camera.zoom).toBeGreaterThan(0);
  });
});
