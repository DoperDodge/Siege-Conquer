// Hit testing + intent → command translation on synthetic view data (no sim, no Pixi).
import '@fallpoint/shared';
import { defaultSettings, type Command } from '@fallpoint/shared';
import { FOG_VISIBLE, SF, UF, type MatchInfo, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { Listeners, type MatchTransport, type TransportStatus } from '../../net/transport';
import { GameClient } from '../client';
import { GameController } from '../controller';
import { entitiesInRect, pickEntityAt } from '../hittest';
import { DEFAULT_SETTINGS, mergeSettings } from '../settings';
import { createClientState } from '../state';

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
  return { id, owner, def, x: (tx * 16 + 8) * PX, y: (ty * 16 + 8) * PX, facing: 0, turret: 0, hp: 100, maxHp: 100, rank: 0, flags: flags | rel, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null };
}

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, state: StructureView['state'] = 'active'): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state, progress: 1000, hp: 1, maxHp: 1, flags: owner === 0 ? SF.OWN : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0 };
}

function view(tick: number): ViewSnapshot {
  const n = W * H;
  const you = {
    pid: 0, coreId: 50, coreTier: 1, commanderId: 1, buildableVersion: 1, buildable: new Uint8Array(n).fill(1), severed: null,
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
  const state = createClientState(DEFAULT_SETTINGS, 'desktop', { w: 1920, h: 1080, cssW: 1920, cssH: 1080, dpr: 1 }, 3, 3);
  let now = 1000;
  const client = new GameClient({ transport: t, state, now: () => now });
  const ctl = new GameController(client);
  t.inits.emit(info());
  t.views.emit(view(1));
  now += 50;
  t.views.emit(view(2));
  now += 200;
  return { t, client, ctl, state };
}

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

  it('with nothing selected, RMB on an enemy sets the commander priority target', () => {
    const { t, client } = setup();
    client.intents.emit({ t: 'Command', x: 30 * 16 + 8, y: 30 * 16 + 8, target: 9 });
    expect(t.sent.at(-1)).toMatchObject({ t: 'cmdr', priority: 9 });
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
    expect(state.camera.zoom).toBe(1);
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
