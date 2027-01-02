// HUD layout math (pure; no Pixi, no DOM). Everything here is in HUD pixels: one HUD pixel is
// hudScale × hudScale physical pixels (§18.1), and every rect sits on whole HUD pixels, so the HUD
// stays pixel-perfect at any integer scale.
//
//  - Desktop / tablet (§18.2, §18.3): C&C sidebar 128 px wide on the right (radar, credits, materials,
//    vertical power bar, Repair/Sell/Grid, 8 tabs, 2-column 56×40 cameo grid with ▲▼), top bar and
//    feeds over the game view, selection panel + command card bottom-left (§18.7), control-group strip
//    1–9 above it, commander Q/E and relic slots beside it (§17.3). Tablet = same with bigger targets.
//  - Phone (§18.4, §17.4): top bar with MENU / clock / RELIC, minimap top-right, build panel
//    bottom-right (category column on the far right, 4×3 item grid, info row), button clusters
//    bottom-left, cash + compact power bar under them. Settings.leftHanded mirrors all of it. In the
//    Tactical View the build panel and the minimap make room for the whole map (D-CLIENT-46).

import { ZONE_NAMES } from '../game/br';
import { NO_INSETS, TABLET_MIN_SHORT, tacticalTilePx, type Insets } from '../game/layout';
import type { Layout } from '../game/settings';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

export function contains(r: Rect, x: number, y: number): boolean {
  return x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
}

/** Horizontal mirror of a rect inside a canvas of width W (left-handed phone layout, §17.4). */
export function mirrorRect(r: Rect, W: number): Rect {
  return { x: W - r.x - r.w, y: r.y, w: r.w, h: r.h };
}

/** Rects overlap (touching edges don't count). */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// ------------------------------------------------------------------------------------------ canvas
/**
 * The HUD canvas: W×H HUD px, placed at physical offset (ox, oy) and scaled by `scale`. It keeps off the strips under a
 * phone's notch, rounded corners and home indicator (`safe`, D-CLIENT-37); the world is drawn under them.
 */
export interface HudCanvas {
  W: number;
  H: number;
  /** Physical px offset of HUD pixel (0, 0). The canvas is right-aligned so the sidebar is flush with the edge. */
  ox: number;
  oy: number;
  scale: number;
  /** The whole screen in HUD px, for what covers it from edge to edge. */
  full: Rect;
}

export function hudCanvas(screenW: number, screenH: number, hudScale: number, safe: Insets = NO_INSETS): HudCanvas {
  const s = Math.max(1, Math.floor(hudScale));
  const W = Math.max(1, Math.floor((screenW - safe.l - safe.r) / s));
  const H = Math.max(1, Math.floor((screenH - safe.t - safe.b) / s));
  const ox = screenW - safe.r - W * s;
  const oy = safe.t;
  const x = 0 - Math.ceil(Math.max(0, ox) / s);
  const y = 0 - Math.ceil(oy / s);
  const full = rect(x, y, Math.ceil((screenW - ox) / s) - x, Math.ceil((screenH - oy) / s) - y);
  return { W, H, ox, oy, scale: s, full };
}

/** A panel flush with an edge of the canvas, carried on to the edge of the screen. */
export function toEdge(c: HudCanvas, r: Rect): Rect {
  const { full: f } = c;
  const x = r.x <= 0 ? f.x : r.x;
  const y = r.y <= 0 ? f.y : r.y;
  const right = r.x + r.w >= c.W ? f.x + f.w : r.x + r.w;
  const bottom = r.y + r.h >= c.H ? f.y + f.h : r.y + r.h;
  return rect(x, y, right - x, bottom - y);
}

/** Physical screen px → HUD px (fractional; floor it for pixel lookups). */
export function toHud(c: HudCanvas, sx: number, sy: number, out: { x: number; y: number } = { x: 0, y: 0 }): { x: number; y: number } {
  out.x = (sx - c.ox) / c.scale;
  out.y = (sy - c.oy) / c.scale;
  return out;
}

// ------------------------------------------------------------------------------------------ constants
export const SIDEBAR_W = 128;
/** Cameo size (§18.3, §19.2) and grid gap. */
export const CAMEO_W = 56;
export const CAMEO_H = 40;
export const CAMEO_GAP = 2;
export const SIDEBAR_COLS = 2;
/** Preferred visible cameo rows in the sidebar before the radar gets its full height. */
export const SIDEBAR_PREFERRED_ROWS = 4;
export const RADAR_MIN_H = 64;
export const RADAR_MAX_H = 124;
export const PHONE_COLS = 4;
export const PHONE_ROWS = 3;
/** Sidebar tab order (§18.3; F1–F8 on desktop, §17.1). */
export const TABS = ['CMD', 'IND', 'PWR', 'DEF', 'INF', 'VEH', 'AIR', 'SPC'] as const;
/** Tallest the desktop / tablet aim strip gets (title, two status lines, the mouse help line). */
export const AIM_MAX_H = 46;
/** Its least width: a tablet's leaves 148 px between ✗ and USE then, two lines of 24 letters. */
const AIM_MIN_W = 236;
/** Mini-icons (cameo crops) for group selections and production queues (§18.7). */
export const MINI_W = 20;
export const MINI_H = 16;

// ------------------------------------------------------------------------------------------ cameo grid
/** Total rows needed for `count` items in `cols` columns. */
export function gridRows(count: number, cols: number): number {
  return Math.ceil(Math.max(0, count) / Math.max(1, cols));
}

/** Largest scroll value (in rows) so the last row is still visible. */
export function maxScroll(count: number, cols: number, visibleRows: number): number {
  return Math.max(0, gridRows(count, cols) - Math.max(1, visibleRows));
}

export function clampScroll(scroll: number, count: number, cols: number, visibleRows: number): number {
  const s = Math.floor(scroll);
  return s < 0 ? 0 : Math.min(s, maxScroll(count, cols, visibleRows));
}

/** How many cells of size `cell` (plus `gap` between) fit in `span`. */
export function fitCells(span: number, cell: number, gap: number): number {
  return Math.max(0, Math.floor((span + gap) / (cell + gap)));
}

export interface GridSpec {
  /** Top-left of the grid area (HUD px). */
  x: number;
  y: number;
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  gap: number;
}

/** Bounding rect of a grid's visible cells. */
export function gridRect(g: GridSpec): Rect {
  return { x: g.x, y: g.y, w: Math.max(0, g.cols * (g.cellW + g.gap) - g.gap), h: Math.max(0, g.rows * (g.cellH + g.gap) - g.gap) };
}

/** Rect of item `index` with the grid scrolled by `scroll` rows, or null when it's outside the visible rows. */
export function cellRect(g: GridSpec, index: number, scroll: number, out?: Rect): Rect | null {
  const row = Math.floor(index / g.cols) - scroll;
  if (row < 0 || row >= g.rows || index < 0) return null;
  const col = index % g.cols;
  const r = out ?? { x: 0, y: 0, w: 0, h: 0 };
  r.x = g.x + col * (g.cellW + g.gap);
  r.y = g.y + row * (g.cellH + g.gap);
  r.w = g.cellW;
  r.h = g.cellH;
  return r;
}

/** Item index under a HUD point (−1 = gap / outside / past the end). */
export function cellAt(g: GridSpec, hx: number, hy: number, scroll: number, count: number): number {
  const lx = Math.floor(hx) - g.x;
  const ly = Math.floor(hy) - g.y;
  if (lx < 0 || ly < 0) return -1;
  const col = Math.floor(lx / (g.cellW + g.gap));
  const row = Math.floor(ly / (g.cellH + g.gap));
  if (col >= g.cols || row >= g.rows) return -1;
  if (lx - col * (g.cellW + g.gap) >= g.cellW || ly - row * (g.cellH + g.gap) >= g.cellH) return -1;
  const i = (row + scroll) * g.cols + col;
  return i < count ? i : -1;
}

/** Split `w` px into `n` integer widths separated by `gap` (earlier cells get the spare pixels). */
export function splitSpan(w: number, n: number, gap: number): number[] {
  const free = w - gap * (n - 1);
  const base = Math.floor(free / n);
  const extra = free - base * n;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(base + (i < extra ? 1 : 0));
  return out;
}

/** A row of `n` rects filling (x, y, w, h) with `gap` px between them. */
export function rowRects(x: number, y: number, w: number, h: number, n: number, gap: number): Rect[] {
  const out: Rect[] = [];
  let cx = x;
  for (const cw of splitSpan(w, n, gap)) {
    out.push(rect(cx, y, cw, h));
    cx += cw + gap;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ selection panel
/** Inner layout of the selection panel & command card (§18.7), relative to the panel's top-left. */
export interface SelectionLayout {
  /** Portrait cameo (56×40) and the HP bar under it. */
  portrait: Rect;
  hpBar: Rect;
  /** Name line, info line (HP / state; a unit's goes below its stance buttons) and a unit's status icons, as text origins. */
  name: { x: number; y: number; w: number };
  info: { x: number; y: number };
  unitInfo: { x: number; y: number };
  status: { x: number; y: number };
  /** Stance buttons (aggressive, guard, hold, hold fire), top-right. */
  stances: Rect[];
  /** Group selection: grid of mini-icons (replaces portrait + details), and the count line under it. */
  group: GridSpec;
  groupCount: { x: number; y: number };
  /** Producer structure: its category queue as mini-icons. */
  queue: GridSpec;
  /** Command row: the abilities (Z, X, C) share a place, then [V][H][G][P] (stop, hold, guard, patrol), then UNLOAD (U) for loaded transports. */
  abilities: Rect;
  orders: Rect[];
  unload: Rect;
  /** Structure buttons in the same row (Repair, Sell, Primary, Pause, then its actions: D-CLIENT-30), laid out per structure. */
  toggleRow: Rect;
  /** Structure detail line (Core upgrade cost / progress, research, Coolant / Water Boost state), as a text origin. */
  detail: { x: number; y: number };
  /** Tablet only (§17.3): A-Move, Force Fire, Queue toggle. Empty on desktop. */
  touchRow: Rect[];
}

export function selectionPanelSize(touch: boolean): { w: number; h: number } {
  return { w: 236, h: touch ? 84 : 64 };
}

export function selectionLayout(touch: boolean): SelectionLayout {
  const { w } = selectionPanelSize(touch);
  const rowH = touch ? 15 : 13;
  const rowY = 48;
  const bw = touch ? 20 : 18;
  // A letter, a name such as HARPOON and a number.
  const abilities = rect(3, rowY, touch ? 80 : 76, rowH);
  const ox = abilities.x + abilities.w + 2;
  const orders = [0, 1, 2, 3].map((i) => rect(ox + i * (bw + 1), rowY, bw, rowH));
  const stances = [0, 1, 2, 3].map((i) => rect(w - 3 - (4 - i) * 15 + 1, 3, 14, 14));
  const ux = ox + 4 * (bw + 1) + 3;
  const unload = rect(ux, rowY, Math.min(60, w - 3 - ux), rowH);
  const touchRow = touch ? rowRects(3, rowY + rowH + 2, w - 6, rowH, 3, 2) : [];
  const groupCols = fitCells(w - 6, MINI_W, 1);
  return {
    portrait: rect(3, 3, CAMEO_W, CAMEO_H),
    hpBar: rect(3, 44, CAMEO_W, 3),
    name: { x: 62, y: 4, w: stances[0].x - 2 - 62 },
    info: { x: 62, y: 14 },
    unitInfo: { x: 62, y: 20 },
    status: { x: 62, y: 32 },
    stances,
    group: { x: 3, y: 3, cols: groupCols, rows: 2, cellW: MINI_W, cellH: MINI_H, gap: 1 },
    groupCount: { x: 3, y: 38 },
    queue: { x: 62, y: 31, cols: fitCells(w - 3 - 62, MINI_W, 1), rows: 1, cellW: MINI_W, cellH: MINI_H, gap: 1 },
    abilities,
    orders,
    unload,
    toggleRow: rect(3, rowY, w - 6, rowH),
    detail: { x: 62, y: 24 },
    touchRow,
  };
}

// ------------------------------------------------------------------------------------------ desktop / tablet
export interface SidebarLayout {
  rect: Rect;
  /** The panel behind it all: `rect`, on to the edges of the screen. */
  back: Rect;
  /** Radar box (the map image is centred inside at an integer scale). */
  radar: Rect;
  credits: Rect;
  /** Materials strip (4 most-used) and the ▸more toggle at its right end. */
  materials: Rect;
  more: Rect;
  /** Vertical segmented power bar along the left edge (§18.3). */
  power: Rect;
  /** Repair · Sell · Grid. */
  buttons: Rect[];
  /** 8 tabs in TABS order (2 rows of 4). */
  tabs: Rect[];
  grid: GridSpec;
  scrollUp: Rect;
  scrollDown: Rect;
}

/** Fixed sidebar rows besides the radar and the cameo grid: pads, credits 11, materials 10, buttons 13, tabs 23, scroll 10. */
const SIDEBAR_FIXED_H = 2 + 2 + 11 + 10 + 2 + 13 + 2 + 23 + 2 + 2 + 10 + 2;

/**
 * Sidebar (§18.3): radar on top, credits, materials, then the power bar on the left edge beside
 * buttons / tabs / cameos. The cameo grid gets SIDEBAR_PREFERRED_ROWS rows first (shrinking the radar
 * down to RADAR_MIN_H); extra height grows the radar to RADAR_MAX_H, then adds more rows.
 */
export function sidebarLayout(canvas: HudCanvas): SidebarLayout {
  const { W, H } = canvas;
  const x0 = W - SIDEBAR_W;
  const column = rect(x0, 0, SIDEBAR_W, H);
  const ix = x0 + 11; // right of the power bar
  const iw = SIDEBAR_COLS * CAMEO_W + (SIDEBAR_COLS - 1) * CAMEO_GAP; // 114
  const pitch = CAMEO_H + CAMEO_GAP;
  const avail = H - SIDEBAR_FIXED_H;
  const rowsFull = Math.floor((avail - RADAR_MAX_H + CAMEO_GAP) / pitch);
  const rowsMin = Math.floor((avail - RADAR_MIN_H + CAMEO_GAP) / pitch);
  const rows = Math.max(1, rowsFull >= SIDEBAR_PREFERRED_ROWS ? rowsFull : Math.min(SIDEBAR_PREFERRED_ROWS, rowsMin));
  const gridH = rows * pitch - CAMEO_GAP;
  const radarH = Math.max(32, Math.min(RADAR_MAX_H, avail - gridH));
  const radar = rect(x0 + 4, 2, 120, radarH);
  let y = radar.y + radar.h + 2;
  const credits = rect(x0 + 4, y, 120, 11);
  y += 11;
  const materials = rect(x0 + 4, y, 108, 10);
  const more = rect(x0 + 4 + 110, y, 10, 10);
  y += 10 + 2;
  const buttons = rowRects(ix, y, iw, 13, 3, 1);
  const powerTop = y;
  y += 13 + 2;
  const tabs = [...rowRects(ix, y, iw, 11, 4, 1), ...rowRects(ix, y + 12, iw, 11, 4, 1)];
  y += 23 + 2;
  const grid: GridSpec = { x: ix, y, cols: SIDEBAR_COLS, rows, cellW: CAMEO_W, cellH: CAMEO_H, gap: CAMEO_GAP };
  y += gridH + 2;
  const [scrollUp, scrollDown] = rowRects(ix, y, iw, 10, 2, 2);
  return {
    rect: column,
    back: toEdge(canvas, column),
    radar,
    credits,
    materials,
    more,
    power: rect(x0 + 3, powerTop, 6, y + 10 - powerTop),
    buttons,
    tabs,
    grid,
    scrollUp,
    scrollDown,
  };
}

/** Local skirmish clock controls + MENU (§18.5 additions for offline matches). */
export interface ControlRects {
  pause: Rect;
  speeds: Rect[];
  menu: Rect;
}

/** Kill feed and chat lines are this far apart (HUD px). */
export const FEED_LINE_H = 9;
/** Room a kill feed line needs with both names at their shortest: "ABCD. ELIMINATED #5 BY ABCD." (HUD px). */
export const FEED_MIN_W = 28 * 6 - 1;

export interface FeedAnchor {
  x: number;
  y: number;
  align: 'left' | 'right';
  maxLines: number;
  /** Widest line (HUD px): longer chat lines are cut, a longer feed line gets shorter names. */
  w?: number;
}

export interface AlertAnchor {
  x: number;
  y: number;
  w: number;
  itemH: number;
  maxItems: number;
  align: 'left' | 'right';
}

/**
 * Status strip (D-CLIENT-33): your Exile, Core Relaunch and salvage rows, `w` wide, stacked down from (x, y) under the
 * top bar, in the row §18.2 gives timers. While it shows, the alerts move under it (feedAnchors).
 */
export interface StatusAnchor {
  x: number;
  y: number;
  w: number;
}

export interface DesktopLayout {
  kind: 'desktop' | 'tablet';
  canvas: HudCanvas;
  /** Game view area (left of the sidebar). */
  view: Rect;
  sidebar: SidebarLayout;
  /** Top bar origin (its width follows its text). */
  topBar: { x: number; y: number; h: number };
  controls: ControlRects;
  /** Kill feed: anchored at its right edge (§13.10: top-right of the game view). */
  feed: FeedAnchor;
  /** Chat lines: `y` is the newest (bottom) line, older lines stack above it. */
  chat: FeedAnchor;
  alerts: AlertAnchor;
  banner: { cx: number; y: number };
  status: StatusAnchor;
  /** The game view clear of the HUD: the Exile arrow stays in it and hides once its Derelict Core reaches into it (D-CLIENT-33). */
  clearArea: Rect;
  /** Where the camera's point shows: the middle of the map you can see (D-CLIENT-34). */
  focus: { x: number; y: number };
  selection: Rect;
  sel: SelectionLayout;
  /** Control-group strip 1–9 (§17.3). */
  groups: Rect[];
  /** Commander Q / E (§17.3, §18.2). */
  cmdr: Rect[];
  relics: Rect[];
  /** Ship lock for follow-camera flight (§17.3), tablets only. */
  lock: Rect | null;
  /** What the ship carries (contraband, §15.1), up to three kinds: beside those buttons, or on top of them all. */
  hold: Rect[];
  /**
   * Aim strip (D-CLIENT-29): the most room it may take, above the commander / relic buttons (a narrow view: above the
   * control groups, where the chat makes way); it grows up from the bottom.
   */
  aim: Rect;
  /** Expanded materials list (floats left of the sidebar). */
  materialsList: Rect;
  /** Area popups (scoreboard) centre in. */
  popupArea: Rect;
}

export interface PhoneLayout {
  kind: 'phone';
  canvas: HudCanvas;
  mirrored: boolean;
  /** Over the whole map (the Tactical View, D-CLIENT-46): no build panel, no minimap. Their rects stay the match's. */
  map: boolean;
  /** From there back to the match. */
  close: Rect | null;
  view: Rect;
  menu: Rect;
  /** Clock / alive / phase text origin. */
  topText: { x: number; y: number; align: 'left' | 'right' };
  /** Widest the clock text may get (HUD px) before its least important timers are left out. */
  topW: number;
  /** Lines of top text: 2 (timers on the second line) or 3 on a narrow portrait canvas (players alive on the second). */
  topLines: 2 | 3;
  relic: Rect;
  /** Relic picker popup under the RELIC button (two rows). */
  relicMenu: Rect;
  controls: ControlRects;
  minimap: Rect;
  /** Full-map overlay (tap the minimap, §17.4): the short side of the canvas. */
  fullMap: Rect;
  /** Its close button, beside it (lying down) or on top of it. */
  fullClose: Rect;
  /** Next to that: from there to the Tactical View, the map you can command on (D-CLIENT-46). */
  fullOpen: Rect;
  buildPanel: Rect;
  /** Upright with one column of category tabs, that column goes on above the panel: this part of it (else null). */
  tabsTop: Rect | null;
  cats: Rect[];
  grid: GridSpec;
  info: Rect;
  scrollUp: Rect;
  scrollDown: Rect;
  clusters: PhoneClusters;
  cash: Rect;
  /** Compact power bar beside the cash line. */
  power: Rect;
  /** Compact command card (§17.4: appears when units are selected / in command mode). */
  command: Rect;
  /**
   * Where the structure card (D-CLIENT-30) may grow: up from the command card's bottom edge, starting at its left edge
   * (right edge mirrored), never over the MENU / clock / controls, the minimap or the build panel.
   */
  cardArea: Rect;
  /** Its bottom edge, its side and its least width: the command card's, or over a corner of the whole map. */
  cardAnchor: Rect;
  /** Aim card (D-CLIENT-29): covers the build panel (over the whole map: the clusters) while a power is being aimed. */
  aim: Rect;
  feed: FeedAnchor;
  chat: FeedAnchor;
  alerts: AlertAnchor;
  banner: { cx: number; y: number };
  status: StatusAnchor;
  /** The game view clear of the HUD: the Exile arrow stays in it and hides once its Derelict Core reaches into it (D-CLIENT-33). */
  clearArea: Rect;
  /** Where the camera's point shows: the middle of the map you can see (D-CLIENT-34). */
  focus: { x: number; y: number };
  popupArea: Rect;
}

/**
 * Where a finger opens the trade window from the money (D-CLIENT-48): the line itself is thin, so the gaps around it
 * count too, or the power where that sits on top of it.
 */
export function phoneCashTap(l: Pick<PhoneLayout, 'cash' | 'power' | 'canvas'>): Rect {
  const { cash, power, canvas } = l;
  const top = power.y < cash.y ? power.y : cash.y - 3;
  const bottom = Math.min(cash.y + cash.h + 3, canvas.full.y + canvas.full.h);
  return rect(cash.x, top, cash.w, bottom - top);
}

export interface PhoneClusters {
  q: Rect;
  e: Rect;
  /** Ship lock for follow-camera flight (§17.3), right of E. */
  lock: Rect;
  brk: Rect;
  rot: Rect;
  diag: Rect;
  x: Rect;
  pause: Rect;
  units: Rect;
  ok: Rect;
}

export type HudLayout = DesktopLayout | PhoneLayout;

export interface LayoutOptions {
  screenW: number;
  screenH: number;
  hudScale: number;
  layout: Layout;
  leftHanded: boolean;
  /** Screen.safe. */
  safe?: Insets;
  /** The Tactical View is open: a phone makes room for it. */
  map?: boolean;
  /** You are out and watch the match (viewFocus, mapView: the spectator's HUD). */
  spectate?: boolean;
  /** An Afterlife Vote is on (mapView: its row takes some of the spectator's room). */
  vote?: boolean;
  /** The match is over (mapView: nothing but the letterbox bars). */
  finale?: boolean;
}

export function computeLayout(o: LayoutOptions): HudLayout {
  const canvas = hudCanvas(o.screenW, o.screenH, o.hudScale, o.safe);
  return o.layout === 'phone' ? phoneLayout(canvas, o.leftHanded, o.map) : desktopLayout(canvas, o.layout === 'tablet' ? 'tablet' : 'desktop');
}

/** Right-aligned control strip ending at x = right: [pause][1×][2×][4×]  [MENU]. */
function controlStrip(right: number, y: number, h: number, pw: number, sw: number, mw: number): ControlRects {
  const menu = rect(right - mw, y, mw, h);
  const speeds: Rect[] = [];
  let x = menu.x - 4;
  for (let i = 2; i >= 0; i--) {
    x -= sw;
    speeds[i] = rect(x, y, sw, h);
    x -= 1;
  }
  const pause = rect(x - pw, y, pw, h);
  return { pause, speeds, menu };
}

export function desktopLayout(canvas: HudCanvas, kind: 'desktop' | 'tablet'): DesktopLayout {
  const { W, H } = canvas;
  const sidebar = sidebarLayout(canvas);
  const viewW = W - SIDEBAR_W;
  const touch = kind === 'tablet';
  const size = selectionPanelSize(touch);
  const selection = rect(2, H - 2 - size.h, size.w, size.h);
  // Control-group strip 1–9 above the selection panel (§17.3); bigger on tablets.
  const gw = touch ? 20 : 14;
  const gh = touch ? 16 : 11;
  const groups: Rect[] = [];
  for (let i = 0; i < 9; i++) groups.push(rect(2 + i * (gw + 1), selection.y - 2 - gh, gw, gh));
  // Commander Q/E and relic slots right of the panel (§18.2).
  const bs = touch ? 28 : 22;
  const cx = selection.x + selection.w + 4;
  const cy = H - 2 - bs;
  const row = (n: number, x: number, y: number) => Array.from({ length: n }, (_, i) => rect(x + i * (bs + 2), y, bs, bs));
  const pair = (x: number, y: number) => row(2, x, y);
  const pairW = 2 * (bs + 2) + 4;
  const cmdr = pair(cx, cy);
  // The relics beside them, then a tablet's ship lock. A small one upright has no room for all five: the relics go on top.
  const stacked = touch && cx + 2 * pairW + bs > viewW - 2;
  const relics = stacked ? pair(cx, cy - bs - 2) : pair(cx + pairW, cy);
  const lock = touch ? rect(cx + (stacked ? 1 : 2) * pairW, cy, bs, bs) : null;
  const holdX = cx + 2 * pairW + (touch ? bs + 4 : 0);
  const holdBeside = holdX + 3 * (bs + 2) - 2 <= viewW - 2;
  const hold = holdBeside ? row(3, holdX, cy) : row(3, cx, cy - (stacked ? 2 : 1) * (bs + 2));
  const ch = touch ? 16 : 13;
  const controls = controlStrip(viewW - 2, 2, ch, touch ? 18 : 14, touch ? 20 : 16, touch ? 38 : 32);
  const listH = 4 + 13 * 9 + 2;
  const aimRoom = viewW - 4 - cx;
  const aim = holdBeside && aimRoom >= AIM_MIN_W ? rect(cx, cy - 3 - AIM_MAX_H, Math.min(touch ? 260 : 240, aimRoom), AIM_MAX_H) : rect(2, groups[0].y - 3 - AIM_MAX_H, Math.min(260, viewW - 4), AIM_MAX_H);
  return {
    kind,
    canvas,
    view: rect(0, 0, viewW, H),
    sidebar,
    topBar: { x: 2, y: 2, h: 13 },
    controls,
    feed: { x: viewW - 3, y: controls.menu.y + controls.menu.h + 4, align: 'right', maxLines: 6 },
    chat: { x: 3, y: groups[0].y - 4 - 7, align: 'left', maxLines: 6, w: Math.min(300, viewW - 8) },
    alerts: { x: 2, y: 19, w: 132, itemH: touch ? 16 : 12, maxItems: 4, align: 'left' },
    banner: { cx: Math.floor(viewW / 2), y: Math.floor(H * 0.24) },
    status: { x: 2, y: 19, w: Math.min(STATUS_W, viewW - 4) },
    clearArea: rect(8, 19, viewW - 16, groups[0].y - 6 - 19),
    focus: { x: Math.floor(viewW / 2), y: Math.floor(H / 2) },
    selection,
    sel: selectionLayout(touch),
    groups,
    cmdr,
    relics,
    lock,
    hold,
    aim,
    materialsList: rect(sidebar.rect.x - 2 - 112, Math.min(sidebar.materials.y - 2, H - 2 - listH), 112, listH),
    popupArea: rect(8, 20, viewW - 16, H - 40),
  };
}

/** Status strip width (D-CLIENT-33): its longest line, "REACH A DERELICT CORE: 142 TILES", with the panel's padding. */
export const STATUS_W = 200;

/**
 * What is on screen where the alerts, chat and kill feed go: the status strip's height (HUD px), alerts, feed lines, how
 * far down a structure's card at the top of the whole map reaches (0: none there; StructCard), and the aim strip's height.
 */
export interface FeedLoad {
  strip: number;
  alerts: number;
  feed: number;
  card: number;
  aim: number;
}

/**
 * Where the status strip, the alerts, chat and kill feed go right now (D-CLIENT-33, D-CLIENT-34), all of them under a
 * structure's card at the top (D-CLIENT-46). The alerts start under the strip.
 * Phones keep their column's bottom: the alerts give up slots (landscape keeps one, portrait two), then the chat under
 * them gives up its oldest lines, then it moves down. The kill feed is beside the strip and the alerts, as wide as they
 * leave it; in portrait (and over the whole map) it needs all the width, so it goes under those on screen. A spectator's
 * chat stays over the bar at the bottom: it only gives up its oldest lines, where all of that comes down to it. On an
 * upright tablet the chat stands on the aim strip while that is over the control groups (D-CLIENT-50).
 */
export function feedAnchors(l: DesktopLayout | PhoneLayout | SpectateLayout, load: FeedLoad): { status: StatusAnchor; alerts: AlertAnchor; chat: FeedAnchor; feed: FeedAnchor } {
  const { alerts: a, canvas } = l;
  const phone = l.kind === 'phone' || (l.kind === 'spectate' && l.phone);
  const mirrored = (l.kind === 'phone' || l.kind === 'spectate') && l.mirrored;
  const portrait = phone && canvas.H > canvas.W;
  const onAim = (l.kind === 'desktop' || l.kind === 'tablet') && load.aim > 0 && l.aim.y < l.groups[0].y ? load.aim + 3 : 0;
  const under = (over: number) => (l.kind === 'phone' ? chatUnder(l.chat, over) : onAim ? { ...l.chat, y: l.chat.y - onAim } : l.chat);
  const pitch = a.itemH + 1;
  const end = a.y + a.maxItems * pitch;
  const from = load.card > 0 ? load.card + 3 : 0;
  const s = { ...l.status, y: Math.max(l.status.y, from) };
  const top = Math.max(a.y, from, load.strip > 0 ? s.y + load.strip + 3 : 0);
  const n = phone ? Math.max(portrait ? 2 : 1, Math.min(a.maxItems, Math.floor((end - top) / pitch))) : a.maxItems;
  const alerts = { ...a, y: top, maxItems: n };
  const shown = Math.min(load.alerts, n);
  // The strip and the alerts share their left (or mirrored: right) edge; the feed's lines come from the other side.
  const room = mirrored ? a.x + a.w + 2 - l.feed.x : l.feed.x - (a.x - 2);
  if (portrait || (l.kind === 'phone' && l.map)) {
    const y = Math.max(l.feed.y, load.strip > 0 || shown > 0 || from > 0 ? top + shown * pitch : 0);
    // With all of that above it the feed is short, for a line of chat under it.
    const lines = Math.max(1, Math.min(l.feed.maxLines, Math.floor((canvas.H - y - 2) / FEED_LINE_H) - 1));
    const feed = { ...l.feed, y, w: room - 3, maxLines: lines };
    const bottom = Math.max(top + n * pitch, load.feed > 0 ? y + Math.min(load.feed, lines) * FEED_LINE_H + 2 : 0);
    if (l.kind === 'spectate') {
      const over = bottom - (l.chat.y - (l.chat.maxLines - 1) * FEED_LINE_H);
      return { status: s, alerts, chat: { ...l.chat, maxLines: Math.max(1, l.chat.maxLines - Math.max(0, Math.ceil(over / FEED_LINE_H))) }, feed };
    }
    return { status: s, alerts, chat: under(bottom - end), feed };
  }
  // Keep 4 px off whichever shows. A small phone has no room for a line beside the strip: the feed goes under it.
  const strip = load.strip > 0 ? s.w : 0;
  const beside = room - strip - 6 >= FEED_MIN_W;
  const taken = Math.max(beside ? strip : 0, shown > 0 ? a.w : 0) + 6;
  const feed = { ...l.feed, y: beside ? l.feed.y : Math.max(l.feed.y, top), w: room - taken };
  return { status: s, alerts, chat: under(top + n * pitch - end), feed };
}

/** The chat once what is above it runs `over` px past its usual end: fewer lines first, then lower. */
function chatUnder(c: FeedAnchor, over: number): FeedAnchor {
  if (over <= 0) return c;
  const cut = Math.min(c.maxLines - 1, Math.ceil(over / FEED_LINE_H));
  return { ...c, maxLines: c.maxLines - cut, y: c.y + Math.max(0, over - cut * FEED_LINE_H) };
}

/** Phone button size (§18.4 clusters): 28 HUD px ≈ 48 CSS px at the phone scale (game/layout.ts phoneHudScale). */
export const PHONE_BTN = 28;
const PHONE_PITCH = PHONE_BTN + 3;
/** Category tabs: one column, or two (units in the second: INF VEH AIR SPC), narrower where the screen is. */
interface PhoneTabs {
  cols: 1 | 2;
  w: number;
}
const TABS_ONE: PhoneTabs = { cols: 1, w: 30 };
const TABS_TWO: PhoneTabs = { cols: 2, w: 30 };
const TABS_NARROW: PhoneTabs = { cols: 2, w: 24 };
const PHONE_INFO_H = 14;
const PHONE_CARD_H = 30;
/** The top row: MENU, the clock's panel (two lines of text), RELIC and the clock controls. */
const PHONE_TOP_H = 22;
/** The RELIC menu: wide enough for "EMERGENCY THRUSTERS", its rows as high as a finger needs them. */
const RELIC_MENU_W = 132;
const RELIC_ROW_H = 20;
const relicMenuH = (rows: number) => rows * (RELIC_ROW_H + 2) + 4;
/** The full map's button to the Tactical View: the width of its label. */
const FULL_OPEN_W = 60;
/** The command card's width with six full-size buttons, a transport's (see phoneCommandRect). */
const PHONE_CARD_FULL_W = 6 * (PHONE_BTN - 4) + 5 * 2 + 6;
/** Widest the phone structure card may get (HUD px): about 48 characters beside its buttons, or two columns. */
const PHONE_STRUCT_CARD_MAX_W = 360;

/**
 * Build panel geometry: `cols`×`rows` cameos + info row, the category tabs on the far right, anchored bottom-right. The
 * tabs' column starts `up` px above the panel.
 */
function phoneBuildPanel(W: number, H: number, cols: number, rows: number, tabs: PhoneTabs, up: number) {
  const gridW = cols * CAMEO_W + (cols - 1) * CAMEO_GAP;
  const gridH = rows * CAMEO_H + (rows - 1) * CAMEO_GAP;
  const infoH = PHONE_INFO_H;
  const panelW = 3 + gridW + 3 + phoneTabsW(tabs) + 3;
  const panelH = 3 + gridH + 2 + infoH + 3;
  const panel = rect(W - 2 - panelW, H - 2 - panelH, panelW, panelH);
  const gx = panel.x + 3;
  const gy = panel.y + 3;
  const catX = gx + gridW + 3;
  const perCol = 8 / tabs.cols;
  const catH = Math.floor((panelH + up - 6 - (perCol - 1)) / perCol);
  const cats: Rect[] = [];
  for (let i = 0; i < 8; i++) cats.push(rect(catX + Math.floor(i / perCol) * (tabs.w + 1), panel.y - up + 3 + (i % perCol) * (catH + 1), tabs.w, catH));
  const tabsTop = up > 0 ? rect(catX - 3, panel.y - up, phoneTabsW(tabs) + 6, up) : null;
  const info = rect(gx, gy + gridH + 2, gridW - 2 * infoH - 3, infoH);
  const scrollUp = rect(gx + gridW - 2 * infoH - 1, info.y, infoH, infoH);
  const scrollDown = rect(gx + gridW - infoH, info.y, infoH, infoH);
  return { panel, tabsTop, cats, info, scrollUp, scrollDown, gx, gy, gridW, cols, rows };
}

const phoneTabsW = (t: PhoneTabs) => t.cols * t.w + (t.cols - 1);

/** Cameo columns (2..4) that fit a build panel at most `w` HUD px wide. */
function phonePanelCols(w: number, tabs: PhoneTabs): number {
  return Math.max(2, Math.min(PHONE_COLS, Math.floor((w - 9 - phoneTabsW(tabs) + CAMEO_GAP) / (CAMEO_W + CAMEO_GAP))));
}

/** From the build panel up to the top of the lower cluster row in portrait, past the cash line. */
const PHONE_TABS_UP = 3 + 11 + 3 + PHONE_BTN;

/**
 * A build panel at most `w` HUD px wide with `rows` cameo rows (D-CLIENT-25). Eight category tabs in one column are low
 * for a thumb: 11 HUD px beside two rows, 16 beside three. So they go in two columns of four (23 and 34 px), narrower
 * ones if need be, as long as three cameo columns stay; not beside three rows lying down, where a wider panel would hide
 * more of the map. Upright on a narrow phone it stays one column, which goes on up beside the cash and the lower buttons
 * (17 and 22 px).
 */
function phonePanel(W: number, H: number, w: number, rows: number, upright: boolean) {
  let tabs = TABS_ONE;
  let cols = phonePanelCols(w, tabs);
  const least = Math.min(cols, 3);
  if (rows < PHONE_ROWS || upright)
    for (const t of [TABS_TWO, TABS_NARROW]) {
      const n = phonePanelCols(w, t);
      if (n >= least && (tabs === TABS_ONE || n > cols)) {
        tabs = t;
        cols = n;
      }
    }
  return phoneBuildPanel(W, H, cols, rows, tabs, upright && tabs === TABS_ONE ? PHONE_TABS_UP : 0);
}

/**
 * Q/E/lock · BREAK/ROTATE/DIAG · X/PAUSE/UNITS/OK ending just above `bottom`, left-aligned at x = 2: three rows (closer
 * together, a phone lying down is low), or two (Q E lock BREAK ROTATE DIAG over X PAUSE UNITS OK) in portrait.
 */
function phoneClusters(bottom: number, twoRows = false): PhoneClusters {
  const b = PHONE_BTN;
  const p = PHONE_PITCH;
  if (twoRows) {
    const r2 = bottom - b;
    const r1 = r2 - p;
    return {
      q: rect(2, r1, b, b),
      e: rect(2 + p, r1, b, b),
      lock: rect(2 + 2 * p, r1, b, b),
      brk: rect(2 + 3 * p, r1, b, b),
      rot: rect(2 + 4 * p, r1, b, b),
      diag: rect(2 + 5 * p, r1, b, b),
      x: rect(2, r2, b, b),
      pause: rect(2 + p, r2, b, b),
      units: rect(2 + 2 * p, r2, b, b),
      ok: rect(2 + 3 * p, r2, b, b),
    };
  }
  const r3 = bottom - b;
  const r2 = r3 - b - 2;
  const r1 = r2 - b - 2;
  return {
    q: rect(2, r1, b, b),
    e: rect(2 + p, r1, b, b),
    lock: rect(2 + 2 * p, r1, b, b),
    brk: rect(2, r2, b, b),
    rot: rect(2 + p, r2, b, b),
    diag: rect(2 + 2 * p, r2, b, b),
    x: rect(2, r3, b, b),
    pause: rect(2 + p, r3, b, b),
    units: rect(2 + 2 * p, r3, b, b),
    ok: rect(2 + 3 * p, r3, b, b),
  };
}

/**
 * Phone layout (§18.4). Landscape follows the plan's sketch: top row (MENU, clock text, RELIC, local clock controls,
 * minimap), button clusters bottom-left with cash + power under them, the 4×3 build panel bottom-right. Portrait
 * (D-CLIENT-25) stacks the same pieces for a narrow canvas: MENU + RELIC, the clock text on three lines and the minimap
 * at the top; the build panel spans the bottom (3 columns), with the cash line and the clusters above it, and the
 * command card above the clusters. `map`: the Tactical View is open.
 */
export function phoneLayout(canvas: HudCanvas, mirrored: boolean, map = false): PhoneLayout {
  const l = canvas.H > canvas.W ? phonePortrait(canvas, mirrored) : phoneLandscape(canvas, mirrored);
  return map ? phoneMap(l) : l;
}

/** Beside the whole map lying down: a column that holds the clusters, or better the cash and the power side by side. */
const MAP_COL_MIN = 2 + 4 * PHONE_PITCH;
const MAP_COL_MAX = 162;

/**
 * The phone's HUD over the whole map (the Tactical View, D-CLIENT-46): the build panel and the minimap go, and a button in
 * the corner leads back. Upright the clock controls move up into the top row, the clock under it gets the whole width, and
 * the map has the room from there down to the buttons. Lying down the buttons stand in a column on the left, the clock
 * controls under the way back, and the map has the whole height between them.
 */
function phoneMap(l: PhoneLayout): PhoneLayout {
  const { canvas, mirrored } = l;
  const { W, H } = canvas;
  const m = (r: Rect) => (mirrored ? mirrorRect(r, W) : r);
  const upright = H > W;
  const b = PHONE_TOP_H;
  const menu = rect(2, 2, 34, b);
  const relic = rect(menu.x + menu.w + 3, 2, 44, b);
  const close = rect(W - 2 - b, 2, b, b);
  const textY = 2 + b + 2 + 3;
  // The width of the part on the left: a square map comes first, then the numbers side by side.
  const colW = upright ? W - 2 : Math.max(MAP_COL_MIN, Math.min(MAP_COL_MAX, close.x - 2 - H - 8));
  const cash = rect(2, H - 2 - 11, 96, 11);
  const beside = Math.min(62, colW - (cash.x + cash.w + 2));
  const stacked = beside < 48;
  const power = stacked ? rect(cash.x, cash.y - 10, cash.w, 11) : rect(cash.x + cash.w + 2, cash.y, beside, 11);
  const clustersEnd = power.y - (stacked ? 1 : 3);
  const c = phoneClusters(clustersEnd, upright);
  const command = upright
    ? rect(2, c.q.y - 3 - PHONE_CARD_H, Math.min(W - 4, 160), PHONE_CARD_H)
    : rect(2, c.q.y - 2 - PHONE_CARD_H, Math.max(4 * PHONE_PITCH - 3, colW - 4), PHONE_CARD_H);
  // The clock's panel: 3 px round its lines (phoneClockRect).
  const clockEnd = (lines: number) => textY + (lines - 1) * 9 + 7 + 3;
  const topLines = upright || clockEnd(3) + 2 > command.y ? 2 : 3;
  const stack = (i: number) => rect(close.x, close.y + b + 5 + i * (b + 1), b, b);
  const controls = upright ? controlStrip(close.x, 2, b, 18, 20, 0) : { pause: stack(0), speeds: [stack(1), stack(2), stack(3)], menu };
  const top = clockEnd(topLines) + 2;
  const area = upright ? rect(0, top, W, command.y - 1 - top) : rect(colW + 2, 0, close.x - 2 - colW - 2, H);
  // A structure's card: up from the command card, or lying down over the map's lower corner.
  const cardAnchor = upright ? command : rect(area.x + 2, H - 2 - PHONE_CARD_H, 4 * PHONE_PITCH - 3, PHONE_CARD_H);
  const cardTop = area.y + (upright ? 0 : 2);
  const cardArea = rect(cardAnchor.x, cardTop, Math.min(PHONE_STRUCT_CARD_MAX_W, area.w - 4), cardAnchor.y + cardAnchor.h - cardTop);
  // What comes and goes lies over the map: the strip and the alerts from its left, the kill feed from its right.
  const x0 = area.x + 2;
  const listY = area.y + 2;
  const alertsW = Math.min(132, area.w - 8);
  const statusW = Math.min(upright ? W : STATUS_W, area.w - 4);
  const side = (x: number, align: 'left' | 'right') => (mirrored ? { x: W - x, align: align === 'left' ? ('right' as const) : ('left' as const) } : { x, align });
  const focus = { x: area.x + Math.floor(area.w / 2), y: area.y + Math.floor(area.h / 2) };
  if (mirrored) focus.x = W - focus.x;
  const clusters = {} as PhoneClusters;
  for (const k of Object.keys(c) as (keyof PhoneClusters)[]) clusters[k] = m(c[k]);
  return {
    ...l,
    map: true,
    close: m(close),
    menu: m(menu),
    topText: { ...side(5, 'left'), y: textY },
    topW: colW - 8,
    topLines,
    relic: m(relic),
    relicMenu: m(rect(2, relic.y + relic.h + 2, RELIC_MENU_W, relicMenuH(2))),
    controls: { pause: m(controls.pause), speeds: controls.speeds.map(m), menu: m(menu) },
    clusters,
    cash: m(cash),
    power: m(power),
    command: m(command),
    cardArea: m(cardArea),
    cardAnchor: m(cardAnchor),
    aim: m(rect(2, command.y, upright ? W - 4 : command.w, clustersEnd - command.y)),
    feed: { ...side(area.x + area.w - 3, 'right'), y: listY, maxLines: l.feed.maxLines },
    chat: { ...side(x0 + 1, 'left'), y: listY + 3 * 16 + 4 + 3 * 9, maxLines: 4, w: Math.min(220, Math.max(120, Math.floor(area.w / 2))) },
    alerts: { x: mirrored ? W - x0 - alertsW : x0, y: listY, w: alertsW, itemH: 16, maxItems: 3, align: mirrored ? 'right' : 'left' },
    banner: { cx: focus.x, y: focus.y + 10 },
    status: { x: mirrored ? W - x0 - statusW : x0, y: listY, w: statusW },
    clearArea: m(area),
    focus,
  };
}

function phoneLandscape(canvas: HudCanvas, mirrored: boolean): PhoneLayout {
  const { W, H } = canvas;
  const m = (r: Rect) => (mirrored ? mirrorRect(r, W) : r);
  // ---- build panel (bottom-right): up to 4×3 cameos + info row, category column on the far right; it never reaches
  // the button clusters on the left (narrow landscape phones get 3 columns, short ones 2 rows) ----
  const bp = phonePanel(W, H, W - 4 - (4 * PHONE_PITCH + 4), H >= 250 ? PHONE_ROWS : 2, false);
  const panel = bp.panel;
  // ---- top row: the minimap never reaches down to the build panel ----
  const mm = Math.max(40, Math.min(96, Math.floor(H * 0.3), panel.y - 6));
  const minimap = rect(W - 2 - mm, 2, mm, mm);
  const menu = rect(2, 2, 34, PHONE_TOP_H);
  // Pause + 1×/2×/4× left of the minimap (MENU lives top-left on phones), RELIC left of them (§18.4 sketch).
  const controls = controlStrip(minimap.x, 2, PHONE_TOP_H, 18, 20, 0);
  const relic = rect(controls.pause.x - 6 - 44, 2, 44, PHONE_TOP_H);
  const clockX = menu.x + menu.w + 6;
  const listY = 2 + PHONE_TOP_H;
  const relicMenu = rect(Math.min(relic.x - 30, W - 2 - RELIC_MENU_W), relic.y + relic.h + 2, RELIC_MENU_W, relicMenuH(2));
  // The full map takes the whole height (a 96×96 map gets 2 px per tile from 196 px); its close button is next to it.
  const fs = Math.max(64, Math.min(H, W - 2 * (PHONE_TOP_H + 4)));
  const fullMap = rect(Math.floor((W - fs) / 2), Math.floor((H - fs) / 2), fs, fs);
  const fullClose = rect(fullMap.x + fs + 2, fullMap.y + 2, PHONE_TOP_H, PHONE_TOP_H);
  const fullOpen = rect(fullClose.x, fullClose.y + PHONE_TOP_H + 4, FULL_OPEN_W, PHONE_TOP_H);
  // ---- button clusters (bottom-left), cash + power under them, the compact command card between those and the build
  // panel, else above the clusters. The power goes beside the cash; or on top of it, sharing its border, where the panel
  // leaves it under 48 px there or the card needs the place ----
  const cash = rect(2, H - 2 - 11, 96, 11);
  const besideCash = panel.x - 4 - (cash.x + cash.w + 2);
  const powerW = Math.min(62, besideCash);
  const clustersEdge = 2 + 4 * PHONE_PITCH + 6;
  const roomFrom = (left: number) => panel.x - 6 - left;
  const beside = Math.max(clustersEdge, cash.x + cash.w + 2 + powerW + 4);
  const stacked = besideCash < 48 || (roomFrom(beside) < PHONE_CARD_FULL_W && roomFrom(clustersEdge) >= PHONE_CARD_FULL_W);
  const power = stacked ? rect(cash.x, cash.y - 10, cash.w, 11) : rect(cash.x + cash.w + 2, cash.y, powerW, 11);
  const clusters = phoneClusters(power.y - (stacked ? 1 : 3));
  const leftEdge = stacked ? clustersEdge : beside;
  const room = roomFrom(leftEdge);
  const command =
    room >= PHONE_CARD_FULL_W
      ? rect(leftEdge + Math.floor((room - Math.min(200, room)) / 2), H - 2 - PHONE_CARD_H, Math.min(200, room), PHONE_CARD_H)
      : rect(2, clusters.q.y - 2 - PHONE_CARD_H, 4 * PHONE_PITCH - 3, PHONE_CARD_H);
  return phoneResult(canvas, mirrored, m, {
    minimap,
    menu,
    relic,
    relicMenu,
    controls,
    fullMap,
    fullClose,
    fullOpen,
    bp,
    clusters,
    cash,
    power,
    command,
    topText: mirrored ? { x: W - clockX, y: 5, align: 'right' } : { x: clockX, y: 5, align: 'left' },
    topW: Math.max(60, relic.x - 2 - 3 - clockX),
    topLines: 2,
    feed: mirrored ? { x: minimap.w + 6, y: listY, align: 'left', maxLines: 4 } : { x: minimap.x - 4, y: listY, align: 'right', maxLines: 4 },
    // Alerts under the top row, chat under them (3 alerts × 16 px), newest line lowest.
    listY,
    // Under the top row, left of the minimap, above the clusters and the build panel.
    clearArea: rect(8, listY, minimap.x - 6 - 8, Math.min(panel.y, clusters.q.y) - 6 - listY),
  });
}

function phonePortrait(canvas: HudCanvas, mirrored: boolean): PhoneLayout {
  const { W, H } = canvas;
  const m = (r: Rect) => (mirrored ? mirrorRect(r, W) : r);
  // ---- top: MENU + RELIC, the clock under them (three lines, two on a short screen), local clock controls under that;
  // minimap right ----
  const mm = Math.max(48, Math.min(96, Math.floor(W * 0.3)));
  const minimap = rect(W - 2 - mm, 2, mm, mm);
  const menu = rect(2, 2, 34, PHONE_TOP_H);
  const relic = rect(menu.x + menu.w + 3, 2, 44, PHONE_TOP_H);
  const relicMenu = rect(2, relic.y + relic.h + 2, RELIC_MENU_W, relicMenuH(2));
  const textY = 2 + PHONE_TOP_H + 2 + 3;
  const topLines = H >= 390 ? 3 : 2;
  const ctlY = textY + topLines * 9 + 3;
  // controlStrip is right-aligned: pause + three speed buttons span 85 px left of `right` (with no MENU part).
  const controls = controlStrip(2 + 85, ctlY, PHONE_TOP_H, 18, 20, 0);
  // The full map takes the whole width; its close button is on top of it.
  const fs = Math.max(64, Math.min(W, H - 2 * (PHONE_TOP_H + 4)));
  const fullMap = rect(Math.floor((W - fs) / 2), Math.floor((H - fs) / 2), fs, fs);
  const fullClose = rect(fullMap.x + fs - 2 - PHONE_TOP_H, fullMap.y - 2 - PHONE_TOP_H, PHONE_TOP_H, PHONE_TOP_H);
  const fullOpen = rect(fullClose.x - 4 - FULL_OPEN_W, fullClose.y, FULL_OPEN_W, PHONE_TOP_H);
  // ---- bottom: build panel across the width (as many cameo columns as fit, 2..4; two rows on short screens) ----
  const bp = phonePanel(W, H, W - 4, H >= 470 ? PHONE_ROWS : 2, true);
  // ---- cash + power line above the panel, the clusters above it, the command card above the clusters ----
  const cash = rect(2, bp.panel.y - 3 - 11, 96, 11);
  const power = rect(cash.x + cash.w + 2, cash.y, Math.max(30, Math.min(62, W - 2 - (cash.x + cash.w + 2))), 11);
  const clusters = phoneClusters(cash.y - 3, true);
  const command = rect(2, clusters.q.y - 3 - PHONE_CARD_H, Math.min(W - 4, 160), PHONE_CARD_H);
  const listY = ctlY + PHONE_TOP_H + 3;
  // Under the clock controls (a long line of the kill feed reaches them) and the minimap.
  const feedY = Math.max(listY, minimap.y + mm + 4);
  return phoneResult(canvas, mirrored, m, {
    minimap,
    menu,
    relic,
    relicMenu,
    controls,
    fullMap,
    fullClose,
    fullOpen,
    bp,
    clusters,
    cash,
    power,
    command,
    topText: mirrored ? { x: W - 5, y: textY, align: 'right' } : { x: 5, y: textY, align: 'left' },
    topW: Math.max(60, minimap.x - 2 - 3 - 5),
    topLines,
    feed: mirrored ? { x: 3, y: feedY, align: 'left', maxLines: 3 } : { x: W - 3, y: feedY, align: 'right', maxLines: 3 },
    listY,
    clearArea: rect(8, feedY, W - 16, clusters.q.y - 6 - feedY),
  });
}

interface PhoneParts {
  fullOpen: Rect;
  minimap: Rect;
  menu: Rect;
  relic: Rect;
  relicMenu: Rect;
  controls: ControlRects;
  fullMap: Rect;
  fullClose: Rect;
  bp: ReturnType<typeof phoneBuildPanel>;
  clusters: PhoneClusters;
  cash: Rect;
  power: Rect;
  command: Rect;
  topText: PhoneLayout['topText'];
  topW: number;
  topLines: 2 | 3;
  feed: FeedAnchor;
  /** Top of the alerts list (chat goes under it). */
  listY: number;
  clearArea: Rect;
}

/**
 * The compact command card for `slots` buttons (D-CLIENT-30): more than five (what the units can do, a transport's
 * Unload) widen it, within the structure card's area, so its buttons stay as wide as five get (at most PHONE_BTN − 4).
 */
export function phoneCommandRect(l: PhoneLayout, slots: number): Rect {
  const c = l.command;
  const bw = Math.min(PHONE_BTN - 4, Math.floor((c.w - 6 - 4 * 2) / 5));
  const w = Math.min(l.cardArea.w, Math.max(c.w, slots * bw + (slots - 1) * 2 + 6));
  return { x: l.mirrored ? c.x + c.w - w : c.x, y: c.y, w, h: c.h };
}

/** The RELIC menu with `n` rows: the two slots, and under them what the ship carries (§15.1). */
export function relicMenu(l: Pick<PhoneLayout, 'relicMenu'>, n: number): { rect: Rect; rows: Rect[] } {
  const { x, y, w } = l.relicMenu;
  return { rect: rect(x, y, w, relicMenuH(n)), rows: Array.from({ length: n }, (_, i) => rect(x + 3, y + 3 + i * (RELIC_ROW_H + 2), w - 6, RELIC_ROW_H)) };
}

/**
 * Where the command card (at `card`) says how many units you command: over its outer corner. Upright the whole map ends
 * right above the card (D-CLIENT-46), so there the count goes beside it, in two lines, if there is room for "COMMAND".
 */
export function phoneCountAt(l: PhoneLayout, card: Rect): { x: number; y: number; align: 'left' | 'right'; lines: 1 | 2 } {
  const { W, H } = l.canvas;
  if (l.map && H > W && W - card.w >= 2 + 4 + 41 + 2) {
    const y = card.y + Math.floor((card.h - 16) / 2);
    return l.mirrored ? { x: card.x - 4, y, align: 'right', lines: 2 } : { x: card.x + card.w + 4, y, align: 'left', lines: 2 };
  }
  const y = card.y - 9;
  return l.mirrored ? { x: card.x + card.w - 2, y, align: 'right', lines: 1 } : { x: card.x + 2, y, align: 'left', lines: 1 };
}

/** The panel behind the phone's clock text when that is `w`×`h` px big: 3 px round it. */
export function phoneClockRect(l: Pick<PhoneLayout, 'topText'>, w: number, h: number): Rect {
  const { x, y, align } = l.topText;
  return { x: align === 'right' ? x - w - 3 : x - 3, y: y - 3, w: w + 6, h: h + 6 };
}

/** Mirror (left-handed) and assemble a PhoneLayout from its parts. */
function phoneResult(canvas: HudCanvas, mirrored: boolean, m: (r: Rect) => Rect, p: PhoneParts): PhoneLayout {
  const { W, H } = canvas;
  const mc = {} as PhoneClusters;
  for (const k of Object.keys(p.clusters) as (keyof PhoneClusters)[]) mc[k] = m(p.clusters[k]);
  const bp = p.bp;
  const grid: GridSpec = { x: mirrored ? W - bp.gx - bp.gridW : bp.gx, y: bp.gy, cols: bp.cols, rows: bp.rows, cellW: CAMEO_W, cellH: CAMEO_H, gap: CAMEO_GAP };
  const ctl: ControlRects = { pause: m(p.controls.pause), speeds: p.controls.speeds.map(m), menu: m(p.menu) };
  const alertsW = Math.min(132, W - 8);
  const chatY = p.listY + 3 * 16 + 4 + 3 * 9;
  // ---- structure card area (un-mirrored, then mirrored with the rest) ----
  const cmd = p.command;
  const cardBottom = cmd.y + cmd.h;
  let cardTop = Math.max(p.menu.y + p.menu.h, p.topText.y + p.topLines * 9 + 1) + 2;
  let cardRight = Math.min(W - 2, cmd.x + PHONE_STRUCT_CARD_MAX_W);
  // RELIC and the clock controls push it down where they sit over it (portrait: under the clock).
  for (const r of [p.relic, p.controls.pause]) if (r.x < cardRight) cardTop = Math.max(cardTop, r.y + r.h + 2);
  // The minimap and the build panel, where they share its rows: stop it on the right, or start it under them,
  // whichever leaves the bigger area (landscape: narrower; portrait: a little lower).
  for (const r of [p.minimap, bp.panel]) {
    if (r.x <= cmd.x || r.x >= cardRight || r.y >= cardBottom || r.y + r.h <= cardTop) continue;
    const under = r.y + r.h + 2;
    const cut = (r.x - 4 - cmd.x) * (cardBottom - cardTop);
    const lower = under <= cmd.y ? (cardRight - cmd.x) * (cardBottom - under) : -1;
    if (lower > cut) cardTop = under;
    else cardRight = r.x - 4;
  }
  const cardArea = rect(cmd.x, cardTop, Math.max(cmd.w, cardRight - cmd.x), Math.max(cmd.h, cardBottom - cardTop));
  const chatW = Math.min(220, Math.max(120, Math.floor(W / 2)));
  // Status strip: the alerts column's place; in portrait the canvas width (its lines don't fit the column), so it also
  // starts under the minimap.
  const portrait = H > W;
  const statusW = portrait ? W - 4 : Math.min(STATUS_W, W - 4);
  const statusY = portrait ? Math.max(p.listY, p.minimap.y + p.minimap.h + 3) : p.listY;
  // The camera's point (your ship, a place you jump to) sits in the middle of the clear part: the canvas' own centre is
  // under the build panel's edge in landscape. Banners go right under it: the strip and the feed come down from above.
  const clear = p.clearArea;
  const focus = { x: Math.floor(W / 2), y: clear.y + Math.floor(clear.h / 2) };
  return {
    kind: 'phone',
    canvas,
    mirrored,
    map: false,
    close: null,
    view: rect(0, 0, W, H),
    menu: m(p.menu),
    topText: p.topText,
    topW: p.topW,
    topLines: p.topLines,
    relic: m(p.relic),
    relicMenu: m(p.relicMenu),
    controls: ctl,
    minimap: m(p.minimap),
    fullMap: p.fullMap,
    fullClose: m(p.fullClose),
    fullOpen: m(p.fullOpen),
    buildPanel: m(bp.panel),
    tabsTop: bp.tabsTop && m(bp.tabsTop),
    cats: bp.cats.map(m),
    grid,
    info: m(bp.info),
    scrollUp: m(bp.scrollUp),
    scrollDown: m(bp.scrollDown),
    clusters: mc,
    cash: m(p.cash),
    power: m(p.power),
    command: m(p.command),
    cardArea: m(cardArea),
    cardAnchor: m(p.command),
    aim: m(bp.panel),
    feed: p.feed,
    chat: mirrored ? { x: W - 3, y: chatY, align: 'right', maxLines: 4, w: chatW } : { x: 3, y: chatY, align: 'left', maxLines: 4, w: chatW },
    alerts: mirrored ? { x: W - 2 - alertsW, y: p.listY, w: alertsW, itemH: 16, maxItems: 3, align: 'right' } : { x: 2, y: p.listY, w: alertsW, itemH: 16, maxItems: 3, align: 'left' },
    banner: { cx: Math.floor(W / 2), y: focus.y + 10 },
    status: { x: mirrored ? W - 2 - statusW : 2, y: statusY, w: statusW },
    clearArea: m(clear),
    focus,
    popupArea: rect(8, 24, W - 16, H - 48),
  };
}

// ------------------------------------------------------------------------------------------ Orbital View
/** Orbital View side panel width (HUD px): the sidebar's, so the drop panel sits where the sidebar will be (§4.1). */
export const ORBIT_SIDE_W = SIDEBAR_W;
/** Gap between the map and the canvas edges / panel (HUD px). */
export const ORBIT_MARGIN = 4;

/** Drop-phase HUD (§4.1): one panel with the title, countdown, pick status, RANDOM SPOT, LOCK IN and a hint. */
export interface OrbitLayout {
  kind: 'orbit';
  canvas: HudCanvas;
  /** The panel is a column right of the map (wide canvases) instead of a strip under it (tall ones). */
  side: boolean;
  touch: boolean;
  panel: Rect;
  /** Title (body font): its anchor; centred in the side panel, left-aligned in the strip. */
  title: { x: number; y: number; align: 'left' | 'center' };
  /** Countdown (header font at 2×). */
  timer: { x: number; y: number; align: 'right' | 'center' };
  /** Pick status line (body font). */
  status: { x: number; y: number; align: 'left' | 'center' };
  random: Rect;
  lock: Rect;
  /** Map legend (sky = may land, red = may not): two lines in the side panel, one in the strip. */
  legend: { x: number; y: number; align: 'left' | 'center'; lines: number };
  /** Hint text: anchor, wrap width and how many lines fit. */
  hint: { x: number; y: number; w: number; align: 'left' | 'center'; lines: number };
  controls: ControlRects;
  /** Free area the map is fitted into (HUD px). */
  map: Rect;
  /** Landing letterbox bar height (§4.4: the landing plays as a short cutscene). */
  barH: number;
  feed: FeedAnchor;
  chat: FeedAnchor;
  alerts: AlertAnchor;
  banner: { cx: number; y: number };
  popupArea: Rect;
}

/** Height of the timer (header font at 2×). */
const ORBIT_TIMER_H = 18;
/** Body font line height (text.ts FONT_METRICS.body.lineH). */
const ORBIT_LINE_H = 9;

export function orbitLayout(canvas: HudCanvas, touch: boolean): OrbitLayout {
  const { W, H } = canvas;
  const m = ORBIT_MARGIN;
  // For a finger; a tablet has room for more, which one with small HUD px needs (D-CLIENT-50).
  const bh = !touch ? 18 : Math.min(W, H) >= TABLET_MIN_SHORT ? 32 : 24;
  const ch = touch ? 16 : 13;
  const sideW = ORBIT_SIDE_W;
  // Strip under the map: title + timer row, status row, buttons, two hint lines.
  const stripH = 4 + ORBIT_TIMER_H + 3 + 9 + 3 + bh + 4 + 18 + 2;
  const topH = ch + 2 * m;
  // Pick the arrangement that leaves the bigger square for the (usually square) map.
  const sideFit = Math.min(W - sideW - 2 * m, H - 2 * m);
  const stripFit = Math.min(W - 2 * m, H - stripH - topH - m);
  const side = sideFit >= stripFit;
  let panel: Rect;
  let map: Rect;
  let title: OrbitLayout['title'];
  let timer: OrbitLayout['timer'];
  let status: OrbitLayout['status'];
  let random: Rect;
  let lock: Rect;
  let legend: OrbitLayout['legend'];
  let hint: OrbitLayout['hint'];
  let controls: ControlRects;
  if (side) {
    panel = rect(W - sideW, 0, sideW, H);
    const cx = panel.x + Math.floor(sideW / 2);
    const pad = 6;
    title = { x: cx, y: 7, align: 'center' };
    timer = { x: cx, y: 20, align: 'center' };
    status = { x: cx, y: 20 + ORBIT_TIMER_H + 5, align: 'center' };
    const by = status.y + 13;
    random = rect(panel.x + pad, by, sideW - 2 * pad, bh);
    lock = rect(panel.x + pad, by + bh + 4, sideW - 2 * pad, bh);
    legend = { x: cx, y: lock.y + bh + 8, align: 'center', lines: 2 };
    controls = controlStrip(W - pad, H - ch - pad, ch, touch ? 18 : 16, touch ? 20 : 16, touch ? 34 : 30);
    const hy = legend.y + 2 * ORBIT_LINE_H + 6;
    hint = { x: cx, y: hy, w: sideW - 2 * pad, align: 'center', lines: Math.max(0, Math.floor((controls.pause.y - 6 - hy + 2) / ORBIT_LINE_H)) };
    map = rect(m, m, W - sideW - 2 * m, H - 2 * m);
  } else {
    panel = rect(0, H - stripH, W, stripH);
    const y = panel.y + 4;
    title = { x: 6, y: y + 6, align: 'left' };
    timer = { x: W - 6, y, align: 'right' };
    status = { x: 6, y: y + ORBIT_TIMER_H + 3, align: 'left' };
    const by = status.y + 12;
    const bw = Math.floor((W - 12 - 6) / 2);
    random = rect(6, by, bw, bh);
    lock = rect(W - 6 - bw, by, bw, bh);
    hint = { x: 6, y: by + bh + 5, w: W - 12, align: 'left', lines: 1 };
    legend = { x: 6, y: hint.y + ORBIT_LINE_H, align: 'left', lines: 1 };
    controls = controlStrip(W - m, m, ch, touch ? 20 : 16, touch ? 20 : 16, touch ? 36 : 30);
    map = rect(m, topH, W - 2 * m, panel.y - topH - m);
  }
  return {
    kind: 'orbit',
    canvas,
    side,
    touch,
    panel,
    title,
    timer,
    status,
    random,
    lock,
    legend,
    hint,
    controls,
    map,
    barH: Math.max(14, Math.round(H / 9)),
    feed: { x: map.x + map.w - 2, y: map.y + 2, align: 'right', maxLines: 4 },
    chat: { x: map.x + 2, y: map.y + map.h - 12, align: 'left', maxLines: 5, w: Math.max(40, Math.min(260, map.w - 8)) },
    alerts: { x: map.x + 2, y: map.y + 2, w: 132, itemH: touch ? 16 : 12, maxItems: 3, align: 'left' },
    banner: { cx: map.x + Math.floor(map.w / 2), y: map.y + Math.floor(map.h * 0.18) },
    popupArea: rect(map.x + 4, map.y + 4, Math.max(1, map.w - 8), Math.max(1, map.h - 8)),
  };
}

/**
 * Orbital View tile size in screen px (§4.1: the whole map, as big as fits the free area, an integer so every tile
 * is an exact block) and the camera that centres the map in that area. `area` is in screen px.
 */
export function orbitFit(
  area: Rect,
  screenW: number,
  screenH: number,
  mapW: number,
  mapH: number,
): { k: number; camX: number; camY: number } {
  const k = Math.max(2, Math.min(24, Math.floor(Math.min(area.w / Math.max(1, mapW), area.h / Math.max(1, mapH)))));
  // render/view.ts puts world px 0 at floor(W / 2) − round(camX · k / 16): pick the origin that centres the map.
  const originX = Math.round(area.x + (area.w - mapW * k) / 2);
  const originY = Math.round(area.y + (area.h - mapH * k) / 2);
  const halfW = Math.floor(Math.max(1, Math.floor(screenW)) / 2);
  const halfH = Math.floor(Math.max(1, Math.floor(screenH)) / 2);
  return { k, camX: ((halfW - originX) * 16) / k, camY: ((halfH - originY) * 16) / k };
}

/** The end of the match (§3.3, hud/finale.ts): letterbox bars, a title, and the feeds that still matter. */
export interface FinaleLayout {
  kind: 'finale';
  canvas: HudCanvas;
  touch: boolean;
  barH: number;
  /** Middle line of the title (it is centred, and keeps clear of the top bar). */
  titleY: number;
  feed: FeedAnchor;
  chat: FeedAnchor;
  alerts: AlertAnchor;
  banner: { cx: number; y: number };
  popupArea: Rect;
}

/** The kill feed sits over the lower bar on the right; the chat left of it, or above it on narrow canvases. */
export function finaleLayout(canvas: HudCanvas, touch: boolean): FinaleLayout {
  const { W, H } = canvas;
  const barH = Math.max(14, Math.round(H / 9));
  const lines = 3;
  const bottom = H - barH - 5;
  const feedY = bottom - lines * FEED_LINE_H;
  const wide = W >= 420;
  const chatW = wide ? W - FEED_MIN_W - 24 : W - 12;
  return {
    kind: 'finale',
    canvas,
    touch,
    barH,
    titleY: Math.round(H * 0.25),
    feed: { x: W - 6, y: feedY, align: 'right', maxLines: lines, w: wide ? undefined : W - 12 },
    chat: { x: 6, y: (wide ? bottom : feedY) - FEED_LINE_H, align: 'left', maxLines: wide ? 5 : 3, w: chatW },
    alerts: { x: 6, y: barH + 4, w: 100, itemH: 12, maxItems: 0, align: 'left' },
    banner: { cx: W >> 1, y: barH + 6 },
    popupArea: rect(6, barH + 4, Math.max(1, W - 12), Math.max(1, H - 2 * barH - 8)),
  };
}

// ------------------------------------------------------------------------------------------ spectating
/** Right column of a spectator on PC and iPad: the map, the numbers of whoever they watch, the players to watch. */
const WATCH_COL_W = 124;
/** Money, supply and power: three lines of text in a panel, with the same margin above and below. */
const WATCH_STATS_H = 33;
/** The name panel's widest: "2:00 BEHIND" and "YOU #12 OF 12" beside each other. */
const WATCH_NAME_W = 176;

/** The HUD while you are out and watch the match (§13.10, D-CLIENT-38; hud/spectate.ts). */
export interface SpectateLayout {
  kind: 'spectate';
  canvas: HudCanvas;
  /** A phone has no room for the list of players: the name panel opens it over the map. */
  phone: boolean;
  touch: boolean;
  mirrored: boolean;
  /** Clock text: its place, how wide it may get and on how many lines (hud/topbar.ts TopText). */
  clock: { x: number; y: number; align: 'left' | 'right'; w: number; lines: 1 | 2 | 3 };
  controls: ControlRects;
  /** CHAT, online only: a phone has no Enter key. */
  talk: Rect;
  minimap: Rect;
  /** Money, supply, Core tier and power of whoever you watch. */
  stats: Rect;
  /** Where the list of players may go, and how high a row is. */
  list: Rect;
  rowH: number;
  /** The bar at the bottom: previous, whose view this is, next, then the camera: on their ship, the whole map. */
  prev: Rect;
  name: Rect;
  next: Rect;
  follow: Rect;
  map: Rect;
  /** While an Afterlife Vote is on: what it is about, and a button for each landing zone. */
  vote: { title: Rect; zones: Rect[] } | null;
  feed: FeedAnchor;
  chat: FeedAnchor;
  alerts: AlertAnchor;
  banner: { cx: number; y: number };
  status: StatusAnchor;
  /** The view clear of the HUD (an Exile's arrow stays in it), and its middle, where the camera's point shows. */
  clearArea: Rect;
  focus: { x: number; y: number };
  popupArea: Rect;
}

export function spectateLayout(canvas: HudCanvas, layout: Layout, leftHanded: boolean, vote = false): SpectateLayout {
  const l = layout !== 'phone' ? watchWide(canvas, layout === 'tablet') : canvas.H > canvas.W ? watchUpright(canvas, leftHanded) : watchLying(canvas, leftHanded);
  return vote ? withVote(l) : l;
}

/** The vote's title: "NEXT CACHE" and the panel's padding. */
const VOTE_TITLE_W = 68;
/** A banner's lines (hud/feed.ts). */
const BANNER_H = 22;

/**
 * The Afterlife Vote's row (D-CLIENT-47): the title, then the zones X, Y and Z. It comes over the bar and the numbers; on
 * a phone lying down it goes under the numbers instead. The chat makes room, nothing else moves: the vote is on for less
 * than a minute.
 */
function withVote(l: SpectateLayout): SpectateLayout {
  const { W, H } = l.canvas;
  const n = ZONE_NAMES.length;
  const upright = l.phone && H > W;
  const lying = l.phone && !upright;
  const h = l.name.h;
  const y = (upright ? l.stats.y : l.name.y) - 3 - h;
  const gap = l.phone ? 3 : 2;
  // Upright the row is as wide as the screen.
  const zoneW = lying ? 34 : upright ? Math.min(48, Math.floor((W - 4 - VOTE_TITLE_W) / n) - gap) : l.touch ? 44 : 36;
  const zonesW = n * (zoneW + gap) - gap;
  const titleW = upright ? W - 4 - gap - zonesW : VOTE_TITLE_W;
  const w = titleW + gap + zonesW;
  const x = lying ? (l.mirrored ? 2 : W - 2 - w) : upright ? 2 : l.banner.cx - (w >> 1);
  const zonesX = l.mirrored ? x : x + titleW + gap;
  const zones = Array.from({ length: n }, (_, i) => rect(zonesX + i * (zoneW + gap), y, zoneW, h));
  const chat = { ...l.chat };
  if (lying) chat.w = Math.min(chat.w!, W - w - 9);
  else {
    chat.y = y - 4 - 7;
    // On a small phone it gives up a line rather than run through the banner.
    chat.maxLines = Math.min(chat.maxLines, 1 + Math.floor((chat.y - l.banner.y - BANNER_H) / FEED_LINE_H));
  }
  return { ...l, vote: { title: rect(l.mirrored ? x + zonesW + gap : x, y, titleW, h), zones }, chat, clearArea: { ...l.clearArea, h: y - 6 - l.clearArea.y } };
}

/** The bar in one row, centred on `cx` over `bottom`: buttons `h` high, the name as wide as `room` leaves it. */
function watchBar(cx: number, bottom: number, h: number, room: number, followW: number, mapW: number): Pick<SpectateLayout, 'prev' | 'name' | 'next' | 'follow' | 'map'> {
  const rest = 2 * h + followW + mapW + 2 + 2 + 4 + 2;
  const nameW = Math.min(WATCH_NAME_W, room - rest);
  let x = cx - Math.floor((rest + nameW) / 2);
  const cell = (w: number, gap: number): Rect => {
    const r = rect(x, bottom - h, w, h);
    x += w + gap;
    return r;
  };
  return { prev: cell(h, 2), name: cell(nameW, 2), next: cell(h, 4), follow: cell(followW, 2), map: cell(mapW, 0) };
}

/** PC and iPad: the column takes the sidebar's place, so the view, the clock and MENU stay where they were. */
function watchWide(canvas: HudCanvas, touch: boolean): SpectateLayout {
  const { W, H } = canvas;
  const viewW = W - SIDEBAR_W;
  const minimap = rect(W - 2 - WATCH_COL_W, 2, WATCH_COL_W, RADAR_MAX_H);
  const stats = rect(minimap.x, minimap.y + minimap.h + 2, WATCH_COL_W, WATCH_STATS_H);
  const listY = stats.y + stats.h + 2;
  const ch = touch ? 16 : 13;
  const menuW = touch ? 38 : 32;
  const controls = controlStrip(viewW - 2, 2, ch, touch ? 18 : 14, touch ? 20 : 16, menuW);
  const bar = watchBar(Math.floor(viewW / 2), H - 2, touch ? PHONE_BTN : 24, viewW - 4, touch ? 48 : 56, touch ? 34 : 38);
  return {
    kind: 'spectate',
    canvas,
    phone: false,
    touch,
    mirrored: false,
    clock: { x: 6, y: 5, align: 'left', w: Math.max(120, controls.pause.x - 4 - 2 - 8), lines: 1 },
    controls,
    talk: rect(controls.menu.x - 4 - menuW, 2, menuW, ch),
    minimap,
    stats,
    list: rect(minimap.x, listY, WATCH_COL_W, H - 2 - listY),
    rowH: touch ? 20 : 12,
    ...bar,
    vote: null,
    feed: { x: viewW - 3, y: 2 + ch + 4, align: 'right', maxLines: 6 },
    chat: { x: 3, y: bar.name.y - 4 - 7, align: 'left', maxLines: 6, w: Math.min(300, viewW - 8) },
    alerts: { x: 2, y: 19, w: 132, itemH: touch ? 16 : 12, maxItems: 4, align: 'left' },
    banner: { cx: Math.floor(viewW / 2), y: Math.floor(H * 0.24) },
    status: { x: 2, y: 19, w: Math.min(STATUS_W, viewW - 4) },
    clearArea: rect(8, 19, viewW - 16, bar.name.y - 6 - 19),
    focus: { x: Math.floor(viewW / 2), y: Math.floor(H / 2) },
    popupArea: rect(8, 20, viewW - 16, H - 40),
  };
}

/** A phone lying down: the match's top row with a bigger map, the numbers under it. */
function watchLying(canvas: HudCanvas, mirrored: boolean): SpectateLayout {
  const { W, H } = canvas;
  const mm = 96;
  const minimap = rect(W - 2 - mm, 2, mm, mm);
  const menu = rect(2, 2, 34, PHONE_TOP_H);
  const controls: ControlRects = { ...controlStrip(minimap.x, 2, PHONE_TOP_H, 18, 20, 0), menu };
  const bar = watchBar(Math.floor(W / 2), H - 2, PHONE_BTN, W - 4, 44, 30);
  const top = 2 + PHONE_TOP_H;
  const clockX = menu.x + menu.w + 6;
  const listW = Math.min(284, minimap.x - 4 - bar.prev.x);
  return watchPhone(canvas, mirrored, {
    clock: { x: clockX, y: 5, align: 'left', w: controls.pause.x - 2 - 3 - clockX, lines: 2 },
    controls,
    // The clock controls are for offline matches and the chat for online ones: they share a place.
    talk: rect(minimap.x - 4 - 44, 2, 44, PHONE_TOP_H),
    minimap,
    stats: rect(minimap.x, minimap.y + mm + 2, mm, WATCH_STATS_H),
    list: rect(bar.prev.x, top + 2, listW, bar.prev.y - 3 - top - 2),
    ...bar,
    feed: { x: minimap.x - 4, y: top, align: 'right', maxLines: 4 },
    chat: { x: 3, y: bar.name.y - 4 - 7, align: 'left', maxLines: 4, w: Math.min(260, minimap.x - 8) },
    listY: top,
    status: { x: 2, y: top, w: Math.min(STATUS_W, W - 4) },
    clearArea: rect(8, top, minimap.x - 6 - 8, bar.name.y - 6 - top),
  });
}

/** An upright phone: the match's top (the clock under MENU, the map beside them), the bar over the whole width. */
function watchUpright(canvas: HudCanvas, mirrored: boolean): SpectateLayout {
  const { W, H } = canvas;
  const b = PHONE_BTN;
  const mm = Math.max(48, Math.min(96, Math.floor(W * 0.3)));
  const minimap = rect(W - 2 - mm, 2, mm, mm);
  const menu = rect(2, 2, 34, PHONE_TOP_H);
  const textY = 2 + PHONE_TOP_H + 2 + 3;
  const lines = H >= 390 ? 3 : 2;
  const ctlY = textY + lines * FEED_LINE_H + 3;
  const controls: ControlRects = { ...controlStrip(2 + 85, ctlY, PHONE_TOP_H, 18, 20, 0), menu };
  const listY = ctlY + PHONE_TOP_H + 3;
  const y = H - 2 - b;
  const name = rect(2 + b + 2, y, W - 2 * (2 + b + 2), b);
  const rowY = y - 2 - WATCH_STATS_H;
  const map = rect(W - 2 - 30, rowY, 30, WATCH_STATS_H);
  const follow = rect(map.x - 2 - 44, rowY, 44, WATCH_STATS_H);
  const top = Math.max(listY, minimap.y + mm + 4); // under the clock controls and the map
  return watchPhone(canvas, mirrored, {
    clock: { x: 5, y: textY, align: 'left', w: Math.max(60, minimap.x - 2 - 3 - 5), lines },
    controls,
    talk: rect(menu.x + menu.w + 3, 2, 44, PHONE_TOP_H),
    minimap,
    stats: rect(2, rowY, Math.min(WATCH_COL_W, follow.x - 4 - 2), WATCH_STATS_H),
    list: rect(2, top, W - 4, rowY - 3 - top),
    prev: rect(2, y, b, b),
    name,
    next: rect(W - 2 - b, y, b, b),
    follow,
    map,
    feed: { x: W - 3, y: top, align: 'right', maxLines: 3 },
    chat: { x: 3, y: rowY - 4 - 7, align: 'left', maxLines: 4, w: W - 6 },
    listY,
    status: { x: 2, y: top, w: W - 4 },
    clearArea: rect(8, top, W - 16, rowY - 6 - top),
  });
}

type WatchPhoneParts = Pick<SpectateLayout, 'clock' | 'controls' | 'talk' | 'minimap' | 'stats' | 'list' | 'prev' | 'name' | 'next' | 'follow' | 'map' | 'feed' | 'chat' | 'status' | 'clearArea'> & {
  /** Top of the alerts. */
  listY: number;
};

/** Mirror (left-handed; previous stays on the left) and complete a phone's spectator layout. */
function watchPhone(canvas: HudCanvas, mirrored: boolean, p: WatchPhoneParts): SpectateLayout {
  const { W, H } = canvas;
  const m = (r: Rect) => (mirrored ? mirrorRect(r, W) : r);
  const flip = <T extends { x: number; align: 'left' | 'right' }>(a: T): T => (mirrored ? { ...a, x: W - a.x, align: a.align === 'left' ? 'right' : 'left' } : a);
  const alertsW = Math.min(132, W - 8);
  const clear = p.clearArea;
  const focus = { x: Math.floor(W / 2), y: clear.y + Math.floor(clear.h / 2) };
  return {
    kind: 'spectate',
    canvas,
    phone: true,
    touch: true,
    mirrored,
    clock: flip(p.clock),
    controls: { pause: m(p.controls.pause), speeds: p.controls.speeds.map(m), menu: m(p.controls.menu) },
    talk: m(p.talk),
    minimap: m(p.minimap),
    stats: m(p.stats),
    list: m(p.list),
    rowH: 24,
    prev: m(mirrored ? p.next : p.prev),
    name: m(p.name),
    next: m(mirrored ? p.prev : p.next),
    follow: m(p.follow),
    map: m(p.map),
    vote: null,
    feed: flip(p.feed),
    chat: flip(p.chat),
    alerts: { x: mirrored ? W - 2 - alertsW : 2, y: p.listY, w: alertsW, itemH: 16, maxItems: 3, align: mirrored ? 'right' : 'left' },
    // Under the camera's point, as in the match: the strip and the kill feed come down from above.
    banner: { cx: Math.floor(W / 2), y: focus.y + 10 },
    status: { ...p.status, x: mirrored ? W - p.status.x - p.status.w : p.status.x },
    clearArea: m(clear),
    focus,
    popupArea: rect(8, 24, W - 16, H - 48),
  };
}

/** Orbital View map area in screen px for a screen, HUD scale and layout kind. */
export function orbitArea(screenW: number, screenH: number, hudScale: number, touch: boolean, safe?: Insets): Rect {
  const c = hudCanvas(screenW, screenH, hudScale, safe);
  const a = orbitLayout(c, touch).map;
  return rect(c.ox + a.x * c.scale, c.oy + a.y * c.scale, a.w * c.scale, a.h * c.scale);
}

/** Width of the part of the screen that shows the map, in screen px: left of the sidebar (§18.2), all of it on phones. */
export function mapViewWidth(screenW: number, hudScale: number, layout: Layout, safe: Insets = NO_INSETS): number {
  return layout === 'phone' ? screenW : Math.max(1, screenW - safe.r - SIDEBAR_W * Math.max(1, Math.floor(hudScale)));
}

/** The layout's focus (D-CLIENT-34) in whole screen px. */
export function viewFocus(o: LayoutOptions): { x: number; y: number } {
  const { canvas, focus } = o.spectate ? spectateLayout(hudCanvas(o.screenW, o.screenH, o.hudScale, o.safe), o.layout, o.leftHanded) : computeLayout(o);
  return { x: Math.floor(canvas.ox + focus.x * canvas.scale), y: Math.floor(canvas.oy + focus.y * canvas.scale) };
}

/** Where the Tactical View shows the map, in whole screen px (mapView). */
export interface MapView {
  /** Tile size. */
  k: number;
  /** The whole map fits and stands still with its corner at (x, y). Else it scrolls, with the camera's point there. */
  still: boolean;
  x: number;
  y: number;
}

/** No bigger than the first pixel zoom, which shows the same tiles in full detail (screen px per tile). */
const MAP_TILE_MAX = 16;

/**
 * The Tactical View of a map (§18.6, D-CLIENT-46). One that fits the part of the screen the HUD leaves clear stands still in
 * the middle of it, as big as whole px per tile allow; a bigger one scrolls under the camera at 2..4 px per tile.
 */
export function mapView(o: LayoutOptions, mapW: number, mapH: number): MapView {
  const canvas = hudCanvas(o.screenW, o.screenH, o.hudScale, o.safe);
  const { area, focus } = mapPlace(o, canvas);
  const { ox, oy, scale } = canvas;
  const least = tacticalTilePx(o.hudScale);
  /** As big as it gets in the middle of `r`; null: it doesn't fit. */
  const whole = (r: Rect): MapView | null => {
    const w = r.w * scale;
    const h = r.h * scale;
    const k = Math.min(MAP_TILE_MAX, Math.floor(Math.min(w / Math.max(1, mapW), h / Math.max(1, mapH))));
    return k < least ? null : { k, still: true, x: Math.round(ox + r.x * scale + (w - mapW * k) / 2), y: Math.round(oy + r.y * scale + (h - mapH * k) / 2) };
  };
  const v = whole(area);
  if (!v) return { k: least, still: false, x: Math.floor(ox + focus.x * scale), y: Math.floor(oy + focus.y * scale) };
  if (!o.spectate || !o.vote) return v;
  // The vote's row comes and goes: only a map that it would lie over makes way for it.
  const l = spectateLayout(canvas, o.layout, o.leftHanded, true);
  const map = rect((v.x - ox) / scale, (v.y - oy) / scale, (mapW * v.k) / scale, (mapH * v.k) / scale);
  return [l.vote!.title, ...l.vote!.zones].some((r) => overlaps(r, map)) ? (whole(l.clearArea) ?? v) : v;
}

/** The clear part of the canvas, and where the camera's point shows in it. */
function mapPlace(o: LayoutOptions, canvas: HudCanvas): { area: Rect; focus: { x: number; y: number } } {
  const { W, H } = canvas;
  if (o.finale) {
    const { barH } = finaleLayout(canvas, o.layout !== 'desktop');
    return { area: rect(0, barH, W, H - 2 * barH), focus: { x: Math.floor(W / 2), y: Math.floor(H / 2) } };
  }
  const l = o.spectate ? spectateLayout(canvas, o.layout, o.leftHanded) : computeLayout({ ...o, map: true });
  return { area: l.clearArea, focus: l.focus };
}

/** Every opaque panel / button rect of a layout that is always present (static hit areas; not the spectator's). */
export function staticRects(l: HudLayout): Rect[] {
  if (l.kind === 'phone') {
    // The ship-lock button only shows in follow-camera flight, so it isn't a static rect.
    const c = l.clusters;
    const own = l.map ? [l.close!] : [l.buildPanel, ...(l.tabsTop ? [l.tabsTop] : []), l.minimap];
    return [...own, l.menu, l.relic, c.q, c.e, c.brk, c.rot, c.diag, c.x, c.pause, c.units, c.ok, l.cash, l.power];
  }
  return [l.sidebar.rect, ...l.groups, ...l.cmdr, ...l.relics];
}
