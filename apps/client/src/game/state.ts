// Mutable client-side state (owned by the client; never sent to the server except where the
// controller turns it into Commands). Renderer, HUD and input read and write it directly; it holds
// no Pixi objects so it can be unit-tested and serialized for debugging.
//
// Units: camera x/y are world px (native pixels, integers); zoom is the integer native→physical
// pixel scale 1..6, or 0 = Tactical View (§18.1, §18.6). Screen sizes are physical pixels.

import type { MaterialId, SidebarTab } from '@fallpoint/shared';
import { PX_PER_TILE, type PlanSpec } from '@fallpoint/shared';
import type { MedalId } from '@fallpoint/shared/data/medals';
import type { PlacementPreview } from '@fallpoint/shared/net/index';
import type { MapView } from '../hud/layout';
import type { AimState } from './aim';
import type { FinaleState } from './finale';
import { ZOOM_TACTICAL, type Insets } from './layout';
import type { ControlPreset, Layout, Settings } from './settings';

/**
 * §17.1–17.4 interaction modes. 'command' = phone units mode; G/P/A-move/force-fire wait for a target; 'aim' = a
 * relic, Sweep or Core Relaunch waits for its target (ClientState.aim, game/aim.ts).
 */
export type InputMode = 'normal' | 'place' | 'sell' | 'repair' | 'command' | 'attack_move' | 'force_fire' | 'patrol' | 'guard' | 'aim';

export interface Camera {
  /** World px of the view centre (integers). */
  x: number;
  y: number;
  /** 1..6 = integer pixel scale; 0 = Tactical View. */
  zoom: number;
  /** The pixel zoom to go back to from the Tactical View: the one you played at (GameController.zoom). */
  lastZoom: number;
  /** Camera follows the commander (desktop/tablet F; phone: the commander follows the camera instead). */
  follow: boolean;
  /** Tile size in the Tactical View and the Orbital View (whole screen px; 0 = from the HUD scale). */
  tacticalPx: number;
  /** Where the Tactical View has the map (§18.6, D-CLIENT-46), known at every zoom; null in the drop and the landing. */
  map: MapView | null;
}

export interface Screen {
  /** Backing-store size in physical pixels. */
  w: number;
  h: number;
  /** CSS size. */
  cssW: number;
  cssH: number;
  dpr: number;
  /** Physical px along each edge that the HUD keeps clear: notch, rounded corners, home indicator (D-CLIENT-37). */
  safe: Insets;
}

export interface HoverState {
  /** Cursor in screen px (physical) and world px; NaN when the pointer is outside the canvas. */
  sx: number;
  sy: number;
  wx: number;
  wy: number;
  tx: number;
  ty: number;
  /** Entity under the cursor (0 = none). Written by the input system each frame. */
  entityId: number;
  /** HUD element under the cursor consumes the pointer. */
  overHud: boolean;
}

export interface PlacementState {
  defId: string;
  rot: number;
  /** Line placement anchor (tile), set while dragging. */
  lineStart: { tx: number; ty: number } | null;
  /** Plan-then-confirm (§17.4, phone default): taps add pending ghosts until ✓; otherwise plans are sent immediately. */
  confirm: boolean;
  /** Diagonal lines (phone DIAG toggle). */
  diagonal: boolean;
  /** Phone: pending plans shown as ghosts until ✓ (§17.4). Desktop sends plans immediately. */
  ghosts: PlanSpec[];
  /** Preview for the def under the cursor, recomputed by the controller each frame. */
  preview: PlacementPreview | null;
  /** Previews for a line drag (one per segment). */
  linePreview: PlacementPreview[];
}

export interface AlertEntry {
  kind: string;
  /** World sub-units (as sent by the sim). */
  x: number;
  y: number;
  tick: number;
  /** performance.now() when received. */
  time: number;
}

export interface BannerEntry {
  text: string;
  sub?: string;
  time: number;
  /** performance.now() when it should disappear. */
  until: number;
}

/** A medal of the player whose view this is (data/medals.ts): on screen, or waiting for its turn (game/medals.ts). */
export interface MedalEntry {
  player: number;
  id: MedalId;
  /** performance.now() when it came on screen, −1 while it waits. */
  since: number;
}

export interface KillFeedEntry {
  killer: number;
  victim: number;
  /** What fell (a def id), or the medal `victim` has earned. */
  what: string;
  big: boolean;
  medal?: boolean;
  eliminated?: boolean;
  placement?: number;
  /** A connection change of `victim` (§22.4: LINK LOST / back / Caretaker / Abandoned) instead of a kill. */
  presence?: 'online' | 'offline' | 'caretaker' | 'abandoned';
  /** The Afterlife Vote instead of a kill: it is on (zone −1), or the zone it chose and how many voted. */
  vote?: { zone: number; votes: number };
  time: number;
}

export interface ChatLine {
  from: number;
  text: string;
  team: boolean;
  time: number;
}

/** Instant feedback (§21.7): move/attack markers drawn locally before the server confirms. */
export interface MarkerEntry {
  kind: 'move' | 'attack' | 'attack_move' | 'rally' | 'ping' | 'patrol' | 'guard' | 'mine';
  /** World px. */
  x: number;
  y: number;
  time: number;
}

/** You are out and watch the match go on (§13.10): the view is that of the player you watch (GameClient.me). */
export interface SpectateState {
  /** Asked for, but the view hasn't switched yet: a delayed match may have to catch up first (−1 = nobody). */
  pick: number;
}

/** What a tooltip or an info card says. */
export interface InfoText {
  title: string;
  lines?: { text: string; color?: number }[];
}

export interface ClientState {
  camera: Camera;
  screen: Screen;
  /**
   * Where on the screen (whole physical px) the camera's point shows (D-CLIENT-34): the middle of the map the HUD
   * leaves clear, so neither your ship nor a place you jump to ends up behind a panel. Kept by the controller; null =
   * the screen's centre (the Orbital View and the landing, which have the whole screen).
   */
  focus: { x: number; y: number } | null;
  /** Current layout (auto-detected per §17.0 unless overridden in Settings). */
  layout: Layout;
  preset: ControlPreset;
  /** Integer HUD scale (§18.1 formula + Settings step). */
  hudScale: number;
  selection: Set<number>;
  /** Bumped whenever `selection` changes (HUD re-layout without diffing sets). */
  selectionVersion: number;
  /** Control groups 0..9 (key 1 → index 1, key 0 → index 0). Mirrored to the server for reconnection (§22.4). */
  controlGroups: number[][];
  hover: HoverState;
  mode: InputMode;
  /** Phone Queue toggle: orders queue without Shift. */
  queueToggle: boolean;
  placement: PlacementState | null;
  /** The power being aimed while mode is 'aim' (§13.3, §9.2, §13.8), else null. */
  aim: AimState | null;
  /** Signal Scrambler (§13.3): the player picker is open for this relic slot, else null. */
  picker: { slot: 0 | 1; relic: string } | null;
  /** The trade window (§8.8, hud/trade.ts) is open on this material, or on the contraband desk; else null. */
  trade: { material: MaterialId; shop?: boolean } | null;
  overlays: { grid: boolean; tactical: boolean; ranges: boolean; scoreboard: boolean };
  alerts: AlertEntry[];
  /** Index into `alerts` for repeated Backspace presses (−1 = newest next). */
  alertCursor: number;
  banners: BannerEntry[];
  medals: MedalEntry[];
  killFeed: KillFeedEntry[];
  chat: ChatLine[];
  markers: MarkerEntry[];
  /** Box-select (or phone deconstruct rectangle) being dragged, world px; input writes, renderer draws. */
  dragBox: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Floating virtual joystick (touch, Settings.touchFlight 'joystick'), screen px; input writes, HUD draws. */
  joystick: { cx: number; cy: number; x: number; y: number } | null;
  /** Info card from a long-press on a unit/structure (id), a cameo (defId) or whatever has a tooltip, anchored at screen px; HUD draws. */
  infoCard: { id?: number; defId?: string; tip?: () => InfoText | null; sx: number; sy: number } | null;
  sidebar: { tab: SidebarTab; scroll: number };
  /** Commander fly input, each axis −1..1 (desktop WASD / joystick); boost = Shift while flying. */
  commanderFly: { x: number; y: number; boost: boolean };
  /** Touch follow-camera flight: the lock button parks the ship (§17.3, §17.4). */
  shipLocked: boolean;
  /** Phone long-press manual fire target (world px) or null. */
  manualFire: { x: number; y: number } | null;
  /**
   * Orbital View (§4.1): the pick just sent (the tile under the Core's centre) and whether LOCK IN was pressed, shown
   * before the server echoes them; cleared when the drop phase ends.
   */
  drop: { x: number; y: number; locked: boolean } | null;
  /** The end of the match (§3.3, game/finale.ts): the last explosion, then the results; null while it runs. */
  finale: FinaleState | null;
  /** You are out and watch somebody else (§13.10); null while you play and once the match is over. */
  spectate: SpectateState | null;
  /** Screen shake in progress (§4.4 pod impact; whole world px, render/index.ts), or null. Settings.reduceShake skips it. */
  shake: { t0: number; amp: number; ms: number } | null;
  menuOpen: boolean;
  chatOpen: { team: boolean } | null;
  /** Local skirmish clock controls (sandbox 1×/2×/4×). */
  paused: boolean;
  speed: 1 | 2 | 4;
  /** Renderer benchmark scene with N sprites (?bench=N); 0 = normal match. */
  bench: number;
  settings: Settings;
  /** Frame stats written by the match loop. */
  perf: { fps: number; frameMs: number };
}

export const KILL_FEED_MAX = 8;
export const CHAT_MAX = 50;
export const ALERTS_MAX = 16;
export const ALERT_TTL_MS = 30_000;

/** One more alert; one without a place that only repeats the last is the same line again. */
export function pushAlert(st: Pick<ClientState, 'alerts' | 'alertCursor'>, a: AlertEntry): void {
  const last = st.alerts.at(-1);
  if (last && last.kind === a.kind && !(a.x || a.y || last.x || last.y)) st.alerts.pop();
  st.alerts.push(a);
  if (st.alerts.length > ALERTS_MAX) st.alerts.shift();
  st.alertCursor = -1;
}

export const MARKER_TTL_MS = 800;
export const BANNER_MS = 3500;

export function createClientState(settings: Settings, layout: Layout, screen: Screen, hudScale: number, zoom: number): ClientState {
  return {
    camera: { x: 0, y: 0, zoom, lastZoom: zoom, follow: settings.cameraFollowDefault, tacticalPx: 0, map: null },
    screen,
    focus: null,
    layout,
    preset: settings.preset,
    hudScale,
    selection: new Set(),
    selectionVersion: 0,
    controlGroups: Array.from({ length: 10 }, () => []),
    hover: { sx: NaN, sy: NaN, wx: NaN, wy: NaN, tx: -1, ty: -1, entityId: 0, overHud: false },
    mode: 'normal',
    queueToggle: false,
    placement: null,
    aim: null,
    picker: null,
    trade: null,
    overlays: { grid: false, tactical: false, ranges: false, scoreboard: false },
    alerts: [],
    alertCursor: -1,
    banners: [],
    medals: [],
    killFeed: [],
    chat: [],
    markers: [],
    dragBox: null,
    joystick: null,
    infoCard: null,
    sidebar: { tab: 'CMD', scroll: 0 },
    commanderFly: { x: 0, y: 0, boost: false },
    shipLocked: false,
    manualFire: null,
    drop: null,
    finale: null,
    spectate: null,
    shake: null,
    menuOpen: false,
    chatOpen: null,
    paused: false,
    speed: 1,
    bench: 0,
    settings,
    perf: { fps: 0, frameMs: 0 },
  };
}

/** Replace the selection (bumps selectionVersion). */
export function setSelection(state: ClientState, ids: Iterable<number>): void {
  state.selection.clear();
  for (const id of ids) state.selection.add(id);
  state.selectionVersion++;
}

/** Nothing on the map is yours to select, order or fly: you are out and watch (§13.10), or the match is over (§3.3). */
export function lookOnly(st: Pick<ClientState, 'finale' | 'spectate'>): boolean {
  return st.finale !== null || st.spectate !== null;
}

/** Put away whatever playing left open: a building to place, a power being aimed, the selection, marks, alerts and medals. */
export function putAway(st: ClientState): void {
  st.placement = null;
  st.mode = 'normal';
  st.aim = null;
  st.picker = null;
  st.trade = null;
  st.infoCard = null;
  st.manualFire = null;
  st.queueToggle = false;
  st.overlays.grid = false;
  st.overlays.ranges = false;
  st.markers.length = 0;
  st.alerts.length = 0;
  st.medals.length = 0;
  setSelection(st, []);
}

/** The middle of the screen in whole physical px, as render/view.ts rounds it. */
export function screenCentre(s: Pick<Screen, 'w' | 'h'>): { x: number; y: number } {
  return { x: Math.floor(Math.max(1, Math.floor(s.w)) / 2), y: Math.floor(Math.max(1, Math.floor(s.h)) / 2) };
}

/** The whole map stands still on screen (the Tactical View of one that fits): the camera's point moves over it. */
export function mapStill(st: Pick<ClientState, 'camera'>): boolean {
  return st.camera.zoom === ZOOM_TACTICAL && st.camera.map !== null && st.camera.map.still;
}

/** The whole physical px the camera's point shows at. */
export function cameraAnchor(st: Pick<ClientState, 'camera' | 'focus' | 'screen'>): { x: number; y: number } {
  const { x, y, zoom, map } = st.camera;
  if (zoom !== ZOOM_TACTICAL || !map) return st.focus ?? screenCentre(st.screen);
  if (!map.still) return { x: map.x, y: map.y };
  return { x: map.x + Math.round((x * map.k) / PX_PER_TILE), y: map.y + Math.round((y * map.k) / PX_PER_TILE) };
}

/**
 * How the commander is steered: desktop keys (WASD), touch follow-camera (the ship flies toward the
 * camera centre, §17.3/§17.4) or a floating joystick. Classic preset: no piloting (§17.2), nor once you are out.
 */
export function flightMode(state: ClientState): 'keys' | 'follow_camera' | 'joystick' | 'none' {
  if (lookOnly(state)) return 'none'; // there is only the camera
  if (state.layout === 'desktop') return state.preset === 'classic' ? 'none' : 'keys';
  return state.settings.touchFlight === 'joystick' ? 'joystick' : 'follow_camera';
}
