// The post-match screen's layout on every device (D-CLIENT-36): nothing overlaps or leaves the screen, names fit, map
// cells are whole screen pixels, and phones never have to scroll to reach the map's controls.
import { FONT_5x7, FONT_7x9, measureText } from '@fallpoint/shared/art/font';
import { describe, expect, it } from 'vitest';
import { menuScale } from '../../../game/layout';
import { METRICS, METRIC_TEXT } from '../../../game/postmatch';
import { CARD_MIN, COLUMN_GAP, INNER_GAP, LIST_TOP, MAP_FOOT, ROW_PAD, TABLE_HEAD, TAB_ROW, columnsFor, fitMap, fitName, fitTabs, fitTitle, resultsLayout, shareListH, type ResultsLayout } from '../layout';

/** CSS size and device pixel ratio. */
const DEVICES: Readonly<Record<string, [number, number, number]>> = {
  'PC 1080p': [1920, 1080, 1],
  'PC 1080p, browser chrome': [1920, 950, 1],
  'PC 720p': [1280, 720, 1],
  'PC short window': [1280, 600, 1],
  'laptop 1366': [1366, 650, 1],
  'laptop 1440': [1440, 900, 2],
  'PC 1440p': [2560, 1440, 1],
  'PC 4K': [3840, 2160, 1],
  'PC 4K at 150 %': [2560, 1440, 1.5],
  'iPad lying': [1194, 834, 2],
  'iPad mini lying': [1024, 768, 2],
  'iPad standing': [768, 1024, 2],
  'iPad Pro standing': [834, 1194, 2],
  'iPhone lying': [750, 342, 3],
  'iPhone standing': [390, 664, 3],
  'big iPhone lying': [832, 380, 3],
  'big iPhone standing': [440, 790, 3],
  'small Android lying': [640, 300, 3],
  'small Android standing': [360, 640, 3],
  'smallest iPhone standing': [320, 568, 2],
};
const GRIDS: readonly [number, number][] = [[96, 96], [128, 128], [128, 72], [72, 128]];

function each(fn: (l: ResultsLayout, view: { w: number; h: number }, players: number, name: string, dpx: number) => void): void {
  for (const [name, [w, h, dpr]] of Object.entries(DEVICES)) {
    const s = menuScale(w, h);
    const view = { w: Math.floor(w / s), h: Math.floor(h / s) };
    for (const players of [2, 4, 12]) for (const [cols, rows] of GRIDS) fn(resultsLayout({ view, players, cols, rows, dpx: s * dpr }), view, players, `${name}, ${players} players, ${cols}×${rows}`, s * dpr);
  }
}

describe('post-match layout', () => {
  it('picks everything at once on PC and tablets, a tab at a time on phones', () => {
    const mode = (name: string) => {
      const [w, h, dpr] = DEVICES[name];
      const s = menuScale(w, h);
      return resultsLayout({ view: { w: Math.floor(w / s), h: Math.floor(h / s) }, players: 4, cols: 96, rows: 96, dpx: s * dpr }).mode;
    };
    for (const n of Object.keys(DEVICES)) {
      const want = /PC|laptop|iPad.*lying/.test(n) ? 'wide' : /iPad/.test(n) ? 'tall' : /lying/.test(n) ? 'landscape' : 'portrait';
      expect(mode(n), n).toBe(want);
    }
  });

  it('fills the screen without leaving it', () => {
    each((l, view, _n, name) => {
      const rails = l.railW ? l.railW + l.gap : 0;
      expect(l.main.w + 2 * l.margin + rails, name).toBe(view.w);
      const bars = l.mode === 'landscape' ? l.titleH + l.gap : l.titleH + l.footH + 2 * l.gap + (l.tabsH ? l.tabsH + l.gap : 0);
      expect(l.main.h + 2 * l.margin + bars, name).toBe(view.h);
      expect(l.main.h, name).toBeGreaterThan(100);
    });
  });

  it('puts scoreboard, graph, card and map beside each other on wide screens', () => {
    each((l, _view, n, name) => {
      if (l.mode !== 'wide') return;
      const left = l.main.w - l.gap - l.mapW;
      expect(l.tableW + 2 * l.pad, name).toBe(left);
      expect(l.graph.w + 2 * l.pad + l.gap + l.cardW, name).toBe(left);
      expect(l.cardW, name).toBeGreaterThanOrEqual(CARD_MIN);
      expect(l.graph.w, name).toBeGreaterThanOrEqual(140);
      const table = 2 * l.pad + TABLE_HEAD + n * l.rowH;
      const graph = 2 * l.pad + TAB_ROW + INNER_GAP + l.graph.h;
      expect(table + l.gap + graph, name).toBeLessThanOrEqual(l.main.h);
      expect(l.graph.h, name).toBeGreaterThanOrEqual(60);
      expect(l.map.w + 2 * l.pad, name).toBeLessThanOrEqual(l.mapW);
      expect(2 * l.pad + TAB_ROW + 2 * INNER_GAP + MAP_FOOT + l.map.h, name).toBeLessThanOrEqual(l.main.h);
    });
  });

  it('stacks them on a standing tablet', () => {
    each((l, _view, n, name) => {
      if (l.mode !== 'tall') return;
      const table = 2 * l.pad + TABLE_HEAD + n * l.rowH;
      const graph = 2 * l.pad + TAB_ROW + INNER_GAP + l.graph.h;
      const map = 2 * l.pad + TAB_ROW + 2 * INNER_GAP + MAP_FOOT + l.map.h;
      expect(table + graph + map + 2 * l.gap, name).toBeLessThanOrEqual(l.main.h + 1);
      expect(l.mapW + l.gap + l.cardW, name).toBe(l.main.w);
      expect(l.cardW, name).toBeGreaterThanOrEqual(CARD_MIN);
      expect(l.graph.h, name).toBeGreaterThan(80);
    });
  });

  it('fits each tab on phones', () => {
    each((l, _view, n, name) => {
      if (l.mode === 'portrait') {
        expect(l.graph.w + 2 * l.pad, name).toBe(l.main.w);
        expect(2 * l.pad + TAB_ROW + 2 * INNER_GAP + MAP_FOOT + l.map.h, name).toBeLessThanOrEqual(l.main.h);
        expect(l.map.w + 2 * l.pad, name).toBeLessThanOrEqual(l.main.w);
      } else if (l.mode === 'landscape') {
        expect(l.graph.w + l.gap + l.listW + 2 * l.pad, name).toBe(l.main.w);
        expect(l.graph.h + 2 * l.pad, name).toBe(l.main.h);
        // Four players' values show without scrolling.
        if (n <= 4) expect(LIST_TOP + n * l.listRowH, name).toBeLessThanOrEqual(l.graph.h);
        expect(l.map.h + 2 * l.pad, name).toBeLessThanOrEqual(l.main.h);
        // The controls beside the map.
        expect(l.main.w - 2 * l.pad - l.gap - l.map.w, name).toBeGreaterThanOrEqual(96);
        if (l.cardW) expect(l.tableW + 2 * l.pad + l.gap + l.cardW, name).toBe(l.main.w);
      } else return;
      // Rows to tap.
      expect(Math.min(l.rowH, l.listRowH), name).toBeGreaterThanOrEqual(15);
    });
  });

  it('names everyone under the map of a phone held upright, unless that would make the map small', () => {
    let named = 0;
    each((l, _view, n, name, dpx) => {
      if (l.mode !== 'portrait') return;
      const inner = l.main.w - 2 * l.pad;
      const h = l.main.h - 2 * l.pad - TAB_ROW - MAP_FOOT - 2 * INNER_GAP;
      const [cols, rows] = [Math.round((l.map.w * dpx) / l.map.k), Math.round((l.map.h * dpx) / l.map.k)];
      const full = fitMap(inner, h, cols, rows, dpx);
      const fits = l.map.h + INNER_GAP + shareListH(n, inner) <= h;
      // Smaller only for the names, and never by much.
      if (fits) expect(l.map.h, name).toBeGreaterThanOrEqual(full.h * 0.8);
      else expect(l.map, name).toEqual(full);
      if (n === 4 && cols === 96 && !name.startsWith('smallest')) expect(fits, name).toBe(true);
      named += Number(fits);
    });
    expect(named).toBeGreaterThan(10);
  });

  it('draws map cells as whole screen pixels', () => {
    each((l, _view, _n, name, dpx) => {
      expect(Number.isInteger(l.map.k) && l.map.k >= 1, name).toBe(true);
      const cells = (l.map.w * dpx) / l.map.k;
      expect(Math.abs(cells - Math.round(cells)), name).toBeLessThan(1e-9);
    });
    expect(fitMap(10, 10, 100, 100, 2).k).toBe(1);
    expect(fitMap(100, 50, 96, 96, 2)).toEqual({ k: 1, w: 48, h: 48 });
    expect(fitMap(192, 192, 96, 96, 2)).toEqual({ k: 4, w: 192, h: 192 });
  });
});

describe('the tabs of the graph', () => {
  const names = METRICS.map((m) => METRIC_TEXT[m].tab);
  const short = METRICS.map((m) => METRIC_TEXT[m].short ?? METRIC_TEXT[m].tab);
  const fit = (w: number) => fitTabs(w, names, short);

  it('use their names where they fit, then short ones, then two rows', () => {
    expect([200, 168, 167, 140, 139, 96].map(fit)).toEqual(['names', 'names', 'short', 'short', 'rows', 'rows']);
  });

  it('fit in a row on every PC and tablet, and beside the graph on a phone lying down', () => {
    each((l, _view, _n, name) => {
      if (l.mode === 'wide' || l.mode === 'tall') expect(fit(l.graph.w), name).not.toBe('rows');
      // Two by two without padding: the longest name of each column, their edges and the gap.
      else if (l.mode === 'landscape') expect(53 + 23 + 4 + 2, name).toBeLessThanOrEqual(l.listW);
    });
  });
});

describe('names', () => {
  it('lose "(AI)" first, then letters', () => {
    expect(fitName('Halcyon (AI)', 80)).toBe('HALCYON (AI)');
    expect(fitName('Halcyon (AI)', 50)).toBe('HALCYON');
    expect(fitName('Halcyon (AI)', 36)).toBe('HALCY.');
    expect(fitName('Juno (AI)', 36)).toBe('JUNO');
    expect(fitName('Commander', 36)).toBe('COMMA.');
    expect(fitName('Ann (the best)', 28)).toBe('ANN.');
  });
});

describe('the title', () => {
  it('is as big as the room allows', () => {
    expect(fitTitle('VICTORY', 300, 20)).toMatchObject({ font: 'header', mul: 2 });
    expect(fitTitle('VICTORY', 100, 22)).toMatchObject({ font: 'header', mul: 1, h: FONT_7x9.cellH });
    expect(fitTitle('VICTORY', 300, 12)).toMatchObject({ font: 'header', mul: 1 });
    expect(fitTitle('HALCYON (AI) WINS', 70, 22)).toMatchObject({ text: 'HALCYON\n(AI) WINS', font: 'header', mul: 1 });
    // No room for the rest: cut after the last line that fits.
    expect(fitTitle('HALCYON AND MARROW WIN', 45, 16).text).toMatch(/^HALCYON\nAND M.*\.$/);
  });

  it('fits its place on every device, whoever won', () => {
    const titles = ['VICTORY', 'MATCH OVER', 'HALCYON (AI) WINS', 'WWWWWWWWWWWWWWWW WINS', 'MMMMMMMMMMMMMMMM & WWWWWWWWWWWWWWWW WIN'];
    each((l, _view, _n, name) => {
      // The room PostMatch.tsx leaves beside the tabs, the place and the length of the match.
      const w = l.mode === 'landscape' ? l.main.w - 136 : l.mode === 'portrait' ? l.main.w - 6 * 8 - 8 : l.main.w - 24 - 6 * 29 - 10;
      for (const t of titles) {
        const f = fitTitle(t, w, l.titleH);
        const font = f.font === 'header' ? FONT_7x9 : FONT_5x7;
        const size = measureText(f.text, font);
        expect(size.w * f.mul, `${name}: ${t}`).toBeLessThanOrEqual(w);
        expect(f.h, `${name}: ${t}`).toBe(size.h * f.mul);
        expect(f.h, `${name}: ${t}`).toBeLessThanOrEqual(l.titleH);
      }
    });
  });
});

describe('scoreboard columns', () => {
  const ids = (w: number, o = { teams: false, metric: false }) => columnsFor(w, o).map((c) => c.id);

  it('always has place, name, kills and time, in order, within the table', () => {
    each((l, _view, _n, name) => {
      for (const teams of [false, true]) {
        const wide = l.mode === 'wide' || l.mode === 'tall';
        const cols = columnsFor(l.tableW, { teams: teams && wide, metric: wide });
        const total = cols.reduce((n, c) => n + c.w, 0) + (cols.length - 1) * COLUMN_GAP + 2 * ROW_PAD;
        expect(total, name).toBeLessThanOrEqual(l.tableW);
        const got = cols.map((c) => c.id);
        expect(got.filter((c) => ['place', 'name', 'kills', 'time'].includes(c)), name).toEqual(['place', 'name', 'kills', 'time']);
        expect(got.includes('metric'), name).toBe(wide);
        // The name takes what is left.
        expect(total, name).toBe(l.tableW);
      }
    });
  });

  it('adds the rest as long as full names still fit', () => {
    expect(ids(190)).toEqual(['place', 'name', 'kills', 'time']);
    expect(ids(414, { teams: false, metric: true })).toEqual(['place', 'name', 'kills', 'lost', 'razed', 'damage', 'earned', 'time', 'metric']);
    expect(ids(900, { teams: true, metric: true })).toEqual(['place', 'name', 'team', 'kills', 'lost', 'razed', 'damage', 'earned', 'apm', 'time', 'metric']);
    for (let w = 220; w < 700; w += 7) {
      const cols = columnsFor(w, { teams: false, metric: false });
      if (cols.length > 4) expect(cols[1].w).toBeGreaterThanOrEqual(105);
    }
  });
});
