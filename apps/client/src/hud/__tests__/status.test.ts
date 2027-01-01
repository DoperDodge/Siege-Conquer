// The status strip and the Exile's arrow (D-CLIENT-33) in the real HUD, on every layout: what they say, where they sit,
// what makes room for them, what a tap does; plus the radar's landing frame and the SPC tab light.
import '@fallpoint/shared';
import { EXILE, MATERIALS, SUB_PER_TILE, TICK_RATE, unitDef } from '@fallpoint/shared';
import { cameoKey } from '@fallpoint/shared/art/index';
import { P, PALETTE_RGBA32, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { FOG_SHROUD, SF, STATUS_BITS, UF, type OutpostView, type PowerView, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { getArt } from '../../assets/art';
import { hudScaleFor } from '../../game/layout';
import type { Layout } from '../../game/settings';
import type { HudImpl } from '../index';
import { STATUS_W, mapView, overlaps, staticRects, viewFocus, type DesktopLayout, type PhoneLayout, type Rect } from '../layout';
import { alertText, radarToWorld } from '../model';
import { INK } from '../panel';
import { entitySpec } from '../popups';
import { STATUS_ROW_H, arrowDir, arrowSpot, statusHeight } from '../status';
import { FONT_METRICS, textWidth } from '../text';
import { arrowImage } from '../textures';
import { hold, region, setup, struct, texts, tip, unit, view } from './helpers';

type Fx = ReturnType<typeof setup>;

const SCREENS: [string, Layout, number, number, number][] = [
  ['desktop', 'desktop', 1280, 720, 1],
  ['tablet', 'tablet', 2732, 2048, 2],
  ['phone landscape', 'phone', 2532, 1170, 3],
  ['phone portrait', 'phone', 1170, 2532, 3],
  ['tablet upright', 'tablet', 1640, 2212, 2],
  ['small tablet upright', 'tablet', 1488, 2118, 2],
];

function open(layout: Layout, w: number, h: number, dpr: number): Fx {
  return setup(layout, w, h, dpr, hudScaleFor(layout, w, h, dpr));
}

let tick = 100;
/** The next snapshot, 50 ms per tick, and a frame. */
function push(f: Fx, edit: (v: ViewSnapshot) => void = () => {}): ViewSnapshot {
  const v = view(++tick);
  v.phase = 'live';
  v.matchSec = 700;
  edit(v);
  f.t.views.emit(v);
  f.frame();
  return v;
}

/** An Exile (no Core) with one unseen Derelict Core in the far corner of the 64×64 map; the commander is at (10, 10). */
const exile = (o: { sec?: number; channel?: number } = {}) => (v: ViewSnapshot) => {
  v.structures = [];
  v.you.coreId = 0;
  v.you.exile = { untilTick: v.tick + (o.sec ?? 72) * TICK_RATE, channel: o.channel ?? -1 };
  v.fog = v.fog!.slice().fill(FOG_SHROUD);
};
const site = (f: Fx, tx: number, ty: number) => {
  (f.client.info as { sites: unknown }).sites = [{ type: 'derelict_core', tx, ty, w: 4, h: 4 }];
};
const relaunch = (stage: 'prep' | 'flight', sec: number) => (v: ViewSnapshot) => {
  v.you.relaunch = { stage, untilTick: v.tick + sec * TICK_RATE, ticks: 20 * TICK_RATE, tx: 40, ty: 30 };
};
const salvage = (progress: number) => (v: ViewSnapshot) => {
  v.structures.push({ ...struct(70, -1, 'derelict_core', 30, 30, 4, 4), flags: SF.NEUTRAL } as StructureView);
  v.you.salvage = { id: 70, progress };
};

interface Shown {
  title: string;
  value: string;
  sub: string;
  color: number;
  /** The bar's filled share. */
  bar: number;
  rect: Rect;
  /** Every text inside the panel. */
  fits: boolean;
}

/** The strip's visible rows. */
function rows(hud: HudImpl): Shown[] {
  const strip = hud['common']!.status;
  return strip['views']
    .filter((r) => r['title'].visible)
    .map((r) => {
      const g = r['bg'].region;
      const track = r['track'].scale.x;
      const inner = g.w - 8;
      const tw = textWidth(r['title'].text, 'header');
      const vw = textWidth(r['value'].text, 'header');
      return {
        title: r['title'].text,
        value: r['value'].text,
        sub: r['sub'].text,
        color: r['value']['color'],
        bar: track > 0 ? r['fill'].scale.x / track : -1,
        rect: { x: g.x, y: g.y, w: g.w, h: g.h },
        fits: tw + 4 + vw <= inner && textWidth(r['sub'].text) <= inner,
      };
    });
}

describe('status strip', () => {
  it('is empty with nothing under way and moves nothing', () => {
    for (const [, layout, w, h, dpr] of SCREENS) {
      const f = open(layout, w, h, dpr);
      push(f);
      const l = f.hud.layout as DesktopLayout | PhoneLayout;
      expect(rows(f.hud)).toEqual([]);
      expect(f.hud['common']!.status.height).toBe(0);
      expect(f.hud['common']!.alerts['anchor']).toEqual(l.alerts);
      expect(f.hud['common']!.chat['anchor']).toEqual(l.chat);
      expect(f.hud['common']!.feed['anchor']).toMatchObject(l.feed);
    }
  });

  for (const [name, layout, w, h, dpr] of SCREENS) {
    it(`${name}: an Exile's clock and where to go, clear of the rest of the HUD; the alerts make room`, () => {
      const f = open(layout, w, h, dpr);
      site(f, 50, 50);
      push(f, exile());
      const l = f.hud.layout as DesktopLayout | PhoneLayout;
      const [r] = rows(f.hud);
      expect(r).toMatchObject({ title: 'EXILE', value: '1:12', sub: 'REACH A DERELICT CORE: 59 TILES', fits: true });
      expect(r.bar).toBeCloseTo(72 / EXILE.durationSec, 1);
      expect(r.rect).toEqual({ x: l.status.x, y: l.status.y, w: l.status.w, h: STATUS_ROW_H });
      for (const o of staticRects(l)) expect(overlaps(r.rect, o)).toBe(false);
      const c = f.hud['common']!;
      const bottom = r.rect.y + r.rect.h;
      expect(c.alerts['anchor']!.y).toBeGreaterThan(bottom);
      expect(c.alerts['anchor']!.maxItems).toBeGreaterThanOrEqual(1);
      // Over: everything back where it was.
      push(f);
      expect(rows(f.hud)).toEqual([]);
      expect(c.alerts['anchor']).toEqual(l.alerts);
      expect(c.chat['anchor']).toEqual(l.chat);
      expect(c.feed['anchor']).toMatchObject(l.feed);
    });

    it(`${name}: a tap on the row looks at the Derelict Core, the landing spot or the derelict`, () => {
      const f = open(layout, w, h, dpr);
      site(f, 50, 50);
      push(f, exile());
      const tap = (i: number) => {
        f.history.length = 0;
        f.click(rows(f.hud)[i].rect, { pointerType: layout === 'desktop' ? 'mouse' : 'touch' });
        return f.history.filter((x) => x.t === 'PanTo');
      };
      expect(tap(0)).toEqual([{ t: 'PanTo', x: 52 * 16, y: 52 * 16 }]);
      push(f, (v) => {
        relaunch('prep', 15)(v);
        salvage(456)(v);
      });
      expect(rows(f.hud).map((r) => [r.title, r.value, r.fits])).toEqual([
        ['CORE RELAUNCH', '0:15', true],
        ['SALVAGING', '45%', true],
      ]);
      expect(tap(0)).toEqual([{ t: 'PanTo', x: 42 * 16, y: 32 * 16 }]);
      expect(tap(1)).toEqual([{ t: 'PanTo', x: 32 * 16, y: 32 * 16 }]);
    });
  }

  it('stacks rows without gaps in the panel, and says how tall it is', () => {
    const f = open('desktop', 1280, 720, 1);
    push(f, (v) => {
      relaunch('flight', 4)(v);
      salvage(0)(v);
    });
    const [a, b] = rows(f.hud);
    expect(a).toMatchObject({ title: 'CORE IN FLIGHT', value: '0:04', sub: 'LANDING ON THE MARKED SPOT' });
    expect(b).toMatchObject({ title: 'SALVAGING', value: '0%', sub: 'DERELICT CORE: STEEL, CIRCUITS', bar: 0 });
    expect(b.rect.y).toBe(a.rect.y + a.rect.h + 1);
    expect(f.hud['common']!.status.height).toBe(b.rect.y + b.rect.h - a.rect.y);
    expect(statusHeight(2)).toBe(b.rect.y + b.rect.h - a.rect.y);
    expect(statusHeight(0)).toBe(0);
  });

  it('the bar fills while rebooting, and says that damage resets it', () => {
    const f = open('desktop', 1280, 720, 1);
    site(f, 50, 50);
    push(f, exile({ channel: 456 }));
    const [r] = rows(f.hud);
    expect(r.sub).toBe('REBOOTING 45%: DAMAGE RESETS IT');
    expect(r.bar).toBeCloseTo(0.456, 1);
  });

  it("an Exile's last seconds blink red and white; steady red with reduced flashing", () => {
    for (const reduce of [false, true]) {
      const f = open('desktop', 1280, 720, 1);
      f.state.settings.reduceFlashing = reduce;
      site(f, 50, 50);
      const colors = (sec: number) => {
        push(f, exile({ sec }));
        const seen = new Set<number>();
        for (let i = 0; i < 8; i++) {
          f.frame(125);
          seen.add(rows(f.hud)[0].color);
        }
        return seen;
      };
      expect(colors(60)).toEqual(new Set([INK.white]));
      expect(colors(12)).toEqual(reduce ? new Set([INK.bad]) : new Set([INK.bad, INK.white]));
    }
  });

  it('fits its longest lines at the desktop width and in portrait', () => {
    const lines = ['REACH A DERELICT CORE: 142 TILES', 'REBOOTING 100%: DAMAGE RESETS IT', 'PRODUCTION HALTED, CORE EXPOSED', 'LANDING ON THE MARKED SPOT', 'DERELICT CORE: STEEL, CIRCUITS', 'NO DERELICT CORE LEFT'];
    for (const s of lines) expect(textWidth(s)).toBeLessThanOrEqual(STATUS_W - 8);
    expect(textWidth('CORE IN FLIGHT', 'header') + 4 + textWidth('0:30', 'header')).toBeLessThanOrEqual(STATUS_W - 8);
    expect(STATUS_ROW_H).toBeGreaterThan(FONT_METRICS.header.capH + FONT_METRICS.body.capH);
  });

  it('is off in the Orbital View and back after the landing', () => {
    const f = open('desktop', 1280, 720, 1);
    push(f, relaunch('prep', 15));
    expect(rows(f.hud)).toHaveLength(1);
    push(f, (v) => {
      relaunch('prep', 15)(v);
      v.phase = 'drop';
      v.you.drop = { choice: null, team: [], counts: [], locked: false, endTick: v.tick + 100, land: null } as unknown as NonNullable<ViewSnapshot['you']['drop']>;
    });
    expect(rows(f.hud)).toEqual([]);
    push(f, relaunch('prep', 15));
    expect(rows(f.hud)).toHaveLength(1);
  });
});

describe('Exile arrow', () => {
  it('points in eighths of a turn, clockwise from east', () => {
    expect([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([x, y]) => arrowDir(x, y))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(arrowDir(100, 30)).toBe(0);
    expect(arrowDir(100, 60)).toBe(1);
  });

  it('circles the commander toward the site, stays inside its area, and goes when the site is on screen', () => {
    const area = { x: 10, y: 20, w: 200, h: 100 };
    const from = { x: 100, y: 70 };
    /** A site's footprint, 50 px, centred on (x, y). */
    const at = (x: number, y: number) => ({ x: x - 25, y: y - 25, w: 50, h: 50 });
    expect(arrowSpot(from, at(1000, 70), area, 30)).toEqual({ x: 130, y: 70, dir: 0 });
    expect(arrowSpot(from, at(100, -900), area, 30)).toEqual({ x: 100, y: 40, dir: 6 });
    expect(arrowSpot(from, at(150, 90), area, 30)).toBeNull();
    // Half behind a panel still counts as seen; just past the edge doesn't.
    expect(arrowSpot(from, at(150, 140), area, 30)).toBeNull();
    expect(arrowSpot(from, at(150, 146), area, 30)).not.toBeNull();
    // A commander near the edge: the arrow is held at it.
    expect(arrowSpot({ x: 205, y: 70 }, at(1000, 70), area, 30)).toEqual({ x: 210, y: 70, dir: 0 });
    // Off screen (the camera is elsewhere): from the middle of the view.
    expect(arrowSpot({ x: -400, y: 70 }, at(1000, 70), area, 30)).toEqual({ x: 140, y: 70, dir: 0 });
    expect(arrowSpot(null, at(1000, 70), area, 30)).toEqual({ x: 140, y: 70, dir: 0 });
  });

  it('is drawn once and turned: the eight arrowheads mirror each other, each with an ink outline', () => {
    const at = (d: number) => {
      const i = arrowImage(d, P.aquaLight);
      return { ...i, lit: (x: number, y: number) => i.px[y * i.w + x] === P.aquaLight };
    };
    const count = (d: number, c: number) => arrowImage(d, P.aquaLight).px.filter((v) => v === c).length;
    for (let d = 0; d < 8; d++) {
      const a = at(d);
      expect(count(d, P.aquaLight)).toBe(count(d & 1, P.aquaLight));
      expect(count(d, P.ink)).toBeGreaterThan(8);
      expect(a.px.every((v) => v === TRANSPARENT || v === P.ink || v === P.aquaLight)).toBe(true);
      // The opposite direction is the same arrowhead turned half round.
      const o = at((d + 4) % 8);
      expect([o.w, o.h]).toEqual([a.w, a.h]);
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) expect(o.lit(a.w - 1 - x, a.h - 1 - y)).toBe(a.lit(x, y));
    }
    // East: the tip is the rightmost lit pixel, in the middle row; south: the lowest, in the middle column.
    const e = at(0);
    expect(e.lit(e.w - 2, e.h >> 1)).toBe(true);
    const s = at(2);
    expect(s.lit(s.w >> 1, s.h - 2)).toBe(true);
    // South-east: the bottom right corner.
    const se = at(1);
    expect(se.lit(se.w - 2, se.h - 2)).toBe(true);
    expect(se.lit(1, 1)).toBe(false);
  });

  for (const [name, layout, w, h, dpr] of SCREENS) {
    it(`${name}: shows the way and the distance until the Derelict Core is on screen, only while you are an Exile`, () => {
      const f = open(layout, w, h, dpr);
      site(f, 50, 50);
      const arrow = () => f.hud['common']!.arrow.shown;
      push(f);
      expect(arrow()).toBeNull();
      f.state.camera.x = 10 * 16 + 8;
      f.state.camera.y = 10 * 16 + 8;
      push(f, exile());
      const a = arrow()!;
      expect(a.label).toBe('59');
      const area = (f.hud.layout as DesktopLayout | PhoneLayout).clearArea;
      expect(a.x).toBeGreaterThanOrEqual(area.x - 8);
      expect(a.x).toBeLessThanOrEqual(area.x + area.w);
      expect(a.y).toBeGreaterThanOrEqual(area.y - 8);
      expect(a.y).toBeLessThanOrEqual(area.y + area.h);
      // Down and to the right of the commander, who is in the middle of the screen.
      const at = f.hud.ctx.worldToHud(10 * 16 + 8, 10 * 16 + 8)!;
      expect(a.x).toBeGreaterThan(at.x);
      expect(a.y).toBeGreaterThan(at.y);
      // Looking at the site itself: no arrow.
      const mid = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
      const off = f.hud.ctx.hudToWorld(mid.x, mid.y)!;
      f.state.camera.x += 52 * 16 - off.x;
      f.state.camera.y += 52 * 16 - off.y;
      f.frame();
      expect(arrow()).toBeNull();
      // Tactical View marks the sites on the map instead.
      f.state.camera.x = 10 * 16;
      f.state.camera.y = 10 * 16;
      f.frame();
      expect(arrow()).not.toBeNull();
      f.state.camera.zoom = 0;
      f.frame();
      expect(arrow()).toBeNull();
    });
  }
});

describe('Exile arrow and banners', () => {
  for (const [name, layout, w, h, dpr] of SCREENS) {
    it(`${name}: the arrow waits while a banner covers its place, and its distance sits on an ink chip`, () => {
      const f = open(layout, w, h, dpr);
      f.state.focus = viewFocus({ screenW: w, screenH: h, hudScale: f.state.hudScale, layout, leftHanded: false });
      site(f, 10, 50); // straight down from the commander
      f.state.camera.x = 10 * 16 + 8;
      f.state.camera.y = 10 * 16 + 8;
      push(f, exile());
      const c = f.hud['common']!;
      expect(c.banner.box).toBeNull();
      const a = c.arrow.shown!;
      expect(a.label).toMatch(/^\d+$/);
      const chip = c.arrow['chip'];
      const label = c.arrow['label'];
      expect(chip.visible).toBe(true);
      expect(chip.width).toBe(label.textW + 2);
      expect([label.x, label.y]).toEqual([chip.x + (chip.width >> 1), chip.y + 1]);
      // A banner somewhere else changes nothing; one over the arrow hides it until it goes.
      f.state.banners.push({ text: 'Exile', sub: 'Reach a Derelict Core', time: f.now(), until: f.now() + 3000 });
      const { cx, y } = c.banner['at'];
      c.banner.layout({ cx, y: 0 });
      f.frame();
      const box = { ...c.banner.box! };
      expect(box.w).toBe(textWidth('REACH A DERELICT CORE'));
      expect(Math.abs(box.x + box.w / 2 - cx)).toBeLessThanOrEqual(1);
      expect(c.arrow.shown).not.toBeNull();
      c.banner.layout({ cx: Math.round(a.x + 4), y: Math.round(a.y) });
      f.frame();
      expect(c.arrow.shown).toBeNull();
      c.banner.layout({ cx, y });
      f.advance(3000);
      f.frame();
      expect(c.banner.box).toBeNull();
      expect(c.arrow.shown).toMatchObject({ x: a.x, label: a.label });
    });
  }
});

describe('the kill feed', () => {
  it('tells of a fallen Core and of the elimination that came with it, also once newer lines push them down', () => {
    const f = open('desktop', 1920, 1080, 1);
    push(f);
    const lines = () => f.hud['common']!.feed['lines'].filter((l) => l.visible).map((l) => l.text);
    const at = { killer: 1, victim: 0, what: 'core', big: true, time: f.now() };
    f.state.killFeed.push(at, { ...at, eliminated: true, placement: 5 });
    f.frame();
    const [out, core] = lines();
    expect([out, core]).toEqual([expect.stringMatching(/ ELIMINATED #5 BY /), expect.stringMatching(/ CORE$/)]);
    f.advance(1000);
    f.state.killFeed.push({ killer: 1, victim: 0, what: 'harvester', big: true, time: f.now() });
    f.frame();
    expect(lines()).toEqual([expect.stringMatching(/ HARVESTER$/), out, core]);
  });

  it('keeps the colours of every line when the phone is turned', () => {
    const f = open('phone', 1170, 2532, 3);
    push(f);
    const { feed } = f.hud['common']!;
    f.state.killFeed.push({ killer: 1, victim: 0, what: 'core', big: true, time: f.now() }, { killer: 0, victim: 1, what: 'harvester', big: true, time: f.now() });
    f.frame();
    const colors = () => feed['lines'].filter((l) => l.visible).map((l) => l['glyphs'].filter((g) => g.visible).map((g) => g.tint));
    const upright = colors();
    expect(upright[0]).not.toEqual(upright[1]);
    feed.layout({ ...feed['anchor'], align: feed['anchor'].align === 'left' ? 'right' : 'left' });
    f.frame();
    expect(colors()).toEqual(upright);
  });
});

describe('kill feed beside the alerts', () => {
  it('portrait: goes under the alerts on screen, with shorter names where a line is too long', () => {
    const f = open('phone', 1170, 2532, 3);
    push(f);
    const l = f.hud.layout as PhoneLayout;
    const c = f.hud['common']!;
    const line = () => c.feed['lines'][0];
    f.state.killFeed.push({ killer: 1, victim: 0, what: 'core', big: true, eliminated: true, placement: 5, time: f.now() });
    f.frame();
    expect(line().y).toBe(l.feed.y);
    f.state.alerts.push({ kind: 'under_attack', x: 0, y: 0, tick: 1, time: f.now() });
    f.frame();
    const alert = c.alerts['buttons'][0].region;
    expect(line().y).toBeGreaterThanOrEqual(alert.y + alert.h);
    // Long names give way until the line fits the canvas.
    (f.client.info!.players as { name: string }[]).forEach((p, i) => (p.name = `Commander name ${i}`));
    f.state.killFeed.push({ killer: 1, victim: 0, what: 'core', big: true, eliminated: true, placement: 5, time: f.now() });
    f.frame();
    expect(textWidth('COMMANDER NAME 0 ELIMINATED #5 BY COMMANDER NAME 1')).toBeGreaterThan(l.canvas.W);
    expect(line().text).toMatch(/^COMMAND\w*\. ELIMINATED #5 BY COMMAND\w*\.$/);
    expect(line().textW).toBeLessThanOrEqual(l.canvas.W - 6);
    f.state.alerts.length = 0;
    f.frame();
    expect(line().y).toBe(l.feed.y);
  });
});

describe('Exile arrow on a landscape phone', () => {
  it('goes as soon as part of the Derelict Core shows above the build panel', () => {
    const f = open('phone', 2250, 1026, 3);
    f.state.focus = viewFocus({ screenW: 2250, screenH: 1026, hudScale: f.state.hudScale, layout: 'phone', leftHanded: false });
    site(f, 50, 50);
    push(f, exile());
    const l = f.hud.layout as PhoneLayout;
    const arrow = () => f.hud['common']!.arrow.shown;
    // The site's middle on the panel's top edge: its upper half is in plain view.
    f.state.camera.x = 52 * 16;
    f.state.camera.y = 52 * 16;
    const down = (l.buildPanel.y - l.focus.y) / f.hud.ctx.worldScale();
    f.state.camera.y -= Math.round(down);
    f.frame();
    expect(f.hud.ctx.worldToHud(52 * 16, 52 * 16)!.y).toBeGreaterThan(l.clearArea.y + l.clearArea.h);
    expect(arrow()).toBeNull();
    // Another three tiles up: all of it is behind the panel.
    f.state.camera.y -= 48;
    f.frame();
    expect(arrow()).not.toBeNull();
  });
});

describe('HUD ↔ world', () => {
  it('puts the camera’s point on the layout’s focus (D-CLIENT-34)', () => {
    for (const [, layout, w, h, dpr] of SCREENS) {
      const f = open(layout, w, h, dpr);
      const l = f.hud.layout as DesktopLayout | PhoneLayout;
      f.state.focus = viewFocus({ screenW: w, screenH: h, hudScale: f.state.hudScale, layout, leftHanded: false });
      f.state.camera.x = 333;
      f.state.camera.y = 222;
      const p = f.hud.ctx.worldToHud(333, 222)!;
      expect(p.x).toBeCloseTo(l.focus.x, 6);
      expect(p.y).toBeCloseTo(l.focus.y, 6);
      const q = f.hud.ctx.hudToWorld(l.focus.x + 10, l.focus.y - 7)!;
      const back = f.hud.ctx.worldToHud(q.x, q.y)!;
      expect(back.x).toBeCloseTo(l.focus.x + 10, 6);
      expect(back.y).toBeCloseTo(l.focus.y - 7, 6);
    }
  });

  it('worldToHud is the inverse of hudToWorld at every zoom, and null in Tactical View', () => {
    for (const [, layout, w, h, dpr] of SCREENS) {
      const f = open(layout, w, h, dpr);
      const { ctx } = f.hud;
      f.state.camera.x = 333;
      f.state.camera.y = 222;
      for (const zoom of [1, 2, 3, 4]) {
        f.state.camera.zoom = zoom;
        for (const [x, y] of [
          [0, 0],
          [50, 77],
          [200, 13],
        ]) {
          const p = ctx.hudToWorld(x, y)!;
          const q = ctx.worldToHud(p.x, p.y)!;
          expect(q.x).toBeCloseTo(x, 6);
          expect(q.y).toBeCloseTo(y, 6);
        }
        expect(ctx.worldScale()).toBeGreaterThan(0);
      }
      f.state.camera.zoom = 0;
      expect(ctx.worldToHud(0, 0)).toBeNull();
      expect(ctx.worldScale()).toBe(0);
    }
  });
});

describe('SPC tab light', () => {
  it('is on for a power you can start, not for a Relaunch already under way', () => {
    for (const [, layout, w, h, dpr] of [SCREENS[0], SCREENS[2]]) {
      const f = open(layout, w, h, dpr);
      const muted = () => (f.hud['desktop'] ? f.hud['desktop'].sidebar['tabs'][7] : f.hud.phone!['cats'][7]).muted;
      const rich = (v: ViewSnapshot) => {
        v.you.cash = 5_000_000;
        v.you.materials.steel = 200_000;
      };
      push(f, rich);
      expect(muted()).toBe(false);
      push(f, (v) => {
        rich(v);
        relaunch('prep', 15)(v);
      });
      expect(muted()).toBe(true);
    }
  });
});

describe('radar', () => {
  it('shows the frame of the Tactical View while the whole map is on screen (D-CLIENT-46)', () => {
    const f = open('desktop', 1920, 1080, 1);
    const { camera } = f.state;
    const { mapW, mapH } = f.client.info!;
    camera.x = camera.y = 500;
    camera.lastZoom = 4;
    const sides = () => {
      f.frame();
      return f.hud['desktop']!.sidebar['radar']['cam'].sides.map((s) => [s.x, s.y, s.width, s.height]);
    };
    const { screen, focus, hudScale, layout } = f.state;
    f.state.focus = focus ?? viewFocus({ screenW: screen.w, screenH: screen.h, hudScale, layout, leftHanded: false });
    camera.zoom = 4;
    const close = sides();
    camera.zoom = 0;
    camera.map = mapView({ screenW: screen.w, screenH: screen.h, hudScale, layout, leftHanded: false }, mapW, mapH);
    camera.tacticalPx = camera.map.k;
    expect(camera.map.still).toBe(true);
    expect(sides()).toEqual(close);
  });

  it('frames the map on screen: centred on the camera, without what the sidebar hides', () => {
    for (const layout of ['desktop', 'tablet'] as const) {
      const f = open(layout, 1920, 1080, 1);
      f.state.focus = viewFocus({ screenW: 1920, screenH: 1080, hudScale: f.state.hudScale, layout, leftHanded: false });
      f.state.camera.zoom = 4;
      f.state.camera.x = 32 * 16;
      f.state.camera.y = 32 * 16;
      push(f);
      const radar = f.hud['desktop']!.sidebar['radar'];
      const [t, b, le, r] = radar['cam'].sides;
      const g = radar['geom'];
      const { mapW, mapH } = f.client.info!;
      const tl = radarToWorld(g, le.x, t.y, mapW, mapH);
      const br = radarToWorld(g, r.x + 1, b.y + 1, mapW, mapH);
      // One radar px is a few world px: allow two of them.
      const px = (2 * 16) / g.k;
      expect(Math.abs((tl.x + br.x) / 2 - 32 * 16)).toBeLessThanOrEqual(px);
      expect(Math.abs((tl.y + br.y) / 2 - 32 * 16)).toBeLessThanOrEqual(px);
      expect(Math.abs(br.x - tl.x - (1920 - 128 * f.state.hudScale) / 4)).toBeLessThanOrEqual(2 * px);
    }
  });

  it('frames where a Relaunch comes down and blinks a Core whose thrusters burn', () => {
    const f = open('desktop', 1280, 720, 1);
    const radar = f.hud['desktop']!.sidebar['radar'];
    radar.forceOnline = true;
    /** Colours seen at a tile over two seconds (the composite redraws and blinks). */
    const seen = (tx: number, ty: number, edit?: (v: ViewSnapshot) => void) => {
      push(f, edit);
      const out = new Set<number>();
      for (let i = 0; i < 40; i++) {
        f.frame(50);
        const g = radar['geom'];
        out.add(PALETTE_RGBA32.indexOf(radar['buf32'][Math.floor(ty / g.k) * g.tw + Math.floor(tx / g.k)]));
      }
      return out;
    };
    for (let i = 0; i < 30; i++) f.frame(50); // the boot-up scan
    const prep = (v: ViewSnapshot) => {
      relaunch('prep', 15)(v);
      v.structures[0].flags |= SF.THRUSTERS;
    };
    // The spot (40, 30): its frame runs one texel outside the footprint; the Core at (4, 4).
    expect(seen(39, 29, prep).has(P.aquaLight)).toBe(true);
    expect(seen(5, 5, prep).has(P.orange)).toBe(true);
    expect(seen(39, 29).has(P.aquaLight)).toBe(false);
    expect(seen(5, 5).has(P.orange)).toBe(false);
    // The Derrick of an Overcharge Surge at (50, 50): framed as soon as it is announced, lit up while it pays more.
    const surge = (from: number) => (v: ViewSnapshot) => void (v.you.surge = { tx: 50, ty: 50, w: 2, h: 2, from: v.tick + from, until: v.tick + from + 1800 });
    expect([seen(49, 49, surge(600)).has(P.lavender), seen(50, 50, surge(600)).has(P.white)]).toEqual([true, false]);
    expect([seen(49, 49, surge(0)).has(P.lavender), seen(50, 50, surge(0)).has(P.white)]).toEqual([true, true]);
    expect(seen(49, 49, surge(-1800)).has(P.lavender)).toBe(false);
  });
});

describe('the zones of an Afterlife Vote (D-CLIENT-47)', () => {
  it('are their letters on the radar, on ink, the one in the lead brighter', () => {
    const f = open('desktop', 1280, 720, 1);
    const radar = f.hud['desktop']!.sidebar['radar'];
    radar.forceOnline = true;
    for (let i = 0; i < 30; i++) f.frame(50); // the boot-up scan
    const spots = [[50, 12], [20, 40], [45, 50]];
    push(f, (v) => (v.you.vote = { until: v.tick + 600, zones: spots.map(([x, y], i) => ({ x: (x + 0.5) * 4096, y: (y + 0.5) * 4096, votes: [1, 3, 0][i] })), mine: -1 }));
    for (let i = 0; i < 6; i++) f.frame(50);
    const g = radar['geom'];
    const sign = ([tx, ty]: number[], color: number) => {
      const rows: string[] = [];
      for (let y = -3; y <= 3; y++) {
        rows.push([-2, -1, 0, 1, 2].map((x) => PALETTE_RGBA32.indexOf(radar['buf32'][(Math.floor(ty / g.k) + y) * g.tw + Math.floor(tx / g.k) + x])).map((c) => (c === color ? '#' : c === P.ink ? '.' : '?')).join(''));
      }
      return rows;
    };
    expect(sign(spots[0], P.amber)).toEqual(['.....', '.#.#.', '.#.#.', '..#..', '.#.#.', '.#.#.', '.....']);
    expect(sign(spots[1], P.yellow)).toEqual(['.....', '.#.#.', '.#.#.', '..#..', '..#..', '..#..', '.....']);
    expect(sign(spots[2], P.amber)).toEqual(['.....', '.###.', '...#.', '..#..', '.#...', '.###.', '.....']);
  });
});

describe('the Derrick of an Overcharge Surge (D-CLIENT-45)', () => {
  it('says when it pays more and for how long, whoever has it; the others don\'t', () => {
    const f = open('desktop', 1280, 720, 1);
    const well = (id: number, owner: number, tx: number) => struct(id, owner, 'derrick', tx, 30, 2, 2, { hp: 2000, maxHp: 2000 });
    const says = (id: number, owner: number, from: number) => {
      push(f, (v) => {
        v.structures.push(well(90, owner, 30), well(91, owner, 40));
        v.you.surge = { tx: 30, ty: 30, w: 2, h: 2, from: v.tick + from, until: v.tick + from + 1800 };
      });
      f.client.intents.emit({ t: 'Select', id });
      f.frame();
      return [f.hud['desktop']!.selection['info'].text, entitySpec(f.hud.ctx, f.client.structures.get(id)!, false).lines!.map((l) => l.text).find((t) => t.includes('SURGE')) ?? ''];
    };
    for (const owner of [-1, 0, 1]) {
      expect(says(90, owner, 24 * 20)).toEqual(['HP 2,000/2,000  SURGE IN 0:24', 'POWER SURGE IN 0:24: PAYS $30/S FOR 1:30']);
      expect(says(90, owner, -18 * 20)).toEqual(['HP 2,000/2,000  PAYS $30/S: 1:12', 'POWER SURGE: PAYS $30/S FOR ANOTHER 1:12']);
      expect(says(90, owner, -1800)).toEqual(['HP 2,000/2,000', '']);
      expect(says(91, owner, 0)).toEqual(['HP 2,000/2,000', '']);
    }
    expect(alertText('surge')).toBe('POWER SURGE');
  });
});

describe('who is in a building or aboard (§11.9, D-CLIENT-58)', () => {
  const inside = (id: number, owner: number, def: string, host: number) => ({ ...unit(id, owner, def, 30, 30, UF.OWN | UF.INSIDE), inside: host });
  /** The panel's two lines, and what the info card says about it before its description. */
  function says(edit: (v: ViewSnapshot) => void) {
    const f = open('desktop', 1280, 720, 1);
    f.client.info!.players.push({ ...f.client.info!.players[1], id: 2, name: 'Pal', team: 0 });
    push(f, edit);
    f.client.intents.emit({ t: 'Select', id: 80 });
    f.frame();
    const p = f.hud['desktop']!.selection;
    const x = f.client.structures.get(80) ?? f.client.units.get(80)!;
    const card = entitySpec(f.hud.ctx, x, f.client.units.has(80)).lines!.map((l) => l.text);
    return [p['name'].text, p['info'].text.replace(/^HP [\d,/]+ */, ''), card[0], ...card.slice(2).filter((l) => /GARRISON|MANNED|ABOARD/.test(l) && l === l.toUpperCase())];
  }
  const keep = (owner: number, o: Partial<StructureView> = {}, ...men: UnitView[]) => (v: ViewSnapshot) => {
    v.structures.push(struct(80, owner, 'keep', 30, 30, 3, 3, o));
    v.units.push(...men);
  };

  it('of your side how many, and how much room there is', () => {
    expect(says(keep(0))).toEqual(['KEEP', 'GARRISON 0/10', 'YOURS', 'GARRISON 0/10']);
    expect(says(keep(0, { men: 3, flags: SF.MANNED }))).toEqual(['KEEP', 'GARRISON 3/10', 'YOURS', 'GARRISON 3/10']);
    expect(says(keep(2, { men: 2, flags: SF.MANNED }))).toEqual(['ALLY KEEP', 'GARRISON 2/10', 'ALLY PAL', 'GARRISON 2/10']);
    expect(says(keep(0, { state: 'building', progress: 500 }))).toEqual(['KEEP', 'BUILDING 50%', 'YOURS']);
    expect(says((v) => v.structures.push(struct(80, 0, 'barracks', 30, 30, 2, 3)))).toEqual(['BARRACKS', '', 'YOURS']);
  });

  it('of an enemy\'s that somebody is', () => {
    expect(says(keep(1, { flags: SF.MANNED }))).toEqual(['ENEMY KEEP', 'MANNED', 'ENEMY FOE', 'MANNED']);
    expect(says(keep(1))).toEqual(['ENEMY KEEP', '', 'ENEMY FOE']);
  });

  it('one that is nobody\'s: who holds it, or that there is room', () => {
    expect(says(keep(-1))).toEqual(['KEEP', 'GARRISON 0/10', 'NEUTRAL', 'GARRISON 0/10']);
    expect(says(keep(-1, { men: 1, holder: 0, flags: SF.MANNED }))).toEqual(['KEEP', 'GARRISON 1/10', 'HELD BY YOU', 'GARRISON 1/10']);
    expect(says(keep(-1, { men: 4, holder: 2, flags: SF.MANNED }))).toEqual(['ALLY KEEP', 'GARRISON 4/10', 'HELD BY ALLY PAL', 'GARRISON 4/10']);
    expect(says(keep(-1, { holder: 1, flags: SF.MANNED }))).toEqual(['ENEMY KEEP', 'MANNED', 'HELD BY ENEMY FOE', 'MANNED']);
  });

  it('aboard a transport of yours: the slots they take', () => {
    const lifter = (owner: number, ...men: UnitView[]) => (v: ViewSnapshot) => void v.units.push(unit(80, owner, 'skylifter', 30, 30, UF.SELECTABLE), ...men);
    expect(says(lifter(0))).toEqual(['SKYLIFTER', 'ABOARD 0/8', 'YOURS', 'ABOARD 0/8']);
    expect(says(lifter(0, inside(81, 0, 'rifleman', 80), inside(82, 0, 'rifleman', 80)))[1]).toBe('ABOARD 2/8');
    // A vehicle fills it.
    expect(says(lifter(0, inside(81, 0, 'gun_buggy', 80)))[1]).toBe('ABOARD 8/8');
    // Only its owner knows.
    expect([says(lifter(2)).slice(1), says(lifter(1)).slice(1)]).toEqual([['', 'ALLY PAL'], ['', 'ENEMY FOE']]);
    expect(says((v) => void v.units.push(unit(80, 0, 'rifleman', 30, 30, UF.SELECTABLE)))).toEqual(['RIFLEMAN', '', 'YOURS']);
    // The same bit means something else on a unit.
    expect(says((v) => void v.units.push(unit(80, 1, 'rifleman', 30, 30, SF.MANNED)))).toEqual(['ENEMY RIFLEMAN', '', 'ENEMY FOE']);
  });

  it('a unit\'s line lies clear of its buttons and its icons, however much there is to say', () => {
    for (const [layout, w, h, dpr] of [['desktop', 1280, 720, 1], ['tablet', 1180, 820, 2]] as const) {
      const f = open(layout, w, h, dpr);
      push(f, (v) => {
        const lifter = unit(80, 0, 'skylifter', 30, 30, UF.OWN | UF.SELECTABLE);
        v.units.push({ ...lifter, hp: 1340, maxHp: 1340, rank: 2 }, inside(81, 0, 'gun_buggy', 80));
      });
      f.client.intents.emit({ t: 'Select', id: 80 });
      f.frame();
      const p = f.hud['desktop']!.selection;
      const line = texts(f).find((t) => t.text === 'HP 1,340/1,340  ABOARD 8/8')!.r;
      for (const s of ['aggressive', 'guard', 'hold', 'hold_fire']) {
        const r = region(f, `stance-${s}`);
        expect([r.active, overlaps(line, r)], `${layout} ${s}`).toEqual([true, false]);
      }
      expect(p['status'].view.visible).toBe(true);
      expect(p['status'].view.y).toBeGreaterThan(line.y + line.h);
    }
  });

  it('one that is nobody\'s has the colours of whoever holds it, and changes with them', () => {
    const f = open('desktop', 1280, 720, 1);
    const { player, ctx } = { player: f.client.info!.players[1], ctx: f.hud.ctx };
    f.client.info!.players.push({ ...player, id: 2, name: 'Pal', team: 0, color: 2 }, { ...player, id: 3, name: 'Third', team: 3, color: 3 });
    const p = f.hud['desktop']!.selection;
    const look = (holder: number, men = 0) => {
      push(f, keep(-1, { holder, men, flags: holder < 0 ? 0 : SF.MANNED }));
      f.client.intents.emit({ t: 'Select', id: 80 });
      f.frame();
      const card = entitySpec(ctx, f.client.structures.get(80)!, false).lines![0];
      const picture = [-1, 0, 1, 2, 3].find((pid) => getArt().frame(cameoKey('keep'), 'idle', 0, 0, ctx.rampOf(pid))!.texture === p['portrait'].texture);
      return [picture, p['name'].text, p['name']['color'], card.text, card.color];
    };
    expect(look(-1)).toEqual([-1, 'KEEP', ctx.teamInk(-1), 'NEUTRAL', INK.dim]);
    expect(look(1)).toEqual([1, 'ENEMY KEEP', ctx.teamInk(1), 'HELD BY ENEMY FOE', ctx.teamInk(1)]);
    // The same words but for the name.
    expect(look(3)).toEqual([3, 'ENEMY KEEP', ctx.teamInk(3), 'HELD BY ENEMY THIRD', ctx.teamInk(3)]);
    expect(look(2, 4)).toEqual([2, 'ALLY KEEP', ctx.teamInk(2), 'HELD BY ALLY PAL', ctx.teamInk(2)]);
    expect(look(0, 4)).toEqual([0, 'KEEP', ctx.teamInk(0), 'HELD BY YOU', INK.good]);
    expect(new Set([-1, 0, 1, 2, 3].map((pid) => ctx.teamInk(pid))).size).toBe(5);
  });

  it('the line changes with every one who gets in or out', () => {
    const f = open('desktop', 1280, 720, 1);
    const line = (men: number) => {
      push(f, keep(0, { men, flags: men ? SF.MANNED : 0 }));
      return f.hud['desktop']!.selection['info'].text.replace(/^HP [\d,/]+ */, '');
    };
    line(0);
    f.client.intents.emit({ t: 'Select', id: 80 });
    expect([1, 2, 0].map(line)).toEqual(['GARRISON 1/10', 'GARRISON 2/10', 'GARRISON 0/10']);
  });

  it('on the radar one that is nobody\'s has the colour of whoever holds it', () => {
    const f = open('desktop', 1280, 720, 1);
    const radar = f.hud['desktop']!.sidebar['radar'];
    radar.forceOnline = true;
    for (let i = 0; i < 30; i++) f.frame(50); // the boot-up scan
    const ink = (holder: number) => {
      push(f, keep(-1, { holder }));
      for (let i = 0; i < 6; i++) f.frame(50);
      const g = radar['geom'];
      return PALETTE_RGBA32.indexOf(radar['buf32'][Math.floor(31 / g.k) * g.tw + Math.floor(31 / g.k)]);
    };
    expect([ink(-1), ink(0), ink(1)]).toEqual([P.lavGrey, f.hud.ctx.rampOf(0).indices[3], f.hud.ctx.rampOf(1).indices[2]]);
  });
});

describe('what a unit runs on (§15.5, D-CLIENT-65)', () => {
  /** A unit of the Voltwrights is selected: the line in the panel, how it goes on beside the icons, and what its card says about it. */
  function says(def: string, o: Partial<UnitView> = {}, power: Partial<PowerView> = {}, owner = 0, on: Parameters<typeof open> = ['desktop', 1280, 720, 1]) {
    const f = open(...on);
    const { players } = f.client.info!;
    for (const p of players) p.faction = 'voltwrights';
    players.push({ ...players[1], id: 2, name: 'Pal', team: 0 });
    push(f, (v) => {
      const { hp } = unitDef(def);
      v.units.push({ ...unit(80, owner, def, 30, 30, UF.SELECTABLE), hp, maxHp: hp, ...o });
      Object.assign(v.you.power, power);
    });
    f.client.intents.emit({ t: 'Select', id: 80 });
    f.frame();
    const p = f.hud['desktop']!.selection;
    const card = entitySpec(f.hud.ctx, f.client.units.get(80)!, true).lines!.filter((l) => /BATTERY|DAMAGE/.test(l.text) && l.text === l.text.toUpperCase());
    return { f, p, line: p['info'].text, more: p['more'].text, card: card.map((l) => [l.text, l.color]) };
  }

  it('how full its battery is, and what it means when it is empty', () => {
    const tank = (charge: number) => {
      const { line, more, card } = says('tesla_tank', { charge });
      return [line, more, ...card.flat()];
    };
    expect(tank(83)).toEqual(['HP 750/750  BATTERY 83%', '', 'BATTERY 83%: FILLS UP IN YOUR POWER FIELDS', INK.info]);
    expect(tank(26)[3]).toBe(INK.info);
    expect(tank(25)).toEqual(['HP 750/750  BATTERY 25%', '', 'BATTERY 25%: FILLS UP IN YOUR POWER FIELDS', INK.warn]);
    expect(tank(0)).toEqual(['HP 750/750  BATTERY EMPTY', '', 'BATTERY EMPTY: 50% SLOWER TO MOVE AND FIRE UNTIL IT IS BACK IN A POWER FIELD', INK.bad]);
    // One that has none, or of which nobody tells you.
    expect(tank(-1)).toEqual(['HP 750/750', '']);
    // An ally's, for somebody whose own units run on something else.
    const { f } = says('tesla_tank', { charge: 0 }, {}, 2);
    f.client.info!.players[0].faction = 'plunder';
    expect(entitySpec(f.hud.ctx, f.client.units.get(80)!, true).lines!.map((l) => l.text).find((t) => t.startsWith('BATTERY'))).toContain(': 50% SLOWER');
  });

  it('the panel keeps up with it, and with the icons beside it', () => {
    const { f, p } = says('thunder_walker', { charge: 83 }, { gen: 520_000, demand: 100_000 });
    const walker = f.client.units.get(80)!;
    const now = (o: Partial<UnitView>, gen = 520) => {
      push(f, (v) => {
        v.units.push({ ...walker, ...o });
        v.you.power = { ...v.you.power, gen: gen * 1000, demand: 100_000 };
      });
      f.frame();
      return [p['info'].text, p['more'].text];
    };
    expect(now({ charge: 82 })).toEqual(['HP 3,200/3,200  BATTERY 82%', '+42% DAMAGE']);
    expect(now({ charge: 82 }, 300)).toEqual(['HP 3,200/3,200  BATTERY 82%', '+20% DAMAGE']);
    const at = () => texts(f).find((t) => t.text === '+20% DAMAGE')!.r;
    const was = at();
    now({ charge: 82, status: 1 << STATUS_BITS.indexOf('overcharged') }, 300);
    expect(at().x).toBeGreaterThanOrEqual(was.x + 9);
    // As many as there is room for: then what there is to say is cut, and doesn't run out of the panel.
    now({ charge: 82, rank: 3, status: (1 << STATUS_BITS.length) - 1, flags: walker.flags | UF.DEPLOYED }, 300);
    const more = texts(f).find((t) => t.text === p['more'].text)!.r;
    const panel = region(f, 'selection');
    expect(more.x).toBeGreaterThan(was.x + 80);
    expect(more.x + more.w).toBeLessThanOrEqual(panel.x + panel.w - 3);
  });

  it('how much harder a Thunder Walker hits because of your surplus', () => {
    const at = (gen: number, demand: number, owner = 0) => {
      const { line, more, card } = says('thunder_walker', { charge: 100 }, { gen: gen * 1000, demand: demand * 1000 }, owner);
      return [line, more, ...card.slice(1).flat()];
    };
    const about = 'DAMAGE: 1% FOR EVERY 10 PU/S OF SURPLUS POWER, 60% AT MOST';
    expect(at(520, 100)).toEqual(['HP 3,200/3,200  BATTERY 100%', '+42% DAMAGE', `+42% ${about}`, INK.good]);
    expect(at(100, 100).slice(1)).toEqual(['+0% DAMAGE', `+0% ${about}`, INK.dim]);
    expect(at(2000, 100)[1]).toBe('+60% DAMAGE');
    // How much power an ally has you aren't told.
    expect(at(520, 100, 2).slice(1)).toEqual(['']);
  });

  it('how much harder an Arclight hits because of its comrades (D-FAC-43)', () => {
    const at = (owner: number, ...others: [def: string, tx: number, owner?: number][]) => {
      const { f, p } = says('arclight', { charge: 100 }, {}, owner);
      const lamp = f.client.units.get(80)!;
      push(f, (v) => v.units.push(lamp, ...others.map(([def, tx, o = owner], i) => unit(81 + i, o, def, tx, 30))));
      f.frame();
      const card = entitySpec(f.hud.ctx, f.client.units.get(80)!, true).lines!.filter((l) => /^\+\d+% DAMAGE/.test(l.text));
      return [p['info'].text, p['more'].text, ...card.flatMap((l) => [l.text, l.color])];
    };
    const about = 'DAMAGE: 20% FOR EVERY OTHER ELECTRIC UNIT WITHIN 3 TILES, 100% AT MOST';
    expect(at(0)).toEqual(['HP 320/320  BATTERY 100%', '+0% DAMAGE', `+0% ${about}`, INK.dim]);
    expect(at(0, ['coil_rover', 31], ['arc_trooper', 28], ['tesla_tank', 33], ['coil_rover', 34], ['linesman', 30], ['coil_rover', 29, 1]).slice(1)).toEqual(['+60% DAMAGE', `+60% ${about}`, INK.good]);
    // An enemy's, or an ally's: that is theirs to know.
    expect(at(1, ['coil_rover', 31]).slice(1)).toEqual(['']);
  });

  it('what doesn\'t fit beside it goes on in the row of the icons, clear of them and of the buttons', () => {
    for (const on of [['desktop', 1280, 720, 1], ['tablet', 1180, 820, 2]] as Parameters<typeof open>[]) {
      const { f, p } = says('tesla_tank', { charge: 100, flags: UF.OWN | UF.SELECTABLE | UF.DEPLOYED, rank: 2, status: 1 << STATUS_BITS.indexOf('overcharged') }, {}, 0, on);
      expect([p['info'].text, p['more'].text]).toEqual(['HP 750/750  BATTERY 100%', 'DEPLOYED']);
      const [line, more] = ['HP 750/750  BATTERY 100%', 'DEPLOYED'].map((t) => texts(f).find((x) => x.text === t)!.r);
      const icons = p['status'].view;
      expect([more.y > line.y + line.h, more.x >= icons.x + 2 * 9, more.x < icons.x + 2 * 9 + 8], on[0]).toEqual([true, true, true]);
      for (const name of ['stance-aggressive', 'ability-Z', 'order-stop']) expect(overlaps(more, region(f, name)), `${on[0]} ${name}`).toBe(false);
    }
    // The next one has nothing more to say.
    const { f, p } = says('tesla_tank', { charge: 100, flags: UF.OWN | UF.SELECTABLE | UF.DEPLOYED });
    f.client.intents.emit({ t: 'Select', id: 2 });
    f.frame();
    expect(p['more'].text).toBe('');
    // Nor has a group.
    f.client.intents.emit({ t: 'Select', id: 80 });
    f.frame();
    expect(texts(f).map((t) => t.text)).toContain('DEPLOYED');
    f.client.intents.emit({ t: 'Select', id: 2, add: true });
    f.frame();
    expect(texts(f).map((t) => t.text)).not.toContain('DEPLOYED');
  });
});

describe('the power readout', () => {
  /** What it says when it is read, as that faction, with this much power on the Main Grid (PU/s, PU). */
  const reads = (layout: Layout, w: number, h: number, dpr: number, faction: 'voltwrights' | 'plunder', gen: number, demand: number, stored = 0, cap = 0) => {
    const f = open(layout, w, h, dpr);
    f.client.info!.players[0].faction = faction;
    push(f, (v) => void (v.you.power = { gen: gen * 1000, demand: demand * 1000, stored: stored * 1000, cap: cap * 1000, satisfaction: Math.min(1000, Math.floor((1000 * gen) / demand)) }));
    return { f, says: tip(f, 'power') };
  };
  const pc = (...a: Parameters<typeof reads> extends [Layout, number, number, number, ...infer R] ? R : never) => reads('desktop', 1280, 720, 1, ...a).says;

  it('says what is made, used and stored; the Voltwrights\' what the rest brings in (§15.5)', () => {
    expect(pc('plunder', 100, 40)).toEqual(['POWER 100%', 'GEN 100 PU/S', 'USE 40 PU/S']);
    expect(pc('plunder', 30, 40, 200, 1000)).toEqual(['POWER 75%', 'GEN 30 PU/S', 'USE 40 PU/S', 'BATTERY 200/1000']);
    expect(pc('voltwrights', 100, 32)).toEqual(['POWER 100%', 'GEN 100 PU/S', 'USE 32 PU/S', 'SURPLUS SOLD: $6.8/S ($15 AT MOST)']);
    expect(pc('voltwrights', 400, 100)[3]).toBe('SURPLUS SOLD: $15/S ($15 AT MOST)');
    expect(pc('voltwrights', 83.37, 0.5)[3]).toBe('SURPLUS SOLD: $8.3/S ($15 AT MOST)');
    expect(pc('voltwrights', 100, 32, 200, 1000).slice(3)).toEqual(['BATTERY 200/1000', 'SURPLUS SOLD: ONCE THE BATTERIES ARE FULL']);
    expect(pc('voltwrights', 30, 40)[3]).toBe('SURPLUS SOLD: $0/S ($15 AT MOST)');
  });

  it('can be read on a phone, too: hold a finger on it', () => {
    const { f, says } = reads('phone', 1170, 1992, 3, 'voltwrights', 100, 32);
    expect(says).toHaveLength(4);
    hold(f, 'power');
    expect(texts(f).map((t) => t.text)).toEqual(expect.arrayContaining(['GEN 100 PU/S']));
  });
});

describe('a selected Energy Barrier emitter (D-CLIENT-42)', () => {
  const post = (id: number, tx: number) => struct(id, 0, 'energy_barrier', tx, 30, 1, 1, { hp: 600, maxHp: 600 });
  const mid = (t: number) => (t + 0.5) * SUB_PER_TILE;

  it('says why it holds no beam, without being cut off, and nothing while it holds one', () => {
    const f = open('desktop', 1280, 720, 1);
    const line = () => f.hud['desktop']!.selection['info'].text;
    const card = () => entitySpec(f.hud.ctx, f.client.structures.get(80)!, false).lines!.map((l) => l.text).filter((t) => t.includes('BEAM'));
    push(f, (v) => v.structures.push(post(80, 30)));
    f.client.intents.emit({ t: 'Select', id: 80 });
    f.frame();
    expect(line()).toBe('HP 600/600  NEEDS A 2ND IN LINE');
    expect(card()).toEqual(['NO BEAM: PLACE ANOTHER EMITTER IN LINE, UP TO 6 TILES AWAY']);
    push(f, (v) => v.structures.push(post(80, 30), post(81, 34)));
    expect(line()).toBe('HP 600/600  BEAM DOWN');
    expect(card()).toEqual(['BEAM DOWN: BOTH EMITTERS NEED POWER AND A CLEAR LINE']);
    push(f, (v) => {
      v.structures.push(post(80, 30), post(81, 34));
      v.you.beams = [{ owner: 0, x0: mid(30), y0: mid(30), x1: mid(34), y1: mid(30), since: 0 }];
    });
    expect(line()).toBe('HP 600/600');
    expect(card()).toEqual([]);
  });
});

describe('a Capacitor Bank (§15.5)', () => {
  it('says how much is in it: yours on the panel, of how much in its card; of anybody else nothing', () => {
    const f = open('desktop', 1280, 720, 1);
    const says = (o: Partial<StructureView>) => {
      push(f, (v) => {
        v.structures.push(struct(80, 0, 'capacitor_bank', 30, 30, 3, 3, { hp: 900, maxHp: 900, ...o }));
        v.you.charge = !o.owner ? { 80: 12_300 } : {};
      });
      f.client.intents.emit({ t: 'Select', id: 80 });
      f.frame();
      return [f.hud['desktop']!.selection['info'].text.replace(/^HP [\d,/]+ */, ''), entitySpec(f.hud.ctx, f.client.structures.get(80)!, false).lines!.map((l) => l.text).filter((t) => /HOLDS/.test(t)).join()];
    };
    expect(says({})).toEqual(['12,300 PU', 'HOLDS 12,300 OF 20,000 PU']);
    expect(says({ owner: 1, flags: SF.HOSTILE })).toEqual(['', '']);
    expect(says({ state: 'building', progress: 400 })).toEqual(['BUILDING 40%', '']);
  });
});

describe('a selected Shield Projector (D-CLIENT-61)', () => {
  it('says how strong its shield is, when a broken one is back, or that it has no power', () => {
    const f = open('desktop', 1280, 720, 1);
    const says = (o: Partial<StructureView>) => {
      let tick = 0;
      push(f, (v) => {
        tick = v.tick;
        v.structures.push(struct(80, 0, 'shield_projector', 30, 30, 3, 3, { hp: 2250, maxHp: 2250, ...o, ...(o.shield! < 0 ? { shield: o.shield! - v.tick } : null) }));
      });
      expect(tick).toBeGreaterThan(0);
      f.client.intents.emit({ t: 'Select', id: 80 });
      f.frame();
      const info = f.hud['desktop']!.selection['info'];
      return [info.text.replace(/^HP [\d,/]+ */, ''), info['segs']!.at(-1)!.color, entitySpec(f.hud.ctx, f.client.structures.get(80)!, false).lines!.map((l) => l.text).filter((t) => t.includes('SHIELD')).join()];
    };
    const mine = SF.OWN;
    expect(says({ shield: 2310, flags: mine | SF.SHIELD })).toEqual(['SHIELD 2,310', INK.info, 'SHIELD 2,310/2,500: TAKES ENEMY FIRE WITHIN 7 TILES']);
    expect(says({ shield: -159, flags: mine })).toEqual(['SHIELD BACK 0:08', INK.warn, 'SHIELD BROKEN: BACK IN 0:08']);
    for (const shield of [2500, 0]) expect(says({ shield, flags: mine })).toEqual(['SHIELD DOWN', INK.warn, 'SHIELD DOWN: NO POWER']);
    expect(says({ shield: 2500, flags: mine, state: 'building', progress: 400 })).toEqual(['BUILDING 40%', INK.info, '']);
    expect(says({ shield: 0, def: 'spark', flags: mine })).toEqual(['HP 2,250/2,250', INK.text, ''].map((x, i) => (i ? x : '')));
    // Of an enemy's as well, and before anything else: a weak Grid mends it more slowly, but it holds.
    expect(says({ shield: 40, owner: 1, flags: SF.HOSTILE | SF.SHIELD })[0]).toBe('SHIELD 40');
    expect(says({ shield: 1200, flags: mine | SF.SHIELD | SF.LOW_POWER })[0]).toBe('SHIELD 1,200');
    expect(says({ shield: 1200, flags: mine | SF.LOW_POWER | SF.ISOLATED })[0]).toBe('SHIELD DOWN');
    expect(says({ shield: 0, def: 'spark', flags: mine | SF.LOW_POWER })[0]).toBe('LOW POWER');
  });
});

describe('Mass Drivers and outposts (D-CLIENT-43)', () => {
  const driver = (id: number, tx: number, o: Partial<StructureView> = {}) => struct(id, 0, 'mass_driver', tx, 20, 3, 3, { hp: 900, maxHp: 900, ...o });
  const away = { gridId: 80, flags: SF.OWN | SF.ISOLATED };
  const holds = (items: OutpostView['items']) => (v: ViewSnapshot) => void (v.you.outposts = [{ gridId: 80, items }]);
  /** The panel's two lines and the info card for structure `id`. */
  function says(id: number, list: StructureView[], ...edits: ((v: ViewSnapshot) => void)[]) {
    const f = open('desktop', 1280, 720, 1);
    push(f, (v) => {
      v.structures.push(...list);
      v.you.storageCap = 500_000;
      for (const e of edits) e(v);
    });
    f.client.intents.emit({ t: 'Select', id });
    f.frame();
    const p = f.hud['desktop']!.selection;
    return {
      line: p['info'].text.replace(/^HP [\d,/]+ */, ''),
      /** The info line's pieces with their colours. */
      inks: p['info']['segs']!.map((x) => [x.text.trim(), x.color]),
      detail: p['detail'].visible ? p['detail'].text : '',
      card: entitySpec(f.hud.ctx, f.client.structures.get(id)!, false).lines!.map((l) => l.text),
    };
  }

  it('says who sends to the one at your base', () => {
    const none = says(70, [driver(70, 8)]);
    expect(none.line).toBe('WAITS FOR BUNDLES');
    expect(none.inks).toEqual([['HP 900/900', INK.text], ['WAITS FOR BUNDLES', INK.info]]);
    expect(none.card).toContain('NO DRIVER SENDS HERE YET: BUILD ONE AT AN OUTPOST, UP TO 60 TILES AWAY');
    expect(says(70, [driver(70, 8), driver(80, 30, away)]).line).toBe('1 DRIVER SENDS HERE');
    const two = says(70, [driver(70, 8), driver(80, 30, away), driver(81, 40, { ...away, gridId: 81 })]);
    expect(two.line).toBe('2 DRIVERS SEND HERE');
    expect(two.card).toContain('2 DRIVERS SEND HERE');
  });

  it('says what the one at an outpost sends next, whatever it is', () => {
    const at = (items: OutpostView['items'], ...more: ((v: ViewSnapshot) => void)[]) => says(80, [driver(70, 8), driver(80, 30, away)], holds(items), ...more);
    for (const m of [...MATERIALS.filter((x) => x !== 'water'), 'gold' as const]) {
      expect(at({ [m]: 25 }).line).toBe(`25/40 ${m.toUpperCase()}`);
      expect(at({ [m]: 140 }).line).toBe(`SENDS ${m.toUpperCase()}`);
    }
    const iron = at({ iron: 25, copper: 3 });
    expect(iron.detail).toBe('HOLDS 25 IRON, 3 COPPER');
    expect(iron.card).toContain('SENDS 40 AT A TIME TO YOUR BASE. NEXT: 25/40 IRON');
    expect(iron.card).toContain('HOLDS 25 IRON, 3 COPPER');
    expect(says(80, [driver(70, 8), driver(80, 30, away)]).line).toBe('NOTHING TO SEND');
    const full = at({ iron: 60 }, (v) => void (v.you.materials = { ...v.you.materials, iron: 480_000 }));
    expect(full.line).toBe('BASE FULL: IRON');
    expect(full.card).toContain('YOUR BASE HAS NO ROOM FOR MORE IRON: BUILD DEPOTS THERE');
    expect(full.detail).toBe('HOLDS 60 IRON');
  });

  it('says so when it can reach no other driver', () => {
    const alone = says(80, [driver(80, 30, away)]);
    expect(alone.line).toBe('NO DRIVER IN REACH');
    expect(alone.card).toContain('NOTHING TO SEND TO: BUILD A DRIVER AT YOUR BASE, OR ONE HALFWAY, UP TO 60 TILES AWAY');
  });

  it('shows what an outpost holds on every building there, and none of it on your Main Grid', () => {
    const depot = (o: Partial<StructureView>) => struct(80, 0, 'depot', 30, 20, 2, 2, { hp: 600, maxHp: 600, ...o });
    const out = says(80, [depot(away)], holds({ iron: 1200, copper: 300, gold: 45, coal: 7 }));
    expect(out.line).toBe('ISOLATED');
    expect(out.detail).toBe('HOLDS 1,200 IRON, 300 COPPER +2');
    expect(out.card).toContain('HOLDS 1,200 IRON, 300 COPPER, 45 GOLD, 7 COAL');
    expect(says(80, [depot(away)]).detail).toBe('');
    // A drill's settings make room for it.
    const drill = says(80, [struct(80, 0, 'mechanical_drill', 30, 20, 2, 2, away)], holds({ iron: 12 }));
    expect(drill.detail.split('\n')[0]).toBe('HOLDS 12 IRON');
    expect(drill.detail.split('\n')).toHaveLength(2);
    // What the Grid means nothing to isn't cut off from it: a Derrick pays and a wall stands without. A node links others.
    const line = (def: string, w: number) => says(80, [struct(80, 0, def, 30, 20, w, w, { hp: 100, maxHp: 100, ...away })]);
    for (const [def, w] of [['derrick', 2], ['copper_wall', 1], ['core_tower', 2]] as const) {
      expect(line(def, w).line, def).toBe('');
      expect(line(def, w).card, def).not.toContain('ISOLATED FROM THE GRID');
    }
    expect(line('power_node', 1).line).toBe('ISOLATED');
    expect(line('power_node', 1).card).toContain('ISOLATED FROM THE GRID');
    const home = says(80, [depot({})], holds({ iron: 1200 }));
    expect(home.line + home.detail).toBe('');
  });

  it('has a label for both ends of a lost bundle', () => {
    expect(alertText('bundle_lost')).toBe('SUPPLY BUNDLE LOST');
    expect(alertText('bundle_taken')).toBe('SUPPLIES CAPTURED');
  });
});

describe('a selected Core', () => {
  it('says it is in flight, and is on the ground again once it lands', () => {
    const f = open('desktop', 1280, 720, 1);
    push(f);
    f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    const info = f.hud['desktop']!.selection['info'];
    expect(info.text).toMatch(/^HP 900\/1,000$/);
    push(f, (v) => {
      relaunch('flight', 4)(v);
      v.structures[0].state = 'packed';
      v.structures[0].flags |= SF.FLYING;
    });
    expect(info.text).toMatch(/IN FLIGHT$/);
    push(f);
    expect(info.text).not.toMatch(/IN FLIGHT/);
  });
});
