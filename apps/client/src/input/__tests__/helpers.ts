// Test fixtures for the input adapters: a GameClient fed one synthetic view (no sim, no Pixi), a fake
// renderer that maps screen ↔ world like the real one (camera centre, effectiveScale), a fake HUD
// (a sidebar on the right edge), a fake clock and an intent recorder.
import '@fallpoint/shared';
import { defaultSettings, type Command } from '@fallpoint/shared';
import { FOG_VISIBLE, SF, UF, type MatchInfo, type PrivateState, type SpectateView, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { Listeners, type MatchTransport, type TransportStatus } from '../../net/transport';
import { GameClient } from '../../game/client';
import type { Hud, Renderer } from '../../game/contracts';
import { GameController } from '../../game/controller';
import type { Intent } from '../../game/intents';
import { NO_INSETS, effectiveScale } from '../../game/layout';
import { DEFAULT_SETTINGS, type Layout, type Settings } from '../../game/settings';
import { cameraAnchor, createClientState, type ClientState } from '../../game/state';
import { createContext, type InputContext, type PointerIn, type PointerKind } from '../context';

export const MAP = 64;
const SUB = 256;
/** Physical screen size used by every fixture. */
export const SCREEN_W = 1280;
export const SCREEN_H = 720;
/** The fake HUD: a sidebar this wide on the right edge. */
export const HUD_W = 160;

// Entity ids in the fixture view.
export const COMMANDER = 1;
export const RIFLE_A = 2;
export const RIFLE_B = 3;
export const HARVESTER = 4;
export const ENEMY = 9;
export const CORE = 50;
export const BARRACKS = 51;
export const PLAN = 52;
export const ENEMY_BARRACKS = 60;
/** Ore patch tiles (inclusive). */
export const ORE = { tx0: 20, ty0: 14, tx1: 22, ty1: 16 };

class FakeTransport implements MatchTransport {
  readonly kind = 'local' as const;
  sent: Command[] = [];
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
  setPaused() {}
  setSpeed() {}
  close() {}
}

function info(): MatchInfo {
  const n = MAP * MAP;
  const ore = new Uint8Array(n);
  const oreAmount = new Uint8Array(n);
  for (let ty = ORE.ty0; ty <= ORE.ty1; ty++) {
    for (let tx = ORE.tx0; tx <= ORE.tx1; tx++) {
      ore[ty * MAP + tx] = 1;
      oreAmount[ty * MAP + tx] = 200;
    }
  }
  return {
    version: 1, mapId: 't', mapName: 'T', seed: 1, settings: defaultSettings(),
    players: [
      { id: 0, name: 'Me', faction: 'plunder', team: 0, color: 0, isBot: false },
      { id: 1, name: 'Foe', faction: 'bulwark', team: 1, color: 1, isBot: true },
    ],
    you: 0, team: 0, mapW: MAP, mapH: MAP,
    terrain: new Uint8Array(n), elevation: new Uint8Array(n), ore, oreAmount, coreRadius: 18, sites: [], tick: 0,
  };
}

function unit(id: number, owner: number, def: string, tx: number, ty: number, flags = 0): UnitView {
  const rel = owner === 0 ? UF.OWN | UF.SELECTABLE : UF.HOSTILE;
  return { id, owner, def, x: (tx * 16 + 8) * SUB, y: (ty * 16 + 8) * SUB, facing: 0, turret: 0, hp: 100, maxHp: 100, rank: 0, flags: flags | rel, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0, cast: null, charge: -1 };
}

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, state: StructureView['state'] = 'active'): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state, progress: 1000, hp: 1, maxHp: 1, flags: owner === 0 ? SF.OWN : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest' };
}

function view(tick: number): ViewSnapshot {
  const n = MAP * MAP;
  const you = {
    pid: 0, alive: true, coreId: CORE, coreTier: 1, commanderId: COMMANDER, buildableVersion: 1, buildable: new Uint8Array(n).fill(1), severed: null,
    commanderRespawnTick: -1, abilities: { signature: 0, flare: 0 }, abilityReady: {}, charge: {}, contraband: [], clouds: [], shields: [], channel: null,
    cash: 0, materials: {}, power: { gen: 0, demand: 0, stored: 0, cap: 0, satisfaction: 1000 }, trade: null, autoBuy: false, upgrades: [], relics: [], pings: [], sweepReadyTick: 0, relaunch: null, relaunchReadyTick: 0, relaunchFree: false, exile: null,
    salvage: null, smoke: [], surge: null, vote: null, veils: [], beams: [], outposts: [], superweapon: null, chronoUntil: 0, naniteUntil: 0, drop: null, rebuildGhosts: [], queues: [],
    buildables: [
      { id: 'rifleman', kind: 'unit', tab: 'INF', cat: 'infantry', cost: {}, enabled: true, reason: null, afford: true, hotkey: 'R', queued: 0, progress: 0 },
      { id: 'barracks', kind: 'structure', tab: 'CMD', cat: null, cost: {}, enabled: true, reason: null, afford: true, hotkey: 'B', queued: 0, progress: 0 },
      { id: 'refinery', kind: 'structure', tab: 'CMD', cat: null, cost: {}, enabled: true, reason: null, afford: true, hotkey: 'R', queued: 0, progress: 0 },
      { id: 'copper_wall', kind: 'structure', tab: 'DEF', cat: null, cost: {}, enabled: true, reason: null, afford: true, hotkey: 'W', queued: 0, progress: 0 },
    ],
  } as unknown as PrivateState;
  return {
    tick, phase: 'live', matchSec: 0, touchdownTick: 0, graceEndTick: 0, night: false, winnerTeam: -1, exposure: false, players: [],
    units: [
      unit(COMMANDER, 0, 'commander_t1', 10, 10, UF.COMMANDER | UF.AIR),
      unit(RIFLE_A, 0, 'rifleman', 12, 10, UF.IDLE),
      unit(RIFLE_B, 0, 'rifleman', 13, 10),
      unit(HARVESTER, 0, 'harvester', 14, 12),
      unit(ENEMY, 1, 'rifleman', 26, 20),
    ],
    structures: [
      struct(CORE, 0, 'core', 4, 4, 4, 4),
      struct(BARRACKS, 0, 'barracks', 16, 4, 2, 3),
      struct(PLAN, 0, 'copper_wall', 24, 4, 1, 1, 'plan'),
      struct(ENEMY_BARRACKS, 1, 'barracks', 40, 40, 2, 3),
    ],
    ghosts: [], projectiles: [], pickups: [], fogVersion: tick, fog: new Uint8Array(n).fill(FOG_VISIBLE), tilePatches: null, events: [], you,
  };
}

export interface Fixture {
  client: GameClient;
  /** The real controller (with `controller: true`), else null. */
  ctl: GameController | null;
  st: ClientState;
  ctx: InputContext;
  transport: FakeTransport;
  renderer: Renderer;
  hud: Hud;
  /** Every intent emitted since setup (or the last `take()`). */
  intents: Intent[];
  /** Returns the recorded intents and clears the record. */
  take(): Intent[];
  clock: { t: number };
  /** Screen px (physical) of a world point at the current camera. */
  toScreen(wx: number, wy: number): { x: number; y: number };
  /** Screen px of a tile's centre. */
  tile(tx: number, ty: number): { x: number; y: number };
}

export interface FixtureOptions {
  layout?: Layout;
  settings?: Partial<Settings>;
  dpr?: number;
  /** Run the real GameController on the intents (selection, placement, camera change). */
  controller?: boolean;
  zoom?: number;
}

export function setup(o: FixtureOptions = {}): Fixture {
  const dpr = o.dpr ?? 1;
  const transport = new FakeTransport();
  const settings: Settings = { ...DEFAULT_SETTINGS, ...o.settings };
  const st = createClientState(settings, o.layout ?? 'desktop', { w: SCREEN_W, h: SCREEN_H, cssW: SCREEN_W / dpr, cssH: SCREEN_H / dpr, dpr, safe: NO_INSETS }, 2, o.zoom ?? 2);
  const clock = { t: 1000 };
  const client = new GameClient({ transport, state: st, now: () => clock.t });
  transport.inits.emit(info());
  transport.views.emit(view(1));
  clock.t += 50;
  transport.views.emit(view(2));
  clock.t += 200;
  st.camera.x = 16 * 16;
  st.camera.y = 12 * 16;
  st.camera.follow = false;

  const scale = () => effectiveScale(st.camera.zoom, st.hudScale, st.camera.tacticalPx);
  const renderer: Renderer = {
    update() {},
    resize() {},
    screenToWorld: (sx, sy) => ({ x: st.camera.x + (sx - cameraAnchor(st).x) / scale(), y: st.camera.y + (sy - cameraAnchor(st).y) / scale() }),
    worldToScreen: (wx, wy) => ({ x: (wx - st.camera.x) * scale() + cameraAnchor(st).x, y: (wy - st.camera.y) * scale() + cameraAnchor(st).y }),
    nativeSize: () => ({ w: st.screen.w / scale(), h: st.screen.h / scale(), scale: scale() }),
    destroy() {},
  };
  const hud: Hud = { update() {}, resize() {}, hitTest: (sx) => sx >= st.screen.w - HUD_W, destroy() {} };
  const ctl = o.controller ? new GameController(client, renderer) : null;
  const intents: Intent[] = [];
  client.intents.history = intents;
  const ctx = createContext(client, renderer, hud);
  return {
    client,
    ctl,
    st,
    ctx,
    transport,
    renderer,
    hud,
    intents,
    take() {
      const out = intents.slice();
      intents.length = 0;
      return out;
    },
    clock,
    toScreen: (wx, wy) => renderer.worldToScreen(wx, wy),
    tile: (tx, ty) => renderer.worldToScreen(tx * 16 + 8, ty * 16 + 8),
  };
}

/** You are out (§13.10): the next snapshot, seen through `pid` (0: your own view still runs on). */
export function fallen(f: Pick<Fixture, 'client' | 'transport'>, pid: number, o: Partial<SpectateView> = {}, edit: (v: ViewSnapshot) => void = () => {}): void {
  const last = f.client.view!;
  const v: ViewSnapshot = {
    ...last,
    tick: last.tick + 1,
    events: [],
    you: { ...last.you, pid, alive: pid !== 0, spectate: { placement: 2, behind: 0, until: 0, options: [{ player: 1, behind: 0 }], ...o } },
  };
  edit(v);
  f.transport.views.emit(v);
}

/** The Tactical View one frame in, as a match shows it (needs `controller: true`); `size` = the map's in tiles. */
export function openMap(f: Fixture, size = MAP): void {
  f.client.info!.mapW = f.client.info!.mapH = size;
  f.client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: true });
  f.clock.t += 16;
  f.client.beginFrame(f.clock.t);
  f.ctl!.update(f.clock.t, 16);
  f.take();
}

/** A pointer sample (the adapters copy what they need, so a fresh object per call is fine in tests). */
export function ptr(kind: PointerKind, id: number, x: number, y: number, t: number, extra: Partial<PointerIn> = {}): PointerIn {
  return { id, kind, x, y, t, button: 0, buttons: 1, meta: false, shift: false, ctrl: false, alt: false, ...extra };
}

/** Intent types in order (compact assertions). */
export function types(list: Intent[]): string[] {
  return list.map((i) => i.t);
}
