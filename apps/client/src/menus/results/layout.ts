// Where the post-match screen (§3.3) puts things, in art pixels (CSS px ÷ menu scale). Pure, so every device can be
// checked in tests (D-CLIENT-36):
//
//   wide       PC, tablet lying down: everything at once. Scoreboard over graph and player card; the map on the right
//   tall       tablet standing up: everything at once, stacked: scoreboard, graph, then map and card side by side
//   portrait   phone standing up: a tab at a time (scores, graphs, map), scrolling; the buttons in a row at the bottom
//   landscape  phone lying down: a tab at a time; the buttons in a column on the right, under the thumb
import { FONT_5x7, FONT_7x9, fitText, measureLine, measureText, wrapText } from '@fallpoint/shared/art/font';
import type { ArtView } from '../pixel';

export type ResultsMode = 'wide' | 'tall' | 'portrait' | 'landscape';

/** Scoreboard columns; the narrower the board, the fewer (the player card always has everything). */
export type ColumnId = 'place' | 'name' | 'team' | 'kills' | 'lost' | 'razed' | 'damage' | 'earned' | 'apm' | 'time' | 'metric';

export interface Column {
  id: ColumnId;
  /** Art px. */
  w: number;
}

/** Room each column needs: its heading, or its longest value (names get cut on the smallest phones). */
const COLUMN_W: Readonly<Record<ColumnId, number>> = { place: 11, name: 50, team: 23, kills: 29, lost: 29, razed: 29, damage: 35, earned: 35, apm: 17, time: 29, metric: 53 };
/** On screen from left to right. */
const COLUMN_ORDER: readonly ColumnId[] = ['place', 'name', 'team', 'kills', 'lost', 'razed', 'damage', 'earned', 'apm', 'time', 'metric'];
/** Which columns to add first when there is room. */
const COLUMN_WISH: readonly ColumnId[] = ['damage', 'earned', 'lost', 'razed', 'apm'];
/** A name of 16 letters, its colour square and the gap between them. */
const NAME_FULL = 105;
export const COLUMN_GAP = 6;
/** Room left and right of a row, so the picked row's bar reaches past its text. */
export const ROW_PAD = 2;

/**
 * The columns that fit in a table `tableW` wide: place, name, kills and time always; the graph's value (`metric`) and
 * the team when asked for; then the rest while full names still fit. The name takes what is left.
 */
export function columnsFor(tableW: number, o: { teams: boolean; metric: boolean }): Column[] {
  const w = tableW - 2 * ROW_PAD;
  const has = new Set<ColumnId>(['place', 'name', 'kills', 'time']);
  if (o.metric) has.add('metric');
  if (o.teams) has.add('team');
  const used = (extra?: ColumnId) => {
    let sum = 0;
    let n = 0;
    for (const id of COLUMN_ORDER) {
      if (id === 'name' || !(has.has(id) || id === extra)) continue;
      sum += COLUMN_W[id];
      n++;
    }
    return sum + n * COLUMN_GAP;
  };
  for (const id of COLUMN_WISH) if (used(id) + NAME_FULL <= w) has.add(id);
  return COLUMN_ORDER.filter((id) => has.has(id)).map((id) => ({ id, w: id === 'name' ? Math.max(COLUMN_W.name, w - used()) : COLUMN_W[id] }));
}

export interface ResultsLayout {
  mode: ResultsMode;
  /** Space around the screen, between panels, and inside each panel (its edge included). */
  margin: number;
  gap: number;
  pad: number;
  /** The title and, on phones, the tabs; the button bar (landscape: 0, the buttons are in a column `railW` wide). */
  titleH: number;
  tabsH: number;
  footH: number;
  railW: number;
  /** Everything between them. */
  main: { w: number; h: number };
  /** Scoreboard: width inside its panel, row height. */
  tableW: number;
  rowH: number;
  /** The graph's picture. */
  graph: { w: number; h: number };
  /** Values beside the graph (landscape), else 0: they are in the scoreboard or under the graph. Height of a row. */
  listW: number;
  listRowH: number;
  /** The timelapse's picture. */
  map: MapFit;
  /** Outer width of the map's panel and of the player card. Phones: 0 = the card goes under the scoreboard. */
  mapW: number;
  cardW: number;
}

/** A map whose cells are whole screen pixels, so none looks wider than its neighbour. */
export interface MapFit {
  /** Device pixels per cell. */
  k: number;
  /** Art px; a fraction on some screens. */
  w: number;
  h: number;
}

/** The biggest map that fits in `w` × `h` art px, at `dpx` device pixels per art pixel. */
export function fitMap(w: number, h: number, cols: number, rows: number, dpx: number): MapFit {
  const k = Math.max(1, Math.floor(Math.min((w * dpx) / cols, (h * dpx) / rows) + 1e-6));
  return { k, w: (cols * k) / dpx, h: (rows * k) / dpx };
}

/** Everyone's share of the map in numbers: in two columns where names keep enough letters. A row is a thumb's target. */
export const SHARE_ROW = 12;
export const SHARE_GAP = 8;
export const shareColumns = (w: number): number => (w >= 160 ? 2 : 1);
export const shareListH = (players: number, w: number): number => Math.ceil(players / shareColumns(w)) * SHARE_ROW;

/** The same, but a little smaller where that makes room under the map for the list of shares. */
function fitMapOver(list: number, w: number, h: number, cols: number, rows: number, dpx: number): MapFit {
  const full = fitMap(w, h, cols, rows, dpx);
  if (full.h + list <= h) return full;
  const less = fitMap(w, h - list, cols, rows, dpx);
  return less.h >= full.h * 0.8 ? less : full;
}

/** Heading row over the table, and the tab rows over graph and map. */
export const TABLE_HEAD = 11;
export const TAB_ROW = 15;
/** What a tab adds to its text (styles.css, .fp-rtabs > .fp-tab): padding and the room for its edges; the gap after it. */
const TAB_EDGE = 12;
const TAB_GAP = 2;

/** How a few tabs fit in `w` art px: in a row with their names, in a row with short ones, or else in two rows. */
export function fitTabs(w: number, names: readonly string[], short: readonly string[]): 'names' | 'short' | 'rows' {
  const need = (texts: readonly string[]) => texts.reduce((n, t) => n + measureLine(t.toUpperCase(), FONT_5x7) + TAB_EDGE, (texts.length - 1) * TAB_GAP);
  return need(names) <= w ? 'names' : need(short) <= w ? 'short' : 'rows';
}

/** A player's name in capitals within `w` art px: a bot's "(AI)" goes first, and no bracket is left before the '.'. */
export function fitName(name: string, w: number): string {
  const full = name.toUpperCase();
  if (measureLine(full, FONT_5x7) <= w) return full;
  return fitText(full.replace(/ \(AI\)$/, ''), w, FONT_5x7).replace(/[\s(]+\.$/, '.');
}

export interface TitleFit {
  /** With its line breaks. */
  text: string;
  font: 'header' | 'body';
  mul: 1 | 2;
  /** Height in art px. */
  h: number;
}

/**
 * The biggest writing of `text` (capitals) that fits in `w` × `h` art px. Two long names and "WIN" need a lot of room:
 * where even the small font has too little, the end is cut.
 */
export function fitTitle(text: string, w: number, h: number): TitleFit {
  const big = 2 * FONT_7x9.cellH;
  if (big <= h && 2 * measureLine(text, FONT_7x9) <= w) return { text, font: 'header', mul: 2, h: big };
  const head = wrapText(text, w, FONT_7x9).join('\n');
  const size = measureText(head, FONT_7x9);
  if (size.w <= w && size.h <= h) return { text: head, font: 'header', mul: 1, h: size.h };
  const lines = wrapText(text, w, FONT_5x7);
  const room = Math.max(1, Math.floor((h - FONT_5x7.cellH) / FONT_5x7.lineH) + 1);
  if (lines.length > room) lines.splice(room - 1, lines.length, lines.slice(room - 1).join(' '));
  const body = lines.map((l) => fitText(l, w, FONT_5x7)).join('\n');
  return { text: body, font: 'body', mul: 1, h: measureText(body, FONT_5x7).h };
}

/** Under the map: the play button with its slider, then the bar of shares; or the heat scale and two lines of text. */
export const MAP_FOOT = 27;
export const INNER_GAP = 4;
/** Over the values beside the graph: two rows of tabs, and the list's heading. */
export const LIST_TOP = 28 + INNER_GAP + 10;
/** The map's panel is at least this wide: two tabs, the slider and its clock. */
const MAP_PANEL_MIN = 146;
/** The player card fits a name of 16 letters with its square and place, and three columns of numbers. */
export const CARD_MIN = 130;
const CARD_MAX = 160;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function resultsMode(view: ArtView): ResultsMode {
  if (view.w >= 464 && view.h >= 264) return 'wide';
  if (view.w >= 340 && view.h >= 440) return 'tall';
  return view.w > view.h ? 'landscape' : 'portrait';
}

export interface ResultsInput {
  view: ArtView;
  players: number;
  /** The timelapse's grid. */
  cols: number;
  rows: number;
  /** Device pixels per art pixel (menu scale × devicePixelRatio). */
  dpx: number;
}

export function resultsLayout(o: ResultsInput): ResultsLayout {
  const { view, cols, rows, dpx } = o;
  const mode = resultsMode(view);
  const n = Math.max(1, o.players);
  return mode === 'wide' || mode === 'tall' ? dashboard(mode, view, n, cols, rows, dpx) : phone(mode, view, n, cols, rows, dpx);
}

function dashboard(mode: 'wide' | 'tall', view: ArtView, n: number, cols: number, rows: number, dpx: number): ResultsLayout {
  const margin = 6;
  const gap = 6;
  const pad = 5;
  const titleH = 20;
  const footH = 17;
  const w = view.w - 2 * margin;
  const h = view.h - 2 * margin - titleH - footH - 2 * gap;
  /** The map's panel around its picture. */
  const frame = 2 * pad + TAB_ROW + MAP_FOOT + 2 * INNER_GAP;
  const base = { mode, margin, gap, pad, titleH, tabsH: 0, footH, railW: 0, main: { w, h }, listW: 0, listRowH: 0 };
  const panelW = (m: MapFit) => Math.max(MAP_PANEL_MIN, Math.ceil(m.w) + 2 * pad);
  if (mode === 'wide') {
    const box = Math.min(Math.round(view.w * 0.36) - 2 * pad, 280);
    const map = fitMap(box, h - frame, cols, rows, dpx);
    const mapW = panelW(map);
    const left = w - gap - mapW;
    const rowH = clamp(Math.floor((h * 0.5 - 2 * pad - TABLE_HEAD) / n), 10, 14);
    const tableH = 2 * pad + TABLE_HEAD + n * rowH;
    const cardW = clamp(Math.round(left * 0.37), CARD_MIN, CARD_MAX);
    const rest = Math.max(h - tableH - gap, 92);
    return { ...base, tableW: left - 2 * pad, rowH, graph: { w: left - gap - cardW - 2 * pad, h: rest - 2 * pad - TAB_ROW - INNER_GAP }, map, mapW, cardW };
  }
  const rowH = clamp(Math.floor((h * 0.3 - 2 * pad - TABLE_HEAD) / n), 10, 16);
  const tableH = 2 * pad + TABLE_HEAD + n * rowH;
  const rest = h - tableH - 2 * gap;
  const map = fitMap(Math.round(w * 0.56) - 2 * pad, Math.round(rest * 0.62) - frame, cols, rows, dpx);
  const mapW = panelW(map);
  return { ...base, tableW: w - 2 * pad, rowH, graph: { w: w - 2 * pad, h: Math.floor(rest - map.h - frame - 2 * pad - TAB_ROW - INNER_GAP) }, map, mapW, cardW: w - gap - mapW };
}

function phone(mode: 'portrait' | 'landscape', view: ArtView, n: number, cols: number, rows: number, dpx: number): ResultsLayout {
  const margin = 4;
  const gap = 4;
  const pad = 4;
  const base = { mode, margin, gap, pad, mapW: 0 };
  if (mode === 'landscape') {
    const tabsH = 18;
    const railW = 53;
    const w = view.w - 2 * margin - railW - gap;
    const h = view.h - 2 * margin - tabsH - gap;
    const inner = h - 2 * pad;
    const listW = clamp(Math.round(w * 0.38), 96, 150);
    // Beside the card the scoreboard keeps its place, name, kills and time.
    const spare = w - gap - 172;
    const cardW = spare >= CARD_MIN ? Math.min(spare, CARD_MAX) : 0;
    return {
      ...base,
      titleH: tabsH,
      tabsH,
      footH: 0,
      railW,
      main: { w, h },
      tableW: (cardW ? w - gap - cardW : w) - 2 * pad,
      rowH: clamp(Math.floor((inner - TABLE_HEAD) / n), 15, 22),
      graph: { w: w - 2 * pad - gap - listW, h: inner },
      listW,
      listRowH: clamp(Math.floor((inner - LIST_TOP) / n), 15, 19),
      map: fitMap(w - 2 * pad - gap - 96, inner, cols, rows, dpx),
      cardW,
    };
  }
  const titleH = 22;
  const tabsH = 18;
  const footH = 29;
  const w = view.w - 2 * margin;
  const h = view.h - 2 * margin - titleH - tabsH - footH - 3 * gap;
  const inner = w - 2 * pad;
  return {
    ...base,
    titleH,
    tabsH,
    footH,
    railW: 0,
    main: { w, h },
    tableW: inner,
    rowH: clamp(Math.floor((h * 0.45 - 2 * pad - TABLE_HEAD) / n), 16, 22),
    graph: { w: inner, h: clamp(Math.round(h * 0.52), 90, 200) },
    listW: 0,
    listRowH: 19,
    // The map, its tabs and its controls all fit without scrolling; so do the names, unless the map would get too small.
    map: fitMapOver(shareListH(n, inner) + INNER_GAP, inner, Math.max(90, h - 2 * pad - TAB_ROW - MAP_FOOT - 2 * INNER_GAP), cols, rows, dpx),
    cardW: 0,
  };
}
