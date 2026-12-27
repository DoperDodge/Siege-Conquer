// Pure HUD layout math (§18.2–§18.4, §19.1 rule 5 integer scaling): canvas + hudScale per screen size,
// rect budgets per layout (desktop / tablet / phone, left-handed), cameo grid cells and scrolling.
import { describe, expect, it } from 'vitest';
import { computeHudScale, defaultZoom, hudScaleFor, NO_INSETS, phoneHudScale, PHONE_MIN_SHORT, screenHudScale, TABLET_MIN_SHORT, usableSize, type Insets } from '../../game/layout';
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
  mapView,
  mapViewWidth,
  maxScroll,
  mirrorRect,
  orbitArea,
  orbitFit,
  orbitLayout,
  overlaps,
  phoneClockRect,
  phoneCommandRect,
  phoneCountAt,
  phoneLayout,
  relicMenu,
  rowRects,
  selectionLayout,
  selectionPanelSize,
  spectateLayout,
  staticRects,
  toEdge,
  toHud,
  viewFocus,
  type DesktopLayout,
  type GridSpec,
  type HudLayout,
  type LayoutOptions,
  type PhoneLayout,
  type Rect,
} from '../layout';
import { pickPlan } from '../actions';
import { letterboxEdges } from '../letterbox';
import { radarGeom } from '../model';
import { statusHeight } from '../status';
import { textWidth } from '../text';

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
        const furniture = [l.selection, ...l.groups, ...l.cmdr, ...l.relics, ...l.hold, l.controls.pause, ...l.controls.speeds, l.controls.menu];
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
      const rects = [s.portrait, s.hpBar, ...s.stances, s.abilities, ...s.orders, s.unload, s.toggleRow, ...s.touchRow, gridRect(s.group), gridRect(s.queue)];
      for (const r of rects) expect(inside(panel, r)).toBe(true);
      expectNoOverlaps([s.portrait, ...s.stances, s.abilities, ...s.orders, s.unload, ...s.touchRow], 'command card');
      expect(s.unload.w).toBeGreaterThanOrEqual(40);
      expect(s.orders).toHaveLength(4);
      expect(s.stances).toHaveLength(4);
    });

    it(`leaves every line of text the room it needs beside the portrait (touch=${touch})`, () => {
      const s = selectionLayout(touch);
      const line = (at: { x: number; y: number }, w = 236 - 3 - at.x, h = 7): Rect => ({ x: at.x, y: at.y, w, h });
      const name = line(s.name, s.name.w);
      expectNoOverlaps([s.portrait, name, line(s.unitInfo), line(s.status, undefined, 9), ...s.stances, s.abilities, ...s.orders, s.unload], 'a unit');
      expectNoOverlaps([s.portrait, name, line(s.info), line(s.detail), gridRect(s.queue), s.toggleRow], 'a building');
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
        const all = [...staticRects(l), l.clusters.lock, l.command, l.relicMenu, l.fullMap, l.fullClose, l.fullOpen, ...l.cats, gridRect(l.grid), l.info, l.scrollUp, l.scrollDown, l.controls.pause, ...l.controls.speeds];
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

type Phone = [name: string, w: number, h: number, dpr: number, safe: Insets];
/** The strips to keep clear (CSS px → physical px). */
const strips = (dpr: number, l: number, t: number, r: number, b: number): Insets => ({ l: Math.ceil(l * dpr), t: Math.ceil(t * dpr), r: Math.ceil(r * dpr), b: Math.ceil(b * dpr) });

/** Phones with a notch or a camera hole (D-CLIENT-37): lying down in the browser, and as home-screen apps. */
const NOTCHED: Phone[] = [
  ['iPhone 13 landscape, notch', 2532, 1026, 3, strips(3, 47, 0, 47, 13)],
  ['iPhone 13 app portrait', 1170, 2532, 3, strips(3, 0, 47, 0, 34)],
  ['iPhone 13 app landscape', 2532, 1170, 3, strips(3, 47, 0, 47, 13)],
  ['iPhone 13 mini landscape, notch', 2436, 981, 3, strips(3, 50, 0, 50, 13)],
  ['iPhone 13 mini app portrait', 1125, 2436, 3, strips(3, 0, 50, 0, 34)],
  ['iPhone 16 Pro app portrait', 1206, 2622, 3, strips(3, 0, 62, 0, 34)],
  ['iPhone 16 Pro Max landscape, notch', 2868, 1176, 3, strips(3, 62, 0, 62, 13)],
  ['Pixel 7 app landscape, camera on the left', 2402, 1082, 2.625, strips(2.625, 45, 0, 0, 0)],
  ['Pixel 7 app portrait', 1082, 2402, 2.625, strips(2.625, 0, 45, 0, 24)],
];

/** An iPhone mini lying down is too low for the scale of the others (188 HUD px): its HUD is a fifth smaller. */
const isLowMini = (name: string) => name.startsWith('iPhone 13 mini landscape');

/** Real phones: physical px (CSS viewport × dpr), dpr and strips to keep clear, portrait and landscape. */
const PHONES: Phone[] = [
  ['iPhone 13 portrait', 1170, 1992, 3, NO_INSETS],
  ['iPhone 13 landscape', 2250, 1026, 3, NO_INSETS],
  ['iPhone 15 Pro Max landscape', 2796, 1290, 3, NO_INSETS],
  ['Pixel 7 portrait', 1082, 2202, 2.625, NO_INSETS],
  ['Galaxy S8 portrait', 1080, 2220, 3, NO_INSETS],
  ['iPhone SE portrait', 640, 1136, 2, NO_INSETS],
  ['iPhone SE landscape', 1136, 640, 2, NO_INSETS],
  ['small Android 1x', 360, 640, 1, NO_INSETS],
  // A tablet's window beside another app gets the phone's HUD (D-CLIENT-50).
  ['iPad, half the screen', 1180, 1492, 2, NO_INSETS],
  ['iPad, a third of the screen', 750, 1492, 2, NO_INSETS],
  ...NOTCHED,
];

/** Tablets as the browser gives them (physical px): upright, as an app, beside another app, lying down. */
const TABLETS: Phone[] = [
  ['iPad upright', 1640, 2212, 2, NO_INSETS],
  ['iPad app upright', 1640, 2360, 2, strips(2, 0, 24, 0, 20)],
  ['iPad mini upright', 1488, 2118, 2, NO_INSETS],
  ['iPad Pro 13 upright', 2064, 2604, 2, NO_INSETS],
  ['Galaxy Tab S9 upright', 1600, 2416, 2, NO_INSETS],
  ['Galaxy Tab A8 upright', 1200, 1812, 1.5, NO_INSETS],
  ['Pixel Fold upright', 1840, 2050, 2.625, NO_INSETS],
  ['iPad beside another app', 1564, 1492, 2, NO_INSETS],
  ['iPad', 2360, 1492, 2, NO_INSETS],
  ['iPad mini', 2266, 1338, 2, NO_INSETS],
  ['Pixel Fold', 2208, 1630, 2.625, NO_INSETS],
];

const tabletAt = (w: number, h: number, dpr: number, safe: Insets): DesktopLayout =>
  computeLayout({ screenW: w, screenH: h, hudScale: screenHudScale('tablet', { w, h, dpr, safe }), layout: 'tablet', leftHanded: false, safe }) as DesktopLayout;

/** Panels and buttons that are always there. Stacked, the power shares its lower border with the cash. */
const apart = (l: PhoneLayout): Rect[] => staticRects(l).map((r) => (r === l.power && r.x === l.cash.x ? { ...r, h: r.h - 1 } : r));

const phoneAt = (w: number, h: number, dpr: number, safe: Insets, leftHanded = false, map = false): PhoneLayout =>
  computeLayout({ screenW: w, screenH: h, hudScale: screenHudScale('phone', { w, h, dpr, safe }), layout: 'phone', leftHanded, safe, map }) as PhoneLayout;

describe('tablets are as readable upright as lying down (D-CLIENT-50)', () => {
  const at = (w: number, h: number, dpr: number, step = 0) => screenHudScale('tablet', { w, h, dpr, safe: NO_INSETS }, step);

  it('about 1.5 CSS px per HUD px, as long as the short side keeps TABLET_MIN_SHORT HUD px', () => {
    // An iPad, an iPad mini, an iPad 10.2: lying down, then upright, where §18.1 alone gives 2.
    for (const [w, h] of [[2360, 1492], [2266, 1338], [2160, 1472], [1640, 2212], [1488, 2118], [1620, 2012]]) expect(at(w, h, 2), `${w}x${h}`).toBe(3);
    // A big one lying down has more than that by §18.1, and keeps it.
    expect([at(2752, 1916, 2), at(2064, 2604, 2)]).toEqual([4, 3]);
    // Smaller ones get what fits (1 before), old ones with big pixels stay.
    expect([at(1200, 1812, 1.5), at(1200, 1812, 2), at(800, 1176, 1)]).toEqual([2, 2, 1]);
    for (const [name, w, h, dpr, safe] of TABLETS) {
      const s = screenHudScale('tablet', { w, h, dpr, safe });
      const u = usableSize({ w, h, safe });
      const plain = computeHudScale(u.w, u.h);
      expect(s, name).toBeGreaterThanOrEqual(plain);
      expect(s === plain || Math.min(u.w, u.h) / s >= TABLET_MIN_SHORT, name).toBe(true);
    }
  });

  it('the Settings step makes it smaller, and bigger where that fits', () => {
    expect([at(1640, 2212, 2, -1), at(1640, 2212, 2, 1)]).toEqual([2, 3]);
    expect([at(1200, 1812, 1.5, -1), at(1200, 1812, 1.5, 1)]).toEqual([1, 2]);
    expect([at(2360, 1492, 2, -1), at(2360, 1492, 2, 1)]).toEqual([2, 4]); // as before
    expect(at(800, 1176, 1, -1)).toBe(1);
  });

  it('the world zoom goes along', () => {
    expect([defaultZoom(2360, 1492, 'tablet', 2), defaultZoom(1640, 2212, 'tablet', 2), defaultZoom(1200, 1812, 'tablet', 1.5)]).toEqual([3, 3, 2]);
  });

  it.each(TABLETS)('%s: every button has its place beside the sidebar, and the aim strip room for its text', (name, w, h, dpr, safe) => {
    const l = tabletAt(w, h, dpr, safe);
    const furniture = [l.selection, ...l.groups, ...l.cmdr, ...l.relics, l.lock!, ...l.hold, l.controls.pause, ...l.controls.speeds, l.controls.menu];
    for (const r of [...furniture, l.aim]) expect(inside(l.view, r), JSON.stringify(r)).toBe(true);
    expectInteger([...furniture, l.aim]);
    expectNoOverlaps(furniture, name);
    for (const r of furniture) {
      expect(overlaps(r, l.aim)).toBe(false);
      expect(overlaps(r, l.clearArea)).toBe(false);
    }
    // 88 px of it are ✗ and USE: two lines of 24 letters are left.
    expect(l.aim.w).toBeGreaterThanOrEqual(236);
    expect(l.clearArea.h).toBeGreaterThanOrEqual(200);
  });

  it('what the ship carries stands beside the relics, and on top of all of them where the view is too narrow', () => {
    const right = (r: Rect) => r.x + r.w;
    for (const [name, w, h] of SIZES) {
      const l = layoutFor(w, h, 'desktop') as DesktopLayout;
      expect(l.hold, name).toHaveLength(3);
      for (const r of l.hold) expect([r.y, r.w, r.h], name).toEqual([l.relics[1].y, l.relics[1].w, l.relics[1].h]);
      expect(l.hold[0].x, name).toBeGreaterThan(right(l.relics[1]));
    }
    const at = (name: string) => {
      const [, w, h, dpr, safe] = TABLETS.find((t) => t[0] === name)!;
      return tabletAt(w, h, dpr, safe);
    };
    const lying = at('iPad');
    expect([lying.hold[0].y, lying.hold[0].x > right(lying.lock!)]).toEqual([lying.lock!.y, true]);
    // Upright they stand over Q; on a small one the relics already do, so over those.
    for (const [name, under] of [['iPad upright', 'cmdr'], ['iPad mini upright', 'relics']] as const) {
      const l = at(name);
      expect(l.hold[0].x, name).toBe(l.cmdr[0].x);
      expect(l.hold[0].y + l.hold[0].h, name).toBe(l[under][0].y - 2);
    }
  });

  it('at any width of a tablet’s window nothing at the bottom lies over anything else', () => {
    for (let w = 490; w <= 900; w++) {
      const l = computeLayout({ screenW: w, screenH: 500, hudScale: 1, layout: 'tablet', leftHanded: false }) as DesktopLayout;
      const all = [l.selection, ...l.groups, ...l.cmdr, ...l.relics, l.lock!, ...l.hold, l.aim];
      for (const r of all) expect(inside(l.view, r), `${w}: ${JSON.stringify(r)}`).toBe(true);
      expectNoOverlaps(all, `${w} px wide`);
    }
  });

  it('a PC has no lock button, and its strip stays beside the panel', () => {
    for (const [, w, h] of SIZES) {
      const l = layoutFor(w, h, 'desktop') as DesktopLayout;
      expect(l.lock).toBeNull();
      expect(l.aim.x).toBeGreaterThan(l.selection.x + l.selection.w);
    }
  });

  it('where the aim strip stands over the control groups, the chat stands on it while it shows', () => {
    const load = { strip: 0, alerts: 0, feed: 0, card: 0, aim: 0 };
    const upright = tabletAt(1640, 2212, 2, NO_INSETS);
    expect(upright.aim.y + upright.aim.h).toBeLessThan(upright.groups[0].y);
    expect(feedAnchors(upright, load).chat).toEqual(upright.chat);
    const { chat } = feedAnchors(upright, { ...load, aim: 34 });
    expect(chat).toEqual({ ...upright.chat, y: chat.y });
    expect(chat.y + 7).toBeLessThan(upright.aim.y + upright.aim.h - 34);
    const lying = tabletAt(2360, 1492, 2, NO_INSETS);
    expect(feedAnchors(lying, { ...load, aim: 34 }).chat).toEqual(lying.chat);
  });
});

describe('phone HUD scale (D-CLIENT-25)', () => {
  it('is about 1.7 CSS px per HUD px, keeping the short side >= PHONE_MIN_SHORT HUD px', () => {
    expect(phoneHudScale(1170, 2532, 3)).toBe(5);
    expect(phoneHudScale(1082, 2202, 2.625)).toBe(4);
    expect(phoneHudScale(640, 1136, 2)).toBe(3);
    expect(phoneHudScale(2250, 1026, 3)).toBe(5);
    // An iPhone 13 lying down, above its home indicator: 197 HUD px.
    expect(phoneHudScale(2250, 987, 3)).toBe(5);
    // A 3x landscape phone 320 CSS px tall: 5 would leave 192 HUD px, so 4.
    expect(phoneHudScale(2000, 960, 3)).toBe(4);
    expect(phoneHudScale(360, 640, 1)).toBe(1);
    // The Settings step moves it, still clamped.
    expect(phoneHudScale(1170, 2532, 3, -1)).toBe(4);
    expect(phoneHudScale(1170, 2532, 3, 1)).toBe(5);
    for (const [, w, h, dpr, safe] of PHONES) {
      const s = screenHudScale('phone', { w, h, dpr, safe });
      const u = usableSize({ w, h, safe });
      expect(s === 1 || Math.min(u.w, u.h) / s >= PHONE_MIN_SHORT).toBe(true);
    }
  });

  it('is at least the §18.1 scale on phones and leaves desktops and a tablet lying down alone', () => {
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
  for (const [name, w, h, dpr, safe] of PHONES) {
    for (const lh of [false, true]) {
      it(`${name}${lh ? ' left-handed' : ''}: everything inside, no overlaps, thumb-sized`, () => {
        const l = phoneAt(w, h, dpr, safe, lh);
        const hudScale = l.canvas.scale;
        const C = canvasRect(l);
        const all = [...staticRects(l), l.clusters.lock, l.command, l.relicMenu, l.fullMap, l.fullClose, l.fullOpen, ...l.cats, gridRect(l.grid), l.info, l.scrollUp, l.scrollDown, l.controls.pause, ...l.controls.speeds];
        for (const r of all) expect(inside(C, r)).toBe(true);
        expectInteger(all);
        expectNoOverlaps([...apart(l), l.clusters.lock], `phone ${name}`);
        const left = [...Object.values(l.clusters), l.cash, l.power];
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
        for (const r of [gridRect(l.grid), l.info, l.scrollUp, l.scrollDown]) expect(inside(l.buildPanel, r)).toBe(true);
        // The category tabs too, or in one column that goes on above it.
        const top = l.tabsTop;
        const column = top ? { ...top, h: top.h + l.buildPanel.h } : l.buildPanel;
        for (const r of l.cats) expect(inside(column, r)).toBe(true);
        if (top) expect([top.y + top.h, lh ? top.x : top.x + top.w]).toEqual([l.buildPanel.y, lh ? l.buildPanel.x : l.buildPanel.x + l.buildPanel.w]);
        expect(Math.min(...l.cats.map((r) => r.h))).toBeGreaterThanOrEqual(16);
        // Cluster buttons are 40+ CSS px, near Apple's 44 pt tap target, wherever the screen has the pixels for it
        // (§18.1 on physical px gave 9-19 CSS px).
        const css = (28 * hudScale) / dpr;
        if (hudScale >= 2) expect(css).toBeGreaterThanOrEqual(isLowMini(name) ? 37 : 40);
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

/**
 * The most a structure card has to say, each with its state and what a press does: a turret's two settings, and a
 * crafter's two when both are selected.
 */
const SETTINGS = [
  { line: 'COOLANT OFF', short: 'OFF', brief: 'WATER: FIRES 30% FASTER' },
  { line: 'TARGET: MIXED', short: 'MIXED', brief: 'NEXT: AIR FIRST' },
  { line: 'SHUT DOWN', short: 'OFF', brief: 'STARTS AGAIN' },
  { line: 'PRIORITY: NORMAL', short: 'NORMAL', brief: 'NEXT: HIGH' },
];
/** Are the first `n` settings all on the card, each with its state uncut? */
const cardShows = (n: number, area: Rect): boolean => {
  const rows = SETTINGS.slice(0, n);
  const need = Math.max(...rows.flatMap((t) => [textWidth(t.line), textWidth(t.brief)]));
  const card = pickPlan(rows, need, area, n, textWidth('4 STRUCTURES'));
  return card.h <= area.h && card.shown === n && card.cells.every((c, i) => c.lines[0] === rows[i].line || c.lines[0] === rows[i].short);
};
/** The narrowest of a card's `n` buttons. */
const narrowest = (r: Rect, n: number) => Math.min(...rowRects(r.x + 3, r.y + 3, r.w - 6, r.h - 6, n, 2).map((b) => b.w));

/** The RELIC menu with both slots and three kinds of contraband: whole names, a finger's height, clear of what is above it. */
const menuFits = (l: PhoneLayout): boolean => {
  const { rect: m, rows } = relicMenu(l, 5);
  return (
    inside(canvasRect(l), m) &&
    ![l.menu, l.relic, l.minimap, l.close].some((r) => r && overlaps(r, m)) &&
    rows.length === 5 &&
    rows.every((r, i) => inside(m, r) && r.h >= 20 && (!i || r.y >= rows[i - 1].y + rows[i - 1].h + 2)) &&
    // The icon takes 12 px, how many there are 9 px on either side of the middle.
    rows[0].w >= Math.max(textWidth('EMERGENCY THRUSTERS') + 4, 12 + textWidth('BRIBED INFORMANT') + 2 * 9)
  );
};

/** Every canvas a phone can have. They are 16:9 or longer; lying down, a browser's bars only make that flatter. */
const sweepPhones = (upright: boolean, rules: (W: number, H: number) => string[]): string[] => {
  const bad: string[] = [];
  const [w0, w1] = upright ? [PHONE_MIN_SHORT, 275] : [362, 640];
  for (let W = w0; W <= w1; W++) {
    // Upright, a browser takes up to a sixth of the height: an iPhone SE has 250x368 left.
    const [h0, h1] = upright ? [Math.max(320, W * 1.45), 580] : [PHONE_MIN_SHORT, Math.min(290, (W * 9) / 16)];
    for (let H = Math.ceil(h0); H <= h1; H += 2) for (const r of rules(W, H)) bad.push(`${W}x${H}: ${r}`);
  }
  return bad;
};

describe('phone layout on every canvas a phone can have', () => {
  const rules = (W: number, H: number): string[] => {
    const l = phoneLayout(hudCanvas(W, H, 1), false);
    const C: Rect = { x: 0, y: 0, w: W, h: H };
    const fixed = apart(l);
    const strip = (rows: number): Rect => ({ x: l.status.x, y: l.status.y, w: l.status.w, h: statusHeight(rows) });
    const hits = (r: Rect, rs: Rect[]) => rs.some((o) => overlaps(r, o));
    const bad: string[] = [];
    const rule = (ok: boolean, name: string) => ok || bad.push(name);
    rule([...fixed, l.command, l.cardArea, l.clearArea, l.relicMenu, l.fullMap, l.fullClose, l.fullOpen, strip(2)].every((r) => inside(C, r)), 'inside');
    rule(!fixed.some((r, i) => hits(r, fixed.slice(i + 1))), 'apart');
    rule(!hits(l.command, [l.buildPanel, l.minimap, ...Object.values(l.clusters)]), 'command card');
    rule(!hits(l.cardArea, [l.menu, l.relic, l.minimap, l.buildPanel, l.controls.pause, ...l.controls.speeds]), 'structure card');
    rule(!hits(strip(2), fixed), 'two status rows');
    // The clock's panel at its widest, with every line in use.
    const clock = phoneClockRect(l, l.topW, (l.topLines - 1) * 9 + 7);
    rule(inside(C, clock) && !hits(clock, [...fixed, l.controls.pause, ...l.controls.speeds, l.cardArea, l.clearArea, strip(2)]), 'clock');
    rule(!overlaps(strip(1), l.command), 'one status row and the command card');
    rule(!hits(l.clearArea, fixed) && Math.min(l.clearArea.w, l.clearArea.h) >= 48, 'clear area');
    rule(narrowest(phoneCommandRect(l, 6), 6) >= Math.min(narrowest(l.command, 5), PHONE_BTN - 4), 'six command buttons');
    // A transport that can do something too (the Kraken).
    rule(inside(l.cardArea, phoneCommandRect(l, 7)) && narrowest(phoneCommandRect(l, 7), 7) >= 18, 'seven command buttons');
    rule(menuFits(l), 'relic menu');
    // Upright in a browser, a 16:9 phone with a very dense screen (205x320) has room for three of the four.
    rule(cardShows(H > W && W < 224 && H < 367 ? 2 : 4, l.cardArea), 'structure settings');
    // The smallest maps are 96 tiles: 2 px each on the full map.
    rule(radarGeom(96, 96, l.fullMap.w - 4, l.fullMap.h - 4).m === 2 && !overlaps(l.fullMap, l.fullClose), 'full map');
    // From there on to the Tactical View (D-CLIENT-46).
    rule(!hits(l.fullOpen, [l.fullMap, l.fullClose]) && l.fullOpen.h >= l.fullClose.h && l.fullOpen.w >= textWidth('TACTICAL') + 6, 'the way to the Tactical View');
    rule(l.cats.every((r) => r.h >= 16 && !hits(r, [l.command, l.cardArea, l.cash, l.power, ...Object.values(l.clusters)])), 'category tabs');
    return bad;
  };
  it('lying down', () => expect(sweepPhones(false, rules)).toEqual([]));
  it('upright', () => expect(sweepPhones(true, rules)).toEqual([]));
});

describe('phone layout over the whole map: the Tactical View (D-CLIENT-46)', () => {
  /** What stays on screen: the clock at its widest with every line in use, and every button and panel but the build panel. */
  const parts = (l: PhoneLayout): Rect[] => [
    ...apart(l),
    l.clusters.lock,
    l.command,
    l.controls.pause,
    ...l.controls.speeds,
    phoneClockRect(l, l.topW, (l.topLines - 1) * 9 + 7),
  ];
  const rulesOf = (l: PhoneLayout): string[] => {
    const { W, H } = l.canvas;
    const C = canvasRect(l);
    const upright = H > W;
    const all = parts(l);
    const map = l.clearArea;
    const hits = (r: Rect, rs: Rect[]) => rs.some((o) => overlaps(r, o));
    const bad: string[] = [];
    const rule = (ok: boolean, name: string) => ok || bad.push(name);
    rule([...all, map, l.cardArea, l.aim, l.relicMenu].every((r) => inside(C, r) && [r.x, r.y, r.w, r.h].every(Number.isInteger)), 'inside');
    rule(!all.some((r, i) => hits(r, all.slice(i + 1))), 'apart');
    rule(!hits(map, all), 'nothing over the map');
    // Lying down the map has the whole height; upright the buttons need some of it.
    rule(Math.min(map.w, map.h) >= (upright ? 0.7 : 1) * Math.min(W, H), 'a big map');
    const close = l.close!;
    rule(Math.min(close.w, close.h) >= 22 && close.y <= 2 && (l.mirrored ? close.x <= 2 : close.x + close.w >= W - 2), 'the way back, in the corner');
    rule([l.controls.pause, ...l.controls.speeds, l.menu, l.relic].every((r) => Math.min(r.w, r.h) >= 18), 'button sizes');
    // A structure's card goes over the map, not over the buttons; all its settings fit.
    rule(!hits(l.cardArea, [l.menu, l.relic, close, l.controls.pause, ...l.controls.speeds, l.cash, l.power, ...Object.values(l.clusters)]), 'structure card');
    rule(inside(l.cardArea, l.cardAnchor) && l.cardAnchor.y + l.cardAnchor.h === l.cardArea.y + l.cardArea.h && cardShows(4, l.cardArea), 'structure settings');
    // An aimed power's card covers the buttons it has no use for; money, MENU and the way back stay.
    rule(!hits(l.aim, [map, l.cash, l.power, l.menu, l.relic, close]) && l.aim.w >= 121 && l.aim.h >= 90, 'aim card');
    const six = phoneCommandRect(l, 6);
    rule(inside(C, six) && narrowest(six, 6) >= Math.min(narrowest(l.command, 5), PHONE_BTN - 4), 'six command buttons');
    rule(inside(C, phoneCommandRect(l, 7)) && narrowest(phoneCommandRect(l, 7), 7) >= 18, 'seven command buttons');
    rule(menuFits(l), 'relic menu');
    // How many units the card commands: beside it where there is room, so that the map's lowest rows stay free.
    for (const card of [l.command, six]) {
      const at = phoneCountAt(l, card);
      const w = textWidth(at.lines === 2 ? 'COMMAND' : 'COMMAND MODE');
      const count: Rect = { x: at.align === 'right' ? at.x - w : at.x, y: at.y, w, h: at.lines * 9 - 2 };
      rule(inside(C, count) && !hits(count, [card, ...Object.values(l.clusters), l.cash, l.power]), 'unit count');
      rule(!overlaps(count, map) || (upright && W - card.w < 2 + 4 + textWidth('COMMAND') + 2), 'unit count and the map');
    }
    return bad;
  };

  for (const [name, w, h, dpr, safe] of PHONES) {
    for (const lh of [false, true]) it(`${name}${lh ? ' left-handed' : ''}`, () => expect(rulesOf(phoneAt(w, h, dpr, safe, lh, true))).toEqual([]));
  }
  it('lying down on every canvas', () => expect(sweepPhones(false, (W, H) => rulesOf(phoneLayout(hudCanvas(W, H, 1), false, true)))).toEqual([]));
  it('upright on every canvas', () => expect(sweepPhones(true, (W, H) => rulesOf(phoneLayout(hudCanvas(W, H, 1), false, true)))).toEqual([]));

  it('left-handed, everything is on the other side', () => {
    for (const [name, w, h, dpr, safe] of PHONES) {
      const a = phoneAt(w, h, dpr, safe, false, true);
      const b = phoneAt(w, h, dpr, safe, true, true);
      const W = a.canvas.W;
      expect(parts(b), name).toEqual(parts(a).map((r) => mirrorRect(r, W)));
      for (const k of ['clearArea', 'cardArea', 'cardAnchor', 'aim', 'relicMenu'] as const) expect(b[k], `${name} ${k}`).toEqual(mirrorRect(a[k], W));
    }
  });

  it('is for phones, and only there: the match keeps its layout', () => {
    const l = phoneAt(1170, 1992, 3, NO_INSETS);
    expect([l.map, l.close]).toEqual([false, null]);
    expect(l.cardAnchor).toEqual(l.command);
    for (const layout of ['desktop', 'tablet'] as const) {
      const o: LayoutOptions = { screenW: 1920, screenH: 1080, hudScale: 3, layout, leftHanded: false };
      expect(computeLayout({ ...o, map: true })).toEqual(computeLayout(o));
    }
  });
});

describe('where the Tactical View shows a map (§18.6, D-CLIENT-46)', () => {
  type Device = [name: string, layout: Layout, w: number, h: number, dpr: number, safe: Insets, k: number];
  /** Tile size of the smallest maps (96×96), in screen px; it was 2 to 4. */
  const DEVICES: Device[] = [
    ['PC 1280x720', 'desktop', 1280, 720, 1, NO_INSETS, 5],
    ['PC 1366x768', 'desktop', 1366, 768, 1, NO_INSETS, 5],
    ['PC 1440x900', 'desktop', 1440, 900, 1, NO_INSETS, 7],
    ['PC 1920x1080', 'desktop', 1920, 1080, 1, NO_INSETS, 8],
    ['PC 2560x1440', 'desktop', 2560, 1440, 1, NO_INSETS, 10],
    ['PC 3840x2160', 'desktop', 3840, 2160, 2, NO_INSETS, 16],
    ['iPad lying down', 'tablet', 2360, 1640, 2, NO_INSETS, 13],
    ['iPad upright', 'tablet', 1640, 2360, 2, NO_INSETS, 12],
    ['iPad mini upright', 'tablet', 1488, 2266, 2, NO_INSETS, 11],
    ['iPhone 13 upright', 'phone', 1170, 1992, 3, NO_INSETS, 12],
    ['iPhone 13 lying down', 'phone', 2532, 1026, 3, strips(3, 47, 0, 47, 13), 10],
    ['iPhone SE upright', 'phone', 750, 1104, 2, NO_INSETS, 6],
    ['iPhone SE lying down', 'phone', 1334, 660, 2, NO_INSETS, 6],
    ['Pixel 7 upright', 'phone', 1082, 2202, 2.625, NO_INSETS, 11],
  ];
  const device = (name: string) => DEVICES.find((d) => d[0] === name)!;
  const options = ([, layout, w, h, dpr, safe]: Device, o: Partial<LayoutOptions> = {}): LayoutOptions => ({
    screenW: w,
    screenH: h,
    hudScale: screenHudScale(layout, { w, h, dpr, safe }),
    layout,
    leftHanded: false,
    safe,
    ...o,
  });
  /** The part of the canvas the map has, in screen px. */
  const onScreen = (l: { canvas: DesktopLayout['canvas'] }, r: Rect): Rect => {
    const { ox, oy, scale } = l.canvas;
    return { x: ox + r.x * scale, y: oy + r.y * scale, w: r.w * scale, h: r.h * scale };
  };
  /** Whole, in the middle of `area`, and one more px per tile wouldn't fit (or would beat zoom 1). */
  const expectWhole = (v: ReturnType<typeof mapView>, area: Rect, n: number, name: string) => {
    const size = v.k * n;
    expect([v.still, Number.isInteger(v.k), Number.isInteger(v.x), Number.isInteger(v.y)], name).toEqual([true, true, true, true]);
    expect(inside(area, { x: v.x, y: v.y, w: size, h: size }), name).toBe(true);
    expect(Math.abs(v.x - area.x - (area.x + area.w - v.x - size)), name).toBeLessThanOrEqual(1);
    expect(Math.abs(v.y - area.y - (area.y + area.h - v.y - size)), name).toBeLessThanOrEqual(1);
    expect(v.k === 16 || (v.k + 1) * n > Math.min(area.w, area.h), name).toBe(true);
  };

  for (const d of DEVICES) {
    it(`${d[0]}: a small map is whole, still and as big as the HUD leaves room for`, () => {
      const o = options(d);
      const l = computeLayout({ ...o, map: true }) as DesktopLayout | PhoneLayout;
      const v = mapView(o, 96, 96);
      expectWhole(v, onScreen(l, l.clearArea), 96, d[0]);
      expect(v.k).toBe(d[6]);
    });
  }

  it('keeps to the spectator’s HUD, and between the letterbox bars after the end', () => {
    for (const d of DEVICES) {
      const o = options(d);
      const s = spectateLayout(hudCanvas(o.screenW, o.screenH, o.hudScale, o.safe), o.layout, false);
      expectWhole(mapView({ ...o, spectate: true }, 96, 96), onScreen(s, s.clearArea), 96, `${d[0]}, watching`);
      const { W, H } = s.canvas;
      const bar = Math.max(14, Math.round(H / 9));
      expectWhole(mapView({ ...o, finale: true }, 96, 96), onScreen(s, { x: 0, y: bar, w: W, h: H - 2 * bar }), 96, `${d[0]}, the end`);
    }
  });

  it('makes way for the Afterlife Vote only where that would lie over it (D-CLIENT-47)', () => {
    let moved = 0;
    for (const d of DEVICES) {
      const o = { ...options(d), spectate: true };
      const s = spectateLayout(hudCanvas(o.screenW, o.screenH, o.hudScale, o.safe), o.layout, false, true);
      const row = [s.vote!.title, ...s.vote!.zones].map((r) => onScreen(s, r));
      const over = (v: ReturnType<typeof mapView>, n: number) => row.some((r) => overlaps(r, { x: v.x, y: v.y, w: v.k * n, h: v.k * n }));
      const before = mapView(o, 96, 96);
      const during = mapView({ ...o, vote: true }, 96, 96);
      expect(over(during, 96), d[0]).toBe(false);
      if (over(before, 96)) {
        moved++;
        expectWhole(during, onScreen(s, s.clearArea), 96, `${d[0]}, voting`);
        expect(during.k, d[0]).toBeGreaterThanOrEqual(before.k - 1);
      } else expect(during, d[0]).toEqual(before);
      // One that only just fits stays whole, and one that scrolls stays where it is.
      for (const n of [256, 512]) expect(mapView({ ...o, vote: true }, n, n), `${d[0]}, ${n} tiles`).toMatchObject({ still: mapView(o, n, n).still });
      expect(mapView({ ...o, vote: true }, 512, 512), d[0]).toEqual(mapView(o, 512, 512));
    }
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(DEVICES.length);
  });

  it('is never bigger than the first pixel zoom, whose tiles are 16 px', () => {
    const v = mapView(options(device('PC 3840x2160')), 40, 60);
    expect([v.k, v.still]).toEqual([16, true]);
  });

  it('scrolls a map that is too big for its 2 to 4 px per tile, round the middle of the part you can see', () => {
    const lying = device('iPhone 13 lying down');
    const l = phoneAt(lying[2], lying[3], lying[4], lying[5], false, true);
    const a = onScreen(l, l.clearArea);
    const v = mapView(options(lying), 256, 256);
    expect([v.k, v.still]).toEqual([4, false]);
    expect(Math.abs(v.x - (a.x + a.w / 2))).toBeLessThanOrEqual(l.canvas.scale);
    expect(Math.abs(v.y - (a.y + a.h / 2))).toBeLessThanOrEqual(l.canvas.scale);
    // On a PC that is where the camera's point shows at every zoom.
    const pc = options(device('PC 1920x1080'));
    expect(mapView(pc, 512, 512)).toEqual({ k: 3, still: false, ...viewFocus(pc) });
    expect(mapView({ ...pc, spectate: true }, 512, 512)).toEqual({ k: 3, still: false, ...viewFocus({ ...pc, spectate: true }) });
    // One that fits at that size stands still, like a small one.
    expect(mapView(options(device('PC 1280x720')), 256, 256)).toMatchObject({ k: 2, still: true });
  });
});

/** Every in-match layout: desktop and tablet on every size, every phone in both hands. */
const ALL: [string, () => DesktopLayout | PhoneLayout][] = [
  ...SIZES.flatMap(([name, w, h]) => (['desktop', 'tablet'] as const).map((k): [string, () => DesktopLayout] => [`${k} ${name}`, () => layoutFor(w, h, k) as DesktopLayout])),
  ...TABLETS.map(([name, w, h, dpr, safe]): [string, () => DesktopLayout] => [name, () => tabletAt(w, h, dpr, safe)]),
  ...PHONES.flatMap(([name, w, h, dpr, safe]) => [false, true].map((lh): [string, () => PhoneLayout] => [`${name}${lh ? ' left-handed' : ''}`, () => phoneAt(w, h, dpr, safe, lh)])),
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
  const MAPS = PHONES.flatMap(([name, w, h, dpr, safe]) =>
    [false, true].map((lh): [string, () => PhoneLayout] => [`${name}${lh ? ' left-handed' : ''}, whole map`, () => phoneAt(w, h, dpr, safe, lh, true)]),
  );
  for (const [name, make] of [...ALL, ...MAPS]) {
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
      // Upright and over the whole map the feed has no room beside an alert: everything stands in one column.
      const column = portrait || (phone && l.map);
      const pitch = l.alerts.itemH + 1;
      // Nothing on screen: the layout's own places.
      const idle = feedAnchors(l, { strip: 0, alerts: 0, feed: 0, card: 0, aim: 0 });
      expect([idle.status, idle.alerts, idle.chat]).toEqual([l.status, l.alerts, l.chat]);
      expect([idle.feed.x, idle.feed.y]).toEqual([l.feed.x, l.feed.y]);
      const loads = [0, 1, 2].flatMap((rows) => [0, 1, 3].flatMap((alerts) => [0, 1, l.feed.maxLines].map((feed) => ({ rows, alerts, feed }))));
      // Over the whole map a structure's card can be at the top (D-CLIENT-46): one or two rows, or four.
      for (const card of phone && l.map ? [0, 46, 74, 124] : [0]) {
        for (const { rows, alerts, feed } of loads) {
          if (card > 100 && rows) continue; // no room left for all of that
          const strip = statusHeight(rows);
          const p = feedAnchors(l, { strip, alerts, feed, card: card && l.clearArea.y + 2 + card, aim: 0 });
          const at = `${rows} rows, ${alerts} alerts, ${feed} feed lines${card ? `, a card of ${card} px` : ''}`;
          const shown = Math.min(alerts, p.alerts.maxItems);
          const boxes: Rect[] = [];
          if (rows) boxes.push({ x: p.status.x, y: p.status.y, w: p.status.w, h: strip });
          if (shown) boxes.push({ x: p.alerts.x, y: p.alerts.y, w: p.alerts.w, h: shown * pitch - 1 });
          if (feed) boxes.push({ x: p.feed.align === 'right' ? p.feed.x - p.feed.w! : p.feed.x, y: p.feed.y, w: p.feed.w!, h: Math.min(feed, p.feed.maxLines) * FEED_LINE_H - 2 });
          expect(p.feed.maxLines, at).toBe(card > 46 && rows > 1 ? Math.max(2, Math.min(p.feed.maxLines, l.feed.maxLines)) : l.feed.maxLines);
          for (let a = 0; a < boxes.length; a++) {
            expect(inside(C, boxes[a]), at).toBe(true);
            for (let b = a + 1; b < boxes.length; b++) expect(overlaps(boxes[a], boxes[b]), at).toBe(false);
            // Upright, the speed buttons hang below the minimap: the messages start under them (D-CLIENT-38).
            if (phone) for (const r of [l.controls.pause, ...l.controls.speeds]) expect(overlaps(boxes[a], r), at).toBe(false);
          }
          for (const b of card ? boxes : []) expect(b.y, at).toBeGreaterThan(l.clearArea.y + 2 + card);
          expect(p.feed.w!, at).toBeGreaterThanOrEqual(FEED_MIN_W);
          expect(p.alerts.maxItems, at).toBeGreaterThanOrEqual(portrait ? 2 : 1);
          // The chat's lines (oldest on top) stay under all of them on phones, and don't move while they fit.
          if (phone) {
            const top = p.chat.y - (p.chat.maxLines - 1) * FEED_LINE_H;
            const above = column ? boxes : boxes.slice(0, (rows ? 1 : 0) + (shown ? 1 : 0));
            for (const b of above) expect(top, at).toBeGreaterThanOrEqual(b.y + b.h);
            expect(p.chat.maxLines, at).toBeGreaterThanOrEqual(1);
            if (!rows && !card && !(column && feed)) expect(p.chat, at).toEqual(l.chat);
            if (card) expect(top, at).toBeGreaterThan(l.clearArea.y + 2 + card);
            expect(p.chat.y + 7, at).toBeLessThanOrEqual(C.h);
          } else {
            expect(p.chat, at).toEqual(l.chat);
            expect(p.alerts.maxItems, at).toBe(l.alerts.maxItems);
            // Only beside a strip on an upright iPad mini a line of the feed has no room: it goes under it.
            const beside = l.view.w - STATUS_W - 9 >= FEED_MIN_W;
            expect(p.feed.y, at).toBe(rows && !beside ? l.status.y + strip + 3 : l.feed.y);
          }
        }
      }
    });
  }

  it('on phones portrait keeps two alerts under one or two rows, landscape one', () => {
    for (const [name, w, h, dpr, safe] of PHONES) {
      const l = phoneAt(w, h, dpr, safe);
      const at = (n: number) => feedAnchors(l, { strip: statusHeight(n), alerts: 0, feed: 0, card: 0, aim: 0 });
      expect([1, 2].map((n) => at(n).alerts.maxItems), name).toEqual(h > w ? [2, 2] : [1, 1]);
      // With one row the newest chat line still ends above the command card.
      if (h > w) expect(at(1).chat.y + 7, name).toBeLessThanOrEqual(l.command.y);
    }
  });
});

describe('Orbital View layout (§4.1)', () => {
  const SCREENS: [...Phone, Layout][] = [
    ['desktop 1280x720', 1280, 720, 1, NO_INSETS, 'desktop'],
    ['desktop 1920x1080', 1920, 1080, 1, NO_INSETS, 'desktop'],
    ['desktop 1024x1280 (tall window)', 1024, 1280, 1, NO_INSETS, 'desktop'],
    ['iPad landscape', 2732, 2048, 2, NO_INSETS, 'tablet'],
    ['iPad portrait', 2048, 2732, 2, NO_INSETS, 'tablet'],
    ['iPad app landscape', 2732, 2048, 2, strips(2, 0, 24, 0, 13), 'tablet'],
    ['iPad app portrait', 2048, 2732, 2, strips(2, 0, 24, 0, 20), 'tablet'],
    ...TABLETS.map((p): [...Phone, Layout] => [...p, 'tablet']),
    ...PHONES.map((p): [...Phone, Layout] => [...p, 'phone']),
  ];
  for (const [name, w, h, dpr, safe, layout] of SCREENS) {
    it(`${name}: panel, buttons and map inside the canvas, no overlaps, map centred at an integer scale`, () => {
      const hudScale = screenHudScale(layout, { w, h, dpr, safe });
      const touch = layout !== 'desktop';
      const l = orbitLayout(hudCanvas(w, h, hudScale, safe), touch);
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
      if (touch && hudScale >= 2) expect((l.lock.h * hudScale) / dpr).toBeGreaterThanOrEqual(isLowMini(name) ? 32 : 36);

      // The fitted map: an integer tile size, the whole 96×96 map inside the free area, centred in it.
      const area = orbitArea(w, h, hudScale, touch, safe);
      expect(inside({ x: safe.l, y: safe.t, w: w - safe.l - safe.r, h: h - safe.t - safe.b }, area)).toBe(true);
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

describe('screens with a notch (D-CLIENT-37)', () => {
  it.each(NOTCHED)('%s: the canvas fills the part between the strips, its `full` the screen', (_name, w, h, dpr, safe) => {
    const s = screenHudScale('phone', { w, h, dpr, safe });
    const c = hudCanvas(w, h, s, safe);
    // On whole physical px, clear of every strip, wasting less than a HUD px each way.
    expect([c.ox + c.W * s, c.oy]).toEqual([w - safe.r, safe.t]);
    expect(c.ox - safe.l).toBeGreaterThanOrEqual(0);
    expect(c.ox - safe.l).toBeLessThan(s);
    expect(h - safe.b - (c.oy + c.H * s)).toBeGreaterThanOrEqual(0);
    expect(h - safe.b - (c.oy + c.H * s)).toBeLessThan(s);
    // Edge to edge, and never a HUD px further.
    const { full: f } = c;
    expectInteger([f]);
    for (const over of [-(c.ox + f.x * s), -(c.oy + f.y * s), c.ox + (f.x + f.w) * s - w, c.oy + (f.y + f.h) * s - h]) {
      expect(over).toBeGreaterThanOrEqual(0);
      expect(over).toBeLessThan(s);
    }
  });

  it('changes nothing on a screen without one', () => {
    const c = hudCanvas(1280, 720, 2);
    expect(c.full).toEqual({ x: 0, y: 0, w: 640, h: 360 });
    expect(Object.is(c.full.x, 0) && Object.is(c.full.y, 0)).toBe(true);
    // One physical px of slack on the left: a HUD px that starts off the screen covers it.
    expect(hudCanvas(1281, 720, 2).full).toEqual({ x: -1, y: 0, w: 641, h: 360 });
  });

  it('panels flush with an edge go on under the strip; the others stay', () => {
    const c = hudCanvas(2532, 1026, 5, strips(3, 47, 0, 47, 13));
    expect([c.W, c.H, c.full]).toEqual([450, 197, { x: -29, y: 0, w: 508, h: 206 }]);
    const o = orbitLayout(c, true);
    expect(o.side).toBe(true);
    expect(toEdge(c, o.panel)).toEqual({ x: o.panel.x, y: 0, w: SIDEBAR_W + 29, h: 206 });
    expect(toEdge(c, { x: 0, y: 150, w: 450, h: 47 })).toEqual({ x: -29, y: 150, w: 508, h: 56 });
    expect(toEdge(c, { x: 2, y: 2, w: 34, h: 18 })).toEqual({ x: 2, y: 2, w: 34, h: 18 });
    const t = computeLayout({ screenW: 2532, screenH: 1026, hudScale: 2, layout: 'tablet', leftHanded: false, safe: strips(3, 47, 0, 47, 13) }) as DesktopLayout;
    expect(t.sidebar.back.x).toBe(t.sidebar.rect.x);
    expect(t.canvas.ox + (t.sidebar.back.x + t.sidebar.back.w) * 2).toBeGreaterThanOrEqual(2532);
    // The map on screen ends at the sidebar, which starts further in.
    expect(mapViewWidth(2532, 2, 'tablet', strips(3, 47, 0, 47, 13))).toBe(t.canvas.ox + t.sidebar.rect.x * 2);
  });

  it('letterbox bars slide in from the edges of the screen', () => {
    const c = hudCanvas(1170, 2532, 5, strips(3, 0, 47, 0, 34));
    const barH = 50;
    expect(letterboxEdges(c, 0, barH)).toEqual({ top: c.full.y, bottom: c.full.y + c.full.h });
    expect(letterboxEdges(c, barH, barH)).toEqual({ top: barH, bottom: c.H - barH });
    let last = letterboxEdges(c, 0, barH);
    for (let i = 1; i <= barH; i++) {
      const e = letterboxEdges(c, i, barH);
      expect(e.top).toBeGreaterThan(last.top);
      expect(e.bottom).toBeLessThan(last.bottom);
      last = e;
    }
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
