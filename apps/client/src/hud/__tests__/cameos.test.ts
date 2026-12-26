// Fingers, pencils and mice on the pictures of the build panel (§17.3, §17.4, §18.3): what a held press does, and how
// queued units are taken out again where there is no right mouse button (D-CLIENT-55).
import type { BuildableView, QueueView } from '@fallpoint/shared/net/index';
import type { Container } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { PLAYER_RAMPS } from '@fallpoint/shared/data/palette';
import { CameoCell, type CameoGrid } from '../cameos';
import { cellRect, overlaps, type DesktopLayout, type PhoneLayout, type Rect } from '../layout';
import { emptyCameo } from '../model';
import { SCREENS, b as buildable, setup, texts, view, type Setup } from './helpers';

const FINGER = { pointerType: 'touch' };
const PENCIL = { pointerType: 'pen' };

/** Press the middle of `r`, keep still for `ms`, let go. */
function held(s: Setup, r: Rect, ms: number, o: Record<string, unknown> = {}): void {
  const p = s.at(r);
  s.canvas.fire('pointerdown', p.x, p.y, o);
  s.advance(ms);
  s.frame();
  s.canvas.fire('pointerup', p.x, p.y, o);
  s.frame();
}

/** What that emitted. */
function does(s: Setup, act: () => void): unknown[] {
  s.history.length = 0;
  act();
  return [...s.history];
}

describe('a long press is for fingers and pencils', () => {
  const unitCell = (l: DesktopLayout): Rect => ({ x: l.sidebar.grid.x, y: l.sidebar.grid.y, w: l.sidebar.grid.cellW, h: l.sidebar.grid.cellH });

  it('a slow click of the mouse is a click: on a unit, on a group, on the radar', () => {
    const s = setup();
    const l = s.hud.layout as DesktopLayout;
    s.click(l.sidebar.tabs[4]);
    expect(does(s, () => held(s, unitCell(l), 600))).toEqual([{ t: 'Build', id: 'rifleman', count: 1 }]);
    expect(does(s, () => held(s, unitCell(l), 600, { shiftKey: true }))).toEqual([{ t: 'Build', id: 'rifleman', count: 5 }]);
    expect(does(s, () => held(s, unitCell(l), 600, { button: 2 }))).toEqual([{ t: 'Build', id: 'rifleman', cancel: true }]);
    expect(does(s, () => held(s, l.groups[2], 600))).toEqual([{ t: 'ControlGroup', index: 3, op: 'recall' }]);
    expect(does(s, () => held(s, l.sidebar.radar, 600)).map((i) => (i as { t: string }).t)).toEqual(['PanTo']);
  });

  it('held by a finger or a pencil: a group is assigned, the radar pings, a picture tells about itself', () => {
    for (const o of [FINGER, PENCIL]) {
      const s = setup('tablet', 2388, 1593, 2, 3);
      const l = s.hud.layout as DesktopLayout;
      s.click(l.sidebar.tabs[4], o);
      expect(does(s, () => held(s, l.groups[2], 600, o))).toEqual([{ t: 'ControlGroup', index: 3, op: 'assign' }]);
      expect(does(s, () => held(s, l.sidebar.radar, 600, o)).map((i) => (i as { t: string }).t)).toEqual(['PanTo', 'Ping']);
      expect(does(s, () => held(s, unitCell(l), 600, o))).toEqual([]);
      expect(s.state.infoCard?.defId, o.pointerType).toBe('rifleman');
    }
  });
});

describe('units queued by mistake come out again (D-CLIENT-55)', () => {
  const TOUCH = SCREENS.filter(([layout]) => layout !== 'desktop');
  const ONE_MORE = { t: 'Build', id: 'rifleman', count: 1 };
  const less = (count: number) => ({ t: 'Build', id: 'rifleman', cancel: true, count });

  const gridOf = (s: Setup): CameoGrid => s.hud.phone?.['grid'] ?? s.hud['desktop']!.sidebar.grid;

  /** That screen with the infantry tab open; the Rifleman is the only picture in it. */
  function open([layout, w, h, scale]: (typeof SCREENS)[number]): Setup {
    const s = setup(layout, w, h, layout === 'phone' ? 3 : layout === 'tablet' ? 2 : 1, scale);
    s.client.intents.emit({ t: 'SidebarTab', tab: 'INF' });
    queue(s, 0);
    return s;
  }

  /** The next snapshot: `n` Riflemen queued, the first of them 45% done. */
  function queue(s: Setup, n: number, edit?: (b: BuildableView, q: QueueView) => void): void {
    const v = view(s.client.view!.tick + 1);
    const b = v.you.buildables.find((x) => x.id === 'rifleman')!;
    const q = v.you.queues[0];
    b.queued = n;
    b.progress = n ? 450 : 0;
    q.items = n ? [{ def: 'rifleman', count: n, progress: 450 }] : [];
    edit?.(b, q);
    s.t.views.emit(v);
    s.frame();
  }

  /** Where a part of the Rifleman's picture is drawn (HUD px); null: it isn't. */
  function part(s: Setup, name: string): Rect | null {
    const c = gridOf(s)['cells'][0][name as never] as Container;
    if (!c.visible) return null;
    const g = s.hud.layout!.canvas;
    const r = c.getBounds();
    return { x: (r.x - g.ox) / g.scale, y: (r.y - g.oy) / g.scale, w: r.width / g.scale, h: r.height / g.scale };
  }
  const minus = (s: Setup) => part(s, 'less');
  const picture = (s: Setup, i = 0): Rect => {
    const l = s.hud.layout as DesktopLayout | PhoneLayout;
    return cellRect(l.kind === 'phone' ? l.grid : l.sidebar.grid, i, 0)!;
  };
  /** The left half of it, clear of the minus. */
  const beside = (s: Setup): Rect => ({ ...picture(s), w: 28 });
  const tap = (s: Setup, r: Rect) => does(s, () => s.click(r, FINGER));
  const wait = (s: Setup, ms: number) => {
    s.advance(ms);
    s.frame();
  };

  it.each(TOUCH)('%s %i×%i: a minus on the picture takes one out, held all of them', (...screen) => {
    const s = open(screen as never);
    expect(minus(s)).toBeNull();
    queue(s, 3);
    const m = minus(s)!;
    expect(m).not.toBeNull();
    expect(tap(s, m)).toEqual([less(1)]);
    expect(s.t.sent.at(-1)).toEqual({ t: 'produce_cancel', def: 'rifleman', count: 1 });
    wait(s, 1000);
    expect(does(s, () => held(s, m, 600, FINGER))).toEqual([less(3)]);
    expect(s.t.sent.at(-1)).toEqual({ t: 'produce_cancel', def: 'rifleman', count: 3 });
    wait(s, 1000);
    // The rest of the picture does as before.
    expect(tap(s, beside(s))).toEqual([ONE_MORE]);
    expect(s.state.infoCard).toBeNull();
    // The last one under way can be taken out too; then the minus is gone.
    queue(s, 1);
    expect(minus(s)).toEqual(m);
    queue(s, 0);
    expect(minus(s)).toBeNull();
  });

  it('a PC has the right mouse button for that: no minus there', () => {
    const s = open(SCREENS[0]);
    queue(s, 3);
    expect(minus(s)).toBeNull();
    const right: Rect = { ...picture(s), x: picture(s).x + 40, w: 16 };
    expect(does(s, () => s.click(right))).toEqual([ONE_MORE]);
    expect(does(s, () => s.click(right, { button: 2 }))).toEqual([{ t: 'Build', id: 'rifleman', cancel: true }]);
  });

  it('also when no more can be queued: its Barracks is gone', () => {
    for (const screen of TOUCH) {
      const s = open(screen);
      queue(s, 2, (b) => {
        b.enabled = false;
        b.reason = 'Requires Barracks';
      });
      expect(tap(s, minus(s)!)).toEqual([less(1)]);
      expect(s.state.infoCard).toBeNull();
      wait(s, 1000);
      expect(tap(s, beside(s))).toEqual([]);
      expect(s.state.infoCard?.defId).toBe('rifleman');
    }
  });

  it('fast taps go on with what the first one did, though the minus comes and goes under the finger', () => {
    for (const screen of TOUCH) {
      const s = open(screen);
      queue(s, 1);
      const m = minus(s)!;
      queue(s, 0);
      wait(s, 1000);
      // Three in a row where the minus turns up after the first.
      for (const n of [1, 2, 3]) {
        expect(tap(s, m), `tap ${n}`).toEqual([ONE_MORE]);
        queue(s, n);
        wait(s, 150);
      }
      // A moment later the minus is what it looks like.
      wait(s, 1000);
      for (const n of [2, 1, 0]) {
        expect(tap(s, m), `down to ${n}`).toEqual([less(1)]);
        queue(s, n);
        wait(s, 150);
      }
      // One tap too many doesn't start it all over, however long it is.
      expect(tap(s, m)).toEqual([]);
      wait(s, 150);
      expect(does(s, () => held(s, m, 600, FINGER))).toEqual([]);
      wait(s, 1000);
      expect(tap(s, m)).toEqual([ONE_MORE]);
    }
  });

  it('and so they do after a finger was held there', () => {
    for (const screen of TOUCH) {
      const s = open(screen);
      queue(s, 4);
      const m = minus(s)!;
      wait(s, 1000);
      expect(does(s, () => held(s, m, 600, FINGER))).toEqual([less(4)]);
      queue(s, 0);
      wait(s, 150);
      expect(tap(s, m), 'all are out').toEqual([]);
      wait(s, 1000);
      if (screen[0] !== 'phone') continue; // there a held finger reads about the unit
      expect(does(s, () => held(s, m, 600, FINGER))).toEqual([{ ...ONE_MORE, count: 5 }]);
      queue(s, 5);
      wait(s, 150);
      expect(tap(s, m), 'and one on top').toEqual([ONE_MORE]);
    }
  });

  it('the picture beside it is another matter', () => {
    for (const screen of TOUCH) {
      const s = open(screen);
      const v = view(s.client.view!.tick + 1);
      v.you.buildables.find((x) => x.id === 'rifleman')!.queued = 3;
      v.you.queues[0].items = [{ def: 'rifleman', count: 3, progress: 0 }];
      v.you.buildables.push(buildable('engineer', 'unit', 'INF'));
      s.t.views.emit(v);
      s.frame();
      const [p, q] = [picture(s), picture(s, 1)];
      expect(q.y).toBe(p.y);
      expect(tap(s, { x: p.x + p.w - 2, y: p.y + 20, w: 0, h: 0 })).toEqual([less(1)]);
      wait(s, 100);
      expect(tap(s, { x: q.x + 3, y: q.y + 20, w: 0, h: 0 })).toEqual([{ t: 'Build', id: 'engineer', count: 1 }]);
    }
  });

  it('plans of a building that wait for the ship have none: those are taken back on the map', () => {
    for (const screen of TOUCH) {
      const s = open(screen);
      s.client.intents.emit({ t: 'SidebarTab', tab: 'CMD' });
      const v = view(s.client.view!.tick + 1);
      v.you.buildables.find((x) => x.id === 'barracks')!.queued = 3;
      s.t.views.emit(v);
      s.frame();
      expect(minus(s)).toBeNull();
      const p = picture(s);
      expect(tap(s, { x: p.x + 40, y: p.y + 8, w: 14, h: 16 })).toEqual([{ t: 'Build', id: 'barracks' }]);
    }
  });

  it('a picture shows it as soon as it has one', () => {
    const c = new CameoCell();
    c.setDef('rifleman', 'Rifleman', PLAYER_RAMPS[0]);
    for (const on of [false, true, false]) {
      c.apply(emptyCameo(), false, false, on);
      expect(c['less'].visible).toBe(on);
    }
  });

  it('but a finger that moves over to the minus means it at once', () => {
    for (const screen of TOUCH) {
      const s = open(screen);
      expect(tap(s, beside(s))).toEqual([ONE_MORE]);
      queue(s, 1);
      wait(s, 100);
      expect(tap(s, minus(s)!)).toEqual([less(1)]);
      wait(s, 100);
      expect(tap(s, beside(s))).toEqual([ONE_MORE]);
    }
  });

  it('it is big enough for a finger, which may miss it by a little, and covers nothing the picture says', () => {
    for (const screen of TOUCH) {
      const s = open(screen);
      queue(s, 12);
      const m = minus(s)!;
      const p = picture(s);
      expect([m.x >= p.x, m.y >= p.y, m.x + m.w <= p.x + p.w, m.y + m.h <= p.y + p.h]).toEqual([true, true, true, true]);
      expect(Math.min(m.w, m.h)).toBeGreaterThanOrEqual(16);
      for (const done of [450, 1000]) {
        queue(s, 12, (b) => (b.progress = done)); // finished, but there is no supply for it: 100% stays
        for (const name of ['countBg', 'hotBg', 'nameBg', 'pctBg', 'pct']) {
          const r = part(s, name)!;
          expect(r, name).not.toBeNull();
          expect(overlaps(r, m), `${name} at ${done / 10}%`).toBe(false);
        }
      }
      const at = (x: number, y: number): Rect => ({ x, y, w: 0, h: 0 });
      for (const [x, y] of [[m.x - 4, m.y], [m.x + m.w - 1, p.y + 1], [m.x + 2, p.y + 1], [m.x + 8, p.y + p.h - 2]]) {
        expect(tap(s, at(x, y)), `${x - m.x}, ${y - m.y}`).toEqual([less(1)]);
        wait(s, 1000);
      }
      expect(tap(s, at(m.x - 8, m.y + 8))).toEqual([ONE_MORE]);
    }
  });

  it('a queue on hold says so beside it', () => {
    const said = (s: Setup) => texts(s, gridOf(s).view).filter((t) => t.text.includes('HOLD'));
    for (const screen of TOUCH) {
      const s = open(screen);
      queue(s, 2, (_, q) => (q.paused = true));
      const [t] = said(s);
      expect(t.text).toBe('HOLD');
      expect(overlaps(t.r, minus(s)!)).toBe(false);
      expect(t.r.x).toBeGreaterThanOrEqual(picture(s).x);
    }
    const pc = open(SCREENS[0]);
    queue(pc, 2, (_, q) => (q.paused = true));
    expect(said(pc).map((t) => t.text)).toEqual(['ON HOLD']);
  });

  it('what is written over a picture stands on a dark chip, whatever the picture', () => {
    for (const screen of SCREENS) {
      const s = open(screen);
      for (const paused of [false, true]) {
        queue(s, 3, (_, q) => (q.paused = paused));
        for (const name of ['hot', 'count', 'pct', ...(paused ? ['hold'] : [])]) {
          const [t, bg] = [part(s, name)!, part(s, `${name}Bg`)!];
          expect(bg, `${name}Bg`).not.toBeNull();
          expect([t.x >= bg.x + 1, t.y >= bg.y + 1, t.x + t.w <= bg.x + bg.w - 1, t.y + t.h <= bg.y + bg.h], name).toEqual([true, true, true, true]);
          expect(bg.h, name).toBe(9);
        }
        expect(part(s, 'holdBg') !== null).toBe(paused);
        // The two don't run into each other.
        if (paused) expect(overlaps(part(s, 'pctBg')!, part(s, 'holdBg')!)).toBe(false);
      }
      queue(s, 0);
      for (const name of ['countBg', 'pctBg', 'holdBg']) expect(part(s, name), name).toBeNull();
    }
  });
});
