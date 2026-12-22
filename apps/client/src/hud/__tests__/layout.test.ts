// Pure HUD layout math (§18.2–§18.4, §19.1 rule 5 integer scaling): canvas + hudScale per screen size,
// rect budgets per layout (desktop / tablet / phone, left-handed), cameo grid cells and scrolling.
import { describe, expect, it } from 'vitest';
import { computeHudScale, defaultZoom, hudScaleFor, phoneHudScale, PHONE_MIN_SHORT } from '../../game/layout';
import type { Layout } from '../../game/settings';
import {
  CAMEO_H,
  CAMEO_W,
  FEED_LINE_H,
  FEED_MIN_W,
  PHONE_BTN,
  SIDEBAR_W,
  STATUS_W,
  cellAt,
  cellRect,
  clampScroll,
  computeLayout,
  contains,
  feedAnchors,
  gridRect,
  gridRows,
  hudCanvas,
  mapViewWidth,
  maxScroll,
  mirrorRect,
  orbitArea,
  orbitFit,
  orbitLayout,
  overlaps,
  phoneCommandRect,
  rowRects,
  selectionLayout,
  selectionPanelSize,
  staticRects,
  toHud,
  viewFocus,
  type DesktopLayout,
  type GridSpec,
  type HudLayout,
  type PhoneLayout,
  type Rect,
} from '../layout';
import { statusHeight } from '../status';

const SIZES: [string, number, number][] = [
  ['1280x720', 1280, 720],
  ['1920x1080', 1920, 1080],
  ['2560x1440', 2560, 1440],
  ['iPad 2732x2048', 2732, 2048],
  ['phone 2556x1179', 2556, 1179],
];

function layoutFor(w: number, h: number, layout: Layout, leftHanded = false): HudLayout {
  return computeLayout({ screenW: w, screenH: h, hudScale: computeHudScale(w, h), layout, leftHanded });
}

function inside(outer: Rect, r: Rect): boolean {
  return r.x >= outer.x && r.y >= outer.y && r.x + r.w <= outer.x + outer.w && r.y + r.h <= outer.y + outer.h;
}

function canvasRect(l: HudLayout): Rect {
  return { x: 0, y: 0, w: l.canvas.W, h: l.canvas.H };
}

function expectNoOverlaps(rects: Rect[], label: string): void {
  for (let i = 0; i < rects.length; i++) {
    for (let k = i + 1; k < rects.length; k++) {
      if (overlaps(rects[i], rects[k])) throw new Error(`${label}: rect ${i} ${JSON.stringify(rects[i])} overlaps ${k} ${JSON.stringify(rects[k])}`);
    }
  }
}

function expectInteger(rects: Rect[]): void {
  for (const r of rects) for (const v of [r.x, r.y, r.w, r.h]) expect(Number.isInteger(v)).toBe(true);
}

describe('HUD canvas and integer hudScale', () => {
  it.each([
    [1280, 720, 2, 640, 360],
    [1920, 1080, 3, 640, 360],
    [2560, 1440, 4, 640, 360],
    [2732, 2048, 4, 683, 512],
    [2556, 1179, 3, 852, 393],
  ])('%i x %i → scale %i, %i x %i HUD px', (w, h, s, W, H) => {
    const scale = computeHudScale(w, h);
    expect(scale).toBe(s);
    const c = hudCanvas(w, h, scale);
    expect(c).toMatchObject({ W, H, scale: s, oy: 0 });
    // Right-aligned: the sidebar is flush with the right edge; the slack (< scale px) is on the left.
    expect(c.ox).toBe(w - W * s);
    expect(c.ox).toBeGreaterThanOrEqual(0);
    expect(c.ox).toBeLessThan(s);
  });

  it('maps physical px to HUD px through the canvas', () => {
    const c = hudCanvas(1281, 720, 2); // 1 px of slack on the left
    expect(c.ox).toBe(1);
    expect(toHud(c, 1, 0)).toEqual({ x: 0, y: 0 });
    expect(toHud(c, 1281, 720)).toEqual({ x: 640, y: 360 });
    expect(toHud(c, 21, 10)).toEqual({ x: 10, y: 5 });
  });
});

describe('desktop / tablet layout', () => {
  for (const [name, w, h] of SIZES) {
    for (const kind of ['desktop', 'tablet'] as const) {
      it(`${kind} at ${name}: sidebar column, panels inside the canvas, no overlaps`, () => {
        const l = layoutFor(w, h, kind) as DesktopLayout;
        expect(l.kind).toBe(kind);
        const C = canvasRect(l);
        const sb = l.sidebar;
        expect(sb.rect).toEqual({ x: l.canvas.W - SIDEBAR_W, y: 0, w: SIDEBAR_W, h: l.canvas.H });
        const parts = [sb.radar, sb.credits, sb.materials, sb.more, sb.power, ...sb.buttons, ...sb.tabs, gridRect(sb.grid), sb.scrollUp, sb.scrollDown];
        for (const p of parts) expect(inside(sb.rect, p)).toBe(true);
        expectInteger(parts);
        expectNoOverlaps(parts, `${kind} ${name} sidebar`);
        expect(sb.tabs).toHaveLength(8);
        expect(sb.grid.cols).toBe(2);
        expect(sb.grid.cellW).toBe(CAMEO_W);
        expect(sb.grid.cellH).toBe(CAMEO_H);
        expect(sb.grid.rows).toBeGreaterThanOrEqual(4);
        expect(sb.radar.h).toBeGreaterThanOrEqual(64);
        // Game-view furniture stays left of the sidebar and inside the canvas.
        const view = l.view;
        expect(view.w).toBe(l.canvas.W - SIDEBAR_W);
        const furniture = [l.selection, ...l.groups, ...l.cmdr, ...l.relics, l.controls.pause, ...l.controls.speeds, l.controls.menu];
        for (const r of furniture) {
          expect(inside(view, r)).toBe(true);
          expect(inside(C, r)).toBe(true);
        }
        expectNoOverlaps(furniture, `${kind} ${name} furniture`);
        expectNoOverlaps(staticRects(l), `${kind} ${name} static`);
        // Control groups sit right above the selection panel; tablet targets are bigger.
        for (const g of l.groups) expect(g.y + g.h).toBeLessThanOrEqual(l.selection.y);
        expect(l.groups[0].w).toBe(kind === 'tablet' ? 20 : 14);
        expect(l.sel.touchRow.length).toBe(kind === 'tablet' ? 3 : 0);
      });
    }
  }

  it('gives taller screens more cameo rows and a bigger radar (iPad vs 640x360)', () => {
    const small = layoutFor(1280, 720, 'desktop') as DesktopLayout;
    const ipad = layoutFor(2732, 2048, 'tablet') as DesktopLayout;
    expect(small.sidebar.grid.rows).toBe(4);
    expect(ipad.sidebar.grid.rows).toBeGreaterThan(small.sidebar.grid.rows);
    expect(ipad.sidebar.radar.h).toBeGreaterThanOrEqual(small.sidebar.radar.h);
  });
});

describe('selection panel layout', () => {
  for (const touch of [false, true]) {
    it(`keeps every rect inside the panel (touch=${touch})`, () => {
      const s = selectionLayout(touch);
      const size = selectionPanelSize(touch);
      const panel = { x: 0, y: 0, w: size.w, h: size.h };
      const rects = [s.portrait, s.hpBar, ...s.stances, ...s.abilities, ...s.orders, s.unload, s.toggleRow, ...s.touchRow, gridRect(s.group), gridRect(s.queue)];
      for (const r of rects) expect(inside(panel, r)).toBe(true);
      expectNoOverlaps([s.portrait, ...s.stances, ...s.abilities, ...s.orders, s.unload, ...s.touchRow], 'command card');
      expect(s.unload.w).toBeGreaterThanOrEqual(40);
      expect(s.abilities).toHaveLength(3);
      expect(s.orders).toHaveLength(4);
      expect(s.stances).toHaveLength(4);
    });
  }
});

describe('phone layout', () => {
  for (const [name, w, h] of SIZES) {
    for (const lh of [false, true]) {
      it(`${name}${lh ? ' left-handed' : ''}: everything inside, no overlaps`, () => {
        const l = layoutFor(w, h, 'phone', lh) as PhoneLayout;
        expect(l.kind).toBe('phone');
        expect(l.mirrored).toBe(lh);
        const C = canvasRect(l);
        const all = [...staticRects(l), l.clusters.lock, l.command, l.relicMenu, l.fullMap, ...l.cats, gridRect(l.grid), l.info, l.scrollUp, l.scrollDown, l.controls.pause, ...l.controls.speeds];
        for (const r of all) expect(inside(C, r)).toBe(true);
        expectInteger(all);
        expectNoOverlaps(staticRects(l), `phone ${name}`);
        // Clusters, cash and power stay clear of the build panel and the compact command card.
        const left = [...Object.values(l.clusters), l.cash, l.power];
        for (const r of left) {
          expect(overlaps(r, l.buildPanel)).toBe(false);
          expect(overlaps(r, l.command)).toBe(false);
        }
        expect(overlaps(l.command, l.buildPanel)).toBe(false);
        // Build panel: 4x3 cameo grid + 8 categories, all inside the panel.
        expect(l.grid).toMatchObject({ cols: 4, rows: 3, cellW: CAMEO_W, cellH: CAMEO_H });
        for (const r of [gridRect(l.grid), ...l.cats, l.info, l.scrollUp, l.scrollDown]) expect(inside(l.buildPanel, r)).toBe(true);
        expect(l.cats).toHaveLength(8);
        // Bottom corner on the dominant-hand side; minimap in the opposite top corner.
        if (lh) {
          expect(l.buildPanel.x).toBe(2);
          expect(l.minimap.x).toBe(2);
        } else {
          expect(l.buildPanel.x + l.buildPanel.w).toBe(l.canvas.W - 2);
          expect(l.minimap.x + l.minimap.w).toBe(l.canvas.W - 2);
        }
        expect(l.buildPanel.y + l.buildPanel.h).toBe(l.canvas.H - 2);
      });
    }
  }

  it('mirrors every rect for left-handed mode', () => {
    const a = layoutFor(2556, 1179, 'phone', false) as PhoneLayout;
    const b = layoutFor(2556, 1179, 'phone', true) as PhoneLayout;
    const W = a.canvas.W;
    for (const k of ['buildPanel', 'minimap', 'menu', 'relic', 'cash', 'power', 'command'] as const) expect(b[k]).toEqual(mirrorRect(a[k], W));
    for (const k of Object.keys(a.clusters) as (keyof PhoneLayout['clusters'])[]) expect(b.clusters[k]).toEqual(mirrorRect(a.clusters[k], W));
    expect(gridRect(b.grid)).toEqual(mirrorRect(gridRect(a.grid), W));
  });

  it('uses thumb-sized cluster buttons (>= 28 HUD px = 28 CSS px at hudScale 3 / dpr 3)', () => {
    const l = layoutFor(2556, 1179, 'phone') as PhoneLayout;
    for (const r of Object.values(l.clusters)) expect(Math.min(r.w, r.h)).toBeGreaterThanOrEqual(28);
  });
});

/** Real phones: physical px (CSS viewport × dpr) and dpr, portrait and landscape. */
const PHONES: [string, number, number, number][] = [
  ['iPhone 13 portrait', 1170, 1992, 3],
  ['iPhone 13 landscape', 2250, 1026, 3],
  ['iPhone 15 Pro Max landscape', 2796, 1290, 3],
  ['Pixel 7 portrait', 1082, 2202, 2.625],
  ['Galaxy S8 portrait', 1080, 2220, 3],
  ['iPhone SE portrait', 640, 1136, 2],
  ['iPhone SE landscape', 1136, 640, 2],
  ['small Android 1x', 360, 640, 1],
];

describe('phone HUD scale (D-CLIENT-25)', () => {
  it('is about 1.7 CSS px per HUD px, keeping the short side >= PHONE_MIN_SHORT HUD px', () => {
    expect(phoneHudScale(1170, 2532, 3)).toBe(5);
    expect(phoneHudScale(1082, 2202, 2.625)).toBe(4);
    expect(phoneHudScale(640, 1136, 2)).toBe(3);
    expect(phoneHudScale(2250, 1026, 3)).toBe(5);
    // A 3x landscape phone 320 CSS px tall: 5 would leave 192 HUD px, so 4.
    expect(phoneHudScale(2000, 960, 3)).toBe(4);
    expect(phoneHudScale(360, 640, 1)).toBe(1);
    // The Settings step moves it, still clamped.
    expect(phoneHudScale(1170, 2532, 3, -1)).toBe(4);
    expect(phoneHudScale(1170, 2532, 3, 1)).toBe(5);
    for (const [, w, h, dpr] of PHONES) {
      const s = phoneHudScale(w, h, dpr);
      expect(s === 1 || Math.min(w, h) / s >= PHONE_MIN_SHORT).toBe(true);
    }
  });

  it('is at least the §18.1 scale on phones and leaves desktops and tablets alone', () => {
    for (const [, w, h, dpr] of PHONES) expect(hudScaleFor('phone', w, h, dpr)).toBeGreaterThanOrEqual(computeHudScale(w, h));
    expect(hudScaleFor('desktop', 1920, 1080, 1)).toBe(computeHudScale(1920, 1080));
    expect(hudScaleFor('tablet', 2732, 2048, 2)).toBe(computeHudScale(2732, 2048));
  });

  it('zooms phones in one step below their HUD scale', () => {
    expect(defaultZoom(1170, 1992, 'phone', 3)).toBe(4);
    expect(defaultZoom(1136, 640, 'phone', 2)).toBe(2);
    expect(defaultZoom(360, 640, 'phone', 1)).toBe(1);
    expect(defaultZoom(1920, 1080)).toBe(3);
  });
});

describe('phone layout at real phone sizes', () => {
  for (const [name, w, h, dpr] of PHONES) {
    for (const lh of [false, true]) {
      it(`${name}${lh ? ' left-handed' : ''}: everything inside, no overlaps, thumb-sized`, () => {
        const hudScale = hudScaleFor('phone', w, h, dpr);
        const l = computeLayout({ screenW: w, screenH: h, hudScale, layout: 'phone', leftHanded: lh }) as PhoneLayout;
        const C = canvasRect(l);
        const all = [...staticRects(l), l.clusters.lock, l.command, l.relicMenu, l.fullMap, ...l.cats, gridRect(l.grid), l.info, l.scrollUp, l.scrollDown, l.controls.pause, ...l.controls.speeds];
        for (const r of all) expect(inside(C, r)).toBe(true);
        expectInteger(all);
        expectNoOverlaps(staticRects(l), `phone ${name}`);
        const left = [...Object.values(l.clusters), l.cash, l.power];
        expectNoOverlaps(left, `phone ${name} clusters`);
        for (const r of left) {
          expect(overlaps(r, l.buildPanel)).toBe(false);
          expect(overlaps(r, l.command)).toBe(false);
          expect(overlaps(r, l.minimap)).toBe(false);
        }
        expect(overlaps(l.command, l.buildPanel)).toBe(false);
        for (const r of [l.controls.pause, ...l.controls.speeds, l.menu, l.relic]) {
          expect(overlaps(r, l.minimap)).toBe(false);
          expect(overlaps(r, l.buildPanel)).toBe(false);
        }
        // 2..4 cameo columns and 2..3 rows, all inside the build panel.
        expect(l.grid.cols).toBeGreaterThanOrEqual(2);
        expect(l.grid.cols).toBeLessThanOrEqual(4);
        expect(l.grid.rows).toBeGreaterThanOrEqual(2);
        expect(l.grid.rows).toBeLessThanOrEqual(3);
        for (const r of [gridRect(l.grid), ...l.cats, l.info, l.scrollUp, l.scrollDown]) expect(inside(l.buildPanel, r)).toBe(true);
        // Cluster buttons are 40+ CSS px, near Apple's 44 pt tap target, wherever the screen has the pixels for it
        // (§18.1 on physical px gave 9-19 CSS px).
        const css = (28 * hudScale) / dpr;
        if (hudScale >= 2) expect(css).toBeGreaterThanOrEqual(40);
        for (const r of Object.values(l.clusters)) expect(Math.min(r.w, r.h)).toBeGreaterThanOrEqual(28);
        // The structure card's area (D-CLIENT-30): down to the command card's bottom from its anchored edge, under the
        // top row's text, clear of MENU / RELIC / the clock controls, the minimap and the build panel.
        const a = l.cardArea;
        const c = l.command;
        expect(inside(C, a)).toBe(true);
        expectInteger([a]);
        expect(a.y + a.h).toBe(c.y + c.h);
        expect(lh ? a.x + a.w : a.x).toBe(lh ? c.x + c.w : c.x);
        expect(a.w).toBeGreaterThanOrEqual(c.w);
        expect(a.y).toBeGreaterThanOrEqual(l.topText.y + l.topLines * 9);
        for (const r of [l.menu, l.relic, l.minimap, l.buildPanel, l.controls.pause, ...l.controls.speeds]) expect(overlaps(a, r)).toBe(false);
        // A transport's sixth command button (Unload) widens the card within that area rather than squeezing all six.
        const six = phoneCommandRect(l, 6);
        expect(inside(a, six)).toBe(true);
        expect(phoneCommandRect(l, 5)).toEqual(c);
        const widest = (r: Rect, n: number) => Math.min(...rowRects(r.x + 3, r.y + 3, r.w - 6, r.h - 6, n, 2).map((b) => b.w));
        expect(widest(six, 6)).toBeGreaterThanOrEqual(Math.min(widest(c, 5), PHONE_BTN - 4));
      });
    }
  }
});

/** Every in-match layout: desktop and tablet on every size, every phone in both hands. */
const ALL: [string, () => DesktopLayout | PhoneLayout][] = [
  ...SIZES.flatMap(([name, w, h]) => (['desktop', 'tablet'] as const).map((k): [string, () => DesktopLayout] => [`${k} ${name}`, () => layoutFor(w, h, k) as DesktopLayout])),
  ...PHONES.flatMap(([name, w, h, dpr]) =>
    [false, true].map((lh): [string, () => PhoneLayout] => [
      `${name}${lh ? ' left-handed' : ''}`,
      () => computeLayout({ screenW: w, screenH: h, hudScale: hudScaleFor('phone', w, h, dpr), layout: 'phone', leftHanded: lh }) as PhoneLayout,
    ]),
  ),
];

describe('view focus (D-CLIENT-34)', () => {
  for (const [name, make] of ALL) {
    it(`${name}: the camera's point has open map all around it, and banners keep off it`, () => {
      const l = make();
      const { x, y } = l.focus;
      const a = l.clearArea;
      // Room for the ship and its shadow, wherever the camera goes: no button or panel within 20 HUD px.
      const ship: Rect = { x: x - 20, y: y - 20, w: 40, h: 40 };
      expect(inside(a, ship)).toBe(true);
      for (const r of staticRects(l)) expect(overlaps(ship, r)).toBe(false);
      if (l.kind === 'phone') {
        expect(x).toBe(Math.floor(l.canvas.W / 2));
        expect(Math.abs(a.y + a.h / 2 - y)).toBeLessThanOrEqual(0.5);
      } else {
        expect(Math.abs(l.view.x + l.view.w / 2 - x)).toBeLessThanOrEqual(0.5);
        expect(y).toBe(Math.floor(l.canvas.H / 2));
      }
      // A banner's two lines (22 px): clear of the ship itself, of the status strip's first row and of the panels.
      const banner: Rect = { x: l.banner.cx - 60, y: l.banner.y, w: 120, h: 22 };
      expect(overlaps(banner, { x: x - 8, y: y - 8, w: 16, h: 16 })).toBe(false);
      expect(overlaps(banner, { x: l.status.x, y: l.status.y, w: l.status.w, h: statusHeight(1) })).toBe(false);
      for (const r of staticRects(l)) expect(overlaps(banner, r)).toBe(false);
    });
  }

  it('comes out in whole screen px, and the map ends at the sidebar', () => {
    const o = { screenW: 1921, screenH: 1081, hudScale: 3, layout: 'desktop' as const, leftHanded: false };
    const l = computeLayout(o) as DesktopLayout;
    expect(viewFocus(o)).toEqual({ x: l.canvas.ox + l.focus.x * 3, y: l.canvas.oy + l.focus.y * 3 });
    expect(mapViewWidth(1921, 3, 'desktop')).toBe(l.canvas.ox + l.view.w * 3);
    expect(mapViewWidth(1921, 3, 'tablet')).toBe(1921 - SIDEBAR_W * 3);
    expect(mapViewWidth(1170, 5, 'phone')).toBe(1170);
  });
});

describe('status strip and Exile arrow anchors (D-CLIENT-33)', () => {
  for (const [name, make] of ALL) {
    it(`${name}: a strip of one or two rows covers nothing, and the arrow has room`, () => {
      const l = make();
      const C = canvasRect(l);
      const s = l.status;
      expect(s.w).toBeGreaterThanOrEqual(Math.min(STATUS_W, C.w - 4));
      for (const n of [1, 2]) {
        const strip = { x: s.x, y: s.y, w: s.w, h: statusHeight(n) };
        expect(inside(C, strip)).toBe(true);
        for (const r of staticRects(l)) expect(overlaps(strip, r)).toBe(false);
      }
      const a = l.clearArea;
      expect(inside(C, a)).toBe(true);
      expect(Math.min(a.w, a.h)).toBeGreaterThanOrEqual(48);
      for (const r of staticRects(l)) expect(overlaps(a, r)).toBe(false);
    });

    it(`${name}: strip, alerts, feed and chat never overlap, whatever is on screen`, () => {
      const l = make();
      const C = canvasRect(l);
      const phone = l.kind === 'phone';
      const portrait = phone && l.canvas.H > l.canvas.W;
      const pitch = l.alerts.itemH + 1;
      // Nothing on screen: the layout's own places.
      const idle = feedAnchors(l, { strip: 0, alerts: 0, feed: 0 });
      expect([idle.alerts, idle.chat]).toEqual([l.alerts, l.chat]);
      expect([idle.feed.x, idle.feed.y]).toEqual([l.feed.x, l.feed.y]);
      for (const rows of [0, 1, 2]) {
        for (const alerts of [0, 1, 3]) {
          for (const feed of [0, 1, l.feed.maxLines]) {
            const strip = statusHeight(rows);
            const p = feedAnchors(l, { strip, alerts, feed });
            const at = `${rows} rows, ${alerts} alerts, ${feed} feed lines`;
            const shown = Math.min(alerts, p.alerts.maxItems);
            const boxes: Rect[] = [];
            if (rows) boxes.push({ x: l.status.x, y: l.status.y, w: l.status.w, h: strip });
            if (shown) boxes.push({ x: p.alerts.x, y: p.alerts.y, w: p.alerts.w, h: shown * pitch - 1 });
            if (feed) boxes.push({ x: p.feed.align === 'right' ? p.feed.x - p.feed.w! : p.feed.x, y: p.feed.y, w: p.feed.w!, h: feed * FEED_LINE_H - 2 });
            for (let a = 0; a < boxes.length; a++) {
              expect(inside(C, boxes[a]), at).toBe(true);
              for (let b = a + 1; b < boxes.length; b++) expect(overlaps(boxes[a], boxes[b]), at).toBe(false);
            }
            expect(p.feed.w!, at).toBeGreaterThanOrEqual(FEED_MIN_W);
            expect(p.alerts.maxItems, at).toBeGreaterThanOrEqual(portrait ? 2 : 1);
            // The chat's lines (oldest on top) stay under all of them on phones, and don't move while they fit.
            if (phone) {
              const top = p.chat.y - (p.chat.maxLines - 1) * FEED_LINE_H;
              const above = portrait ? boxes : boxes.slice(0, (rows ? 1 : 0) + (shown ? 1 : 0));
              for (const b of above) expect(top, at).toBeGreaterThanOrEqual(b.y + b.h);
              expect(p.chat.maxLines, at).toBeGreaterThanOrEqual(1);
              if (!rows && !(portrait && feed)) expect(p.chat, at).toEqual(l.chat);
            } else {
              expect(p.chat, at).toEqual(l.chat);
              expect(p.alerts.maxItems, at).toBe(l.alerts.maxItems);
              expect(p.feed.y, at).toBe(l.feed.y);
            }
          }
        }
      }
    });
  }

  it('on phones portrait keeps two alerts under one or two rows, landscape one', () => {
    for (const [name, w, h, dpr] of PHONES) {
      const l = computeLayout({ screenW: w, screenH: h, hudScale: hudScaleFor('phone', w, h, dpr), layout: 'phone', leftHanded: false }) as PhoneLayout;
      const at = (n: number) => feedAnchors(l, { strip: statusHeight(n), alerts: 0, feed: 0 });
      expect([1, 2].map((n) => at(n).alerts.maxItems), name).toEqual(h > w ? [2, 2] : [1, 1]);
      // With one row the newest chat line still ends above the command card.
      if (h > w) expect(at(1).chat.y + 7, name).toBeLessThanOrEqual(l.command.y);
    }
  });
});

describe('Orbital View layout (§4.1)', () => {
  const SCREENS: [string, number, number, number, Layout][] = [
    ['desktop 1280x720', 1280, 720, 1, 'desktop'],
    ['desktop 1920x1080', 1920, 1080, 1, 'desktop'],
    ['desktop 1024x1280 (tall window)', 1024, 1280, 1, 'desktop'],
    ['iPad landscape', 2732, 2048, 2, 'tablet'],
    ['iPad portrait', 2048, 2732, 2, 'tablet'],
    ...PHONES.map(([name, w, h, dpr]): [string, number, number, number, Layout] => [name, w, h, dpr, 'phone']),
  ];
  for (const [name, w, h, dpr, layout] of SCREENS) {
    it(`${name}: panel, buttons and map inside the canvas, no overlaps, map centred at an integer scale`, () => {
      const hudScale = hudScaleFor(layout, w, h, dpr);
      const touch = layout !== 'desktop';
      const l = orbitLayout(hudCanvas(w, h, hudScale), touch);
      const C: Rect = { x: 0, y: 0, w: l.canvas.W, h: l.canvas.H };
      const controls = [l.controls.pause, ...l.controls.speeds, l.controls.menu];
      const rects = [l.panel, l.map, l.random, l.lock, ...controls];
      for (const r of rects) expect(inside(C, r)).toBe(true);
      expectInteger(rects);
      expect(overlaps(l.map, l.panel)).toBe(false);
      for (const r of [l.random, l.lock]) expect(inside(l.panel, r)).toBe(true);
      expectNoOverlaps([l.random, l.lock, ...controls], `orbit ${name}`);
      for (const r of controls) expect(overlaps(r, l.map)).toBe(false);
      // Wide canvases put the panel beside the map, tall ones under it.
      expect(l.side).toBe(l.canvas.W > l.canvas.H);
      // Text rows stay inside the panel.
      expect(l.title.y).toBeGreaterThanOrEqual(l.panel.y);
      expect(l.legend.y + l.legend.lines * 9).toBeLessThanOrEqual(l.panel.y + l.panel.h);
      expect(l.hint.y + Math.max(0, l.hint.lines * 9 - 2)).toBeLessThanOrEqual(l.side ? l.controls.pause.y : l.panel.y + l.panel.h);
      expect(l.hint.lines).toBeGreaterThanOrEqual(1);
      // Thumb-sized buttons on touch screens (36+ CSS px where the screen has the pixels).
      if (touch && hudScale >= 2) expect((l.lock.h * hudScale) / dpr).toBeGreaterThanOrEqual(36);

      // The fitted map: an integer tile size, the whole 96×96 map inside the free area, centred in it.
      const area = orbitArea(w, h, hudScale, touch);
      const f = orbitFit(area, w, h, 96, 96);
      expect(Number.isInteger(f.k)).toBe(true);
      expect(f.k).toBeGreaterThanOrEqual(2);
      const originX = Math.floor(w / 2) - Math.round((f.camX * f.k) / 16);
      const originY = Math.floor(h / 2) - Math.round((f.camY * f.k) / 16);
      const map: Rect = { x: originX, y: originY, w: 96 * f.k, h: 96 * f.k };
      if (Math.min(area.w, area.h) >= 192) {
        expect(inside(area, map)).toBe(true);
        expect(Math.abs(map.x - area.x - (area.x + area.w - map.x - map.w))).toBeLessThanOrEqual(1);
        expect(Math.abs(map.y - area.y - (area.y + area.h - map.y - map.h))).toBeLessThanOrEqual(1);
        // As big as fits: one more pixel per tile would not.
        expect(96 * (f.k + 1) > Math.min(area.w, area.h)).toBe(true);
      }
    });
  }

  it('the map area is the layout map rect in physical px', () => {
    const c = hudCanvas(1280, 720, 2);
    const l = orbitLayout(c, false);
    expect(orbitArea(1280, 720, 2, false)).toEqual({ x: c.ox + l.map.x * 2, y: l.map.y * 2, w: l.map.w * 2, h: l.map.h * 2 });
  });
});

describe('cameo grid math', () => {
  const g: GridSpec = { x: 10, y: 20, cols: 2, rows: 4, cellW: 56, cellH: 40, gap: 2 };

  it('counts rows and clamps scrolling', () => {
    expect(gridRows(0, 2)).toBe(0);
    expect(gridRows(7, 2)).toBe(4);
    expect(maxScroll(7, 2, 4)).toBe(0);
    expect(maxScroll(13, 2, 4)).toBe(3);
    expect(clampScroll(-2, 13, 2, 4)).toBe(0);
    expect(clampScroll(9, 13, 2, 4)).toBe(3);
    expect(clampScroll(2, 13, 2, 4)).toBe(2);
  });

  it('places cells with gaps and hides rows scrolled out', () => {
    expect(cellRect(g, 0, 0)).toEqual({ x: 10, y: 20, w: 56, h: 40 });
    expect(cellRect(g, 3, 0)).toEqual({ x: 68, y: 62, w: 56, h: 40 });
    expect(cellRect(g, 1, 1)).toBeNull(); // row 0 scrolled out
    expect(cellRect(g, 2, 1)).toEqual({ x: 10, y: 20, w: 56, h: 40 });
    expect(cellRect(g, 8, 0)).toBeNull(); // row 4 below the visible 4
    expect(gridRect(g)).toEqual({ x: 10, y: 20, w: 114, h: 166 });
  });

  it('hit-tests cells (gaps and empty cells miss)', () => {
    expect(cellAt(g, 10, 20, 0, 5)).toBe(0);
    expect(cellAt(g, 68, 30, 0, 5)).toBe(1);
    expect(cellAt(g, 67, 30, 0, 5)).toBe(-1); // gap column
    expect(cellAt(g, 20, 63, 0, 5)).toBe(2);
    expect(cellAt(g, 70, 63, 0, 3)).toBe(-1); // cell 3 doesn't exist
    expect(cellAt(g, 20, 30, 1, 5)).toBe(2); // scrolled one row
    expect(cellAt(g, 9, 30, 0, 5)).toBe(-1);
  });

  it('contains / overlaps / mirror helpers', () => {
    const r = { x: 2, y: 3, w: 4, h: 5 };
    expect(contains(r, 2, 3)).toBe(true);
    expect(contains(r, 6, 3)).toBe(false);
    expect(overlaps(r, { x: 6, y: 3, w: 2, h: 2 })).toBe(false);
    expect(overlaps(r, { x: 5, y: 7, w: 2, h: 2 })).toBe(true);
    expect(mirrorRect(r, 100)).toEqual({ x: 94, y: 3, w: 4, h: 5 });
  });
});
