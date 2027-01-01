// Touch adapters with synthetic pointer sequences and a fake clock: tablet (§17.3), phone (§17.4),
// the floating joystick and the Pencil. The real GameController runs on the intents so placement
// ghosts, selection and camera changes can be checked end to end.
import { UF, type UnitView } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { ZOOM_STAY_MS } from '../../game/controller';
import type { Intent } from '../../game/intents';
import { ZOOM_TACTICAL } from '../../game/layout';
import { HoverTracker } from '../hover';
import { PencilAdapter } from '../pencil';
import { TouchAdapter } from '../touch';
import { BARRACKS, COMMANDER, ENEMY, HARVESTER, PLAN, RIFLE_A, RIFLE_B, openMap, setup, types, type FixtureOptions } from './helpers';
import type { PointerKind } from '../context';

function rig(o: FixtureOptions = {}, kind: PointerKind = 'touch') {
  const f = setup({ controller: true, ...o });
  const hover = new HoverTracker();
  const a = kind === 'pen' ? new PencilAdapter(f.ctx, hover) : new TouchAdapter(f.ctx, hover);
  const ev = (id: number, x: number, y: number) => ({ id, kind, x, y, t: f.clock.t, button: 0, buttons: 1, meta: false, shift: false, ctrl: false, alt: false });
  /** Advance the clock and run the per-frame tick. */
  const wait = (ms: number) => {
    f.clock.t += ms;
    a.update(f.clock.t);
  };
  const down = (id: number, x: number, y: number) => a.down(ev(id, x, y));
  const move = (id: number, x: number, y: number) => a.move(ev(id, x, y));
  const up = (id: number, x: number, y: number) => a.up(ev(id, x, y));
  const tap = (x: number, y: number, id = 1) => {
    down(id, x, y);
    wait(40);
    up(id, x, y);
    wait(16);
  };
  /** Drag in a few steps; `holdMs` > longPressMs makes it a long-press drag. */
  const drag = (x0: number, y0: number, x1: number, y1: number, holdMs = 0, id = 1) => {
    down(id, x0, y0);
    wait(holdMs || 16);
    for (let k = 1; k <= 4; k++) {
      move(id, x0 + ((x1 - x0) * k) / 4, y0 + ((y1 - y0) * k) / 4);
      wait(16);
    }
    up(id, x1, y1);
    wait(16);
  };
  const world = (x: number, y: number) => ({ ...f.renderer.screenToWorld(x, y) });
  const only = <K extends Intent['t']>(t: K, list: Intent[]) => list.filter((i): i is Extract<Intent, { t: K }> => i.t === t);
  return { ...f, a, hover, ev, wait, down, move, up, tap, drag, world, only };
}

const EMPTY = { x: 700, y: 620 }; // ground with nothing on it (tile 19, 21)

describe('tablet (§17.3)', () => {
  it('tap selects; tap ground with units selected = smart command; tap an enemy attacks; tap empty ground with nothing selected deselects', () => {
    const t = rig({ layout: 'tablet' });
    const a = t.tile(12, 10);
    t.tap(a.x, a.y);
    expect(t.take()).toEqual([{ t: 'Select', id: RIFLE_A, add: false }]);
    expect([...t.st.selection]).toEqual([RIFLE_A]);
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    const e = t.tile(26, 20);
    t.wait(500);
    t.tap(e.x, e.y);
    expect(t.take()).toEqual([
      { t: 'Command', ...t.world(EMPTY.x, EMPTY.y), target: undefined, queue: false },
      { t: 'Command', ...t.world(e.x, e.y), target: ENEMY, queue: false },
    ]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'attack', units: [RIFLE_A], target: ENEMY });
    t.client.intents.emit({ t: 'Select', id: null });
    t.take();
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.take()).toEqual([{ t: 'Select', id: null, add: false }]);
  });

  it('one-finger drag pans so the map stays under the finger', () => {
    const t = rig({ layout: 'tablet' });
    const before = t.world(600, 400);
    t.drag(600, 400, 700, 450);
    const pans = t.only('Pan', t.take());
    expect(pans.reduce((s, p) => s + p.dx, 0)).toBeCloseTo(-50);
    expect(pans.reduce((s, p) => s + p.dy, 0)).toBeCloseTo(-25);
    const after = t.world(700, 450);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('long-press + drag = box select (dragBox in world px while dragging)', () => {
    const t = rig({ layout: 'tablet' });
    t.down(1, 400, 250);
    t.wait(360);
    t.move(1, 550, 330);
    t.wait(16);
    t.move(1, 700, 400);
    const w0 = t.world(400, 250);
    const w1 = t.world(700, 400);
    expect(t.st.dragBox).toEqual({ x0: w0.x, y0: w0.y, x1: w1.x, y1: w1.y });
    t.up(1, 700, 400);
    expect(t.st.dragBox).toBeNull();
    expect(t.take()).toEqual([{ t: 'BoxSelect', x0: w0.x, y0: w0.y, x1: w1.x, y1: w1.y, add: false }]);
    expect([...t.st.selection].sort()).toEqual([RIFLE_A, RIFLE_B, HARVESTER]);
  });

  it('double-tap a unit = all of that type on screen; long-press = info card, closed by the next press', () => {
    const t = rig({ layout: 'tablet' });
    const a = t.tile(12, 10);
    t.tap(a.x, a.y);
    t.tap(a.x + 3, a.y + 2);
    expect(t.take()).toEqual([
      { t: 'Select', id: RIFLE_A, add: false },
      { t: 'SelectType', id: RIFLE_A, scope: 'screen', add: false },
    ]);
    expect([...t.st.selection].sort()).toEqual([RIFLE_A, RIFLE_B]);
    t.wait(500);
    const h = t.tile(14, 12);
    t.down(1, h.x, h.y);
    t.wait(360);
    expect(t.st.infoCard).toEqual({ id: HARVESTER, sx: h.x, sy: h.y });
    t.up(1, h.x, h.y);
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.st.infoCard).toBeNull();
    expect(t.take()).toEqual([]);
  });

  it('pinch zooms by integer steps around the fingers; pinching out past 1 enters Tactical View', () => {
    const t = rig({ layout: 'tablet' });
    t.down(1, 500, 360);
    t.down(2, 700, 360);
    t.move(1, 480, 360);
    t.move(2, 720, 360); // 240 / 200 = 1.2: still zoom 2
    expect(t.st.camera.zoom).toBe(2);
    t.move(1, 450, 360); // 270 / 200 = 1.35 → zoom 3 (anchored between the fingers)
    t.move(2, 750, 360); // 1.5: still 3
    t.up(1, 450, 360);
    t.up(2, 750, 360);
    expect(t.only('Zoom', t.take())).toEqual([{ t: 'Zoom', delta: 1, anchorX: 585, anchorY: 360 }]);
    expect(t.st.camera.zoom).toBe(3);

    const z = rig({ layout: 'tablet', zoom: 1 });
    z.down(1, 500, 360);
    z.down(2, 700, 360);
    z.move(1, 540, 360);
    z.move(2, 650, 360); // 110 / 200 = 0.55
    expect(z.only('Zoom', z.take())).toEqual([{ t: 'Zoom', delta: -1, anchorX: 595, anchorY: 360 }]);
    expect(z.st.camera.zoom).toBe(0);
    expect(z.st.overlays.tactical).toBe(true);
  });

  it('two-finger tap cancels placement, otherwise deselects (never opens the menu)', () => {
    const t = rig({ layout: 'tablet' });
    t.client.intents.emit({ t: 'Build', id: 'barracks' });
    const twoFingerTap = () => {
      t.down(1, 400, 400);
      t.wait(20);
      t.down(2, 600, 400);
      t.wait(60);
      t.up(1, 400, 400);
      t.up(2, 600, 400);
      t.wait(16);
    };
    t.take();
    twoFingerTap();
    expect(t.take()).toEqual([{ t: 'Cancel' }]);
    expect(t.st.placement).toBeNull();
    twoFingerTap();
    expect(t.take()).toEqual([{ t: 'Select', id: null }]);
    expect(t.st.menuOpen).toBe(false);
  });

  it('placement: taps drop plans (placement stays), a tap on a plan removes it, long-press + drag lays a line', () => {
    const t = rig({ layout: 'tablet' });
    t.client.intents.emit({ t: 'Build', id: 'copper_wall' });
    t.take();
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.take()).toEqual([{ t: 'PlacePlan', ...t.world(EMPTY.x, EMPTY.y), keep: true }]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'plan_add' });
    const p = t.tile(24, 4);
    t.wait(500);
    t.tap(p.x, p.y);
    expect(t.take()).toEqual([{ t: 'RemovePlanAt', ...t.world(p.x, p.y) }]);
    expect(t.transport.sent.at(-1)).toEqual({ t: 'plan_remove', ids: [PLAN] });
    // A quick drag pans; a long-press drag of 4 tiles lays a wall line.
    t.wait(500);
    t.drag(600, 560, 600 + 4 * 32, 560, 400);
    const sent = t.take();
    expect(types(sent)).toEqual(['PlaceLine']);
    expect(t.st.placement).not.toBeNull();
  });

  it('with only a factory selected a tap sets its rally point', () => {
    const t = rig({ layout: 'tablet' });
    const b = t.tile(16, 5);
    t.tap(b.x, b.y);
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.take()).toEqual([
      { t: 'Select', id: BARRACKS, add: false },
      { t: 'Rally', ...t.world(EMPTY.x, EMPTY.y), target: undefined },
    ]);
  });
});

describe('tablet factory long-press (the info card says "Long-press, then tap the map: rally point")', () => {
  it('long-press = info card (selection kept); the tap that closes it sets the rally point', () => {
    const t = rig({ layout: 'tablet' });
    const a = t.tile(12, 10);
    t.tap(a.x, a.y);
    t.wait(500);
    const b = t.tile(16, 5);
    t.down(1, b.x, b.y);
    t.wait(360);
    expect(t.st.infoCard).toEqual({ id: BARRACKS, sx: b.x, sy: b.y });
    t.up(1, b.x, b.y);
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.st.infoCard).toBeNull();
    expect(t.take()).toEqual([
      { t: 'Select', id: RIFLE_A, add: false },
      { t: 'Rally', ...t.world(EMPTY.x, EMPTY.y), target: undefined, ids: [BARRACKS] },
    ]);
    expect([...t.st.selection]).toEqual([RIFLE_A]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'rally', ids: [BARRACKS] });
  });

  it('a long-press on a factory that turns into a drag is a box select: no card, nothing armed', () => {
    const t = rig({ layout: 'tablet' });
    const b = t.tile(16, 5);
    t.drag(b.x, b.y, b.x + 120, b.y + 120, 400);
    expect(t.st.infoCard).toBeNull();
    expect(types(t.take())).toEqual(['BoxSelect']);
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.take()).toEqual([{ t: 'Select', id: null, add: false }]);
  });

  it('a two-finger tap disarms it', () => {
    const t = rig({ layout: 'tablet' });
    const b = t.tile(16, 5);
    t.down(1, b.x, b.y);
    t.wait(360);
    t.up(1, b.x, b.y);
    t.wait(500);
    t.down(1, 500, 400);
    t.down(2, 600, 400);
    t.wait(40);
    t.up(1, 500, 400);
    t.up(2, 600, 400);
    t.wait(500);
    expect(t.st.infoCard).toBeNull();
    t.take();
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.take()).toEqual([{ t: 'Select', id: null, add: false }]);
  });
});

describe('floating joystick (Settings.touchFlight = joystick)', () => {
  it('a drag from the left half flies; the other thumb still taps', () => {
    const t = rig({ layout: 'tablet', settings: { touchFlight: 'joystick' } });
    t.down(1, 200, 500);
    t.wait(16);
    t.move(1, 230, 500);
    expect(t.st.joystick).toEqual({ cx: 200, cy: 500, x: 230, y: 500 });
    t.move(1, 300, 500); // clamped to the 42 px radius (21 HUD px × hudScale 2, the HUD's knob travel)
    expect(t.st.joystick).toEqual({ cx: 200, cy: 500, x: 242, y: 500 });
    const ta = t.a as TouchAdapter;
    expect(ta.joystick.fx).toBeCloseTo(1);
    expect(ta.joystick.fy).toBe(0);
    const a = t.tile(12, 10);
    t.tap(a.x, a.y, 2);
    expect(t.take()).toEqual([{ t: 'Select', id: RIFLE_A, add: false }]);
    t.up(1, 300, 500);
    expect(t.st.joystick).toBeNull();
    expect(ta.joystick.fx).toBe(0);
    expect(t.take()).toEqual([]);
  });

  it('drags on the right half still pan; left-handed mode mirrors the zone', () => {
    const t = rig({ layout: 'tablet', settings: { touchFlight: 'joystick' } });
    t.drag(900, 500, 950, 500);
    expect(t.st.joystick).toBeNull();
    expect(types(t.take())).toContain('Pan');
    const l = rig({ layout: 'tablet', settings: { touchFlight: 'joystick', leftHanded: true } });
    l.down(1, 900, 500);
    l.move(1, 950, 500);
    expect(l.st.joystick).not.toBeNull();
  });
});

describe('phone (§17.4)', () => {
  it('building: taps add pending plans, a tap on a plan removes it, press-drag shifts all plans by whole tiles', () => {
    const t = rig({ layout: 'phone' });
    t.client.intents.emit({ t: 'Build', id: 'barracks' });
    expect(t.st.placement?.confirm).toBe(true);
    const g = t.tile(20, 6);
    t.tap(g.x, g.y);
    const pl = t.st.placement!;
    expect(pl.ghosts).toEqual([{ def: 'barracks', tx: 20, ty: 5, rot: 0 }]);
    t.wait(500);
    t.tap(g.x, g.y + 20); // anywhere on the ghost's footprint
    expect(pl.ghosts).toEqual([]);
    expect(types(t.take()).slice(-2)).toEqual(['PlacePlan', 'RemovePlanAt']);
    // Two plans, then press one and drag 2 tiles right and 1 down: both move.
    t.wait(500);
    t.tap(g.x, g.y);
    t.wait(500);
    const g2 = t.tile(24, 12);
    t.tap(g2.x, g2.y);
    expect(pl.ghosts.length).toBe(2);
    t.take();
    t.wait(500);
    t.drag(g.x, g.y, g.x + 2 * 32 + 6, g.y + 32 - 4);
    const shifts = t.only('ShiftPlans', t.take());
    expect(shifts.reduce((s, i) => s + i.dx, 0)).toBe(2);
    expect(shifts.reduce((s, i) => s + i.dy, 0)).toBe(1);
    expect(pl.ghosts.map((p) => [p.tx, p.ty])).toEqual([
      [22, 6],
      [26, 12],
    ]);
    expect(t.transport.sent.filter((c) => c.t === 'plan_add')).toEqual([]); // nothing is sent before the HUD's confirm
  });

  it('long-press then drag ≥ 3 tiles lays a line; shorter = one plan; a quick drag pans', () => {
    const t = rig({ layout: 'phone' });
    t.client.intents.emit({ t: 'Build', id: 'copper_wall' });
    const pl = t.st.placement!;
    t.take();
    const s = t.tile(19, 21);
    t.drag(s.x, s.y, s.x + 5 * 32, s.y, 400);
    expect(types(t.take())).toEqual(['PlaceLine']);
    expect(pl.ghosts.length).toBe(6);
    t.wait(500);
    const s2 = t.tile(19, 23);
    t.drag(s2.x, s2.y, s2.x + 2 * 32, s2.y, 400);
    expect(t.take()).toEqual([{ t: 'PlacePlan', ...t.world(s2.x, s2.y), keep: true }]);
    expect(pl.ghosts.length).toBe(7);
    t.wait(500);
    t.drag(s2.x, s2.y + 40, s2.x + 100, s2.y + 40);
    expect(types(t.take()).every((x) => x === 'Pan')).toBe(true);
  });

  it('tap an enemy = commander target, tap ore = mine (or double-tap with the setting)', () => {
    const t = rig({ layout: 'phone' });
    const e = t.tile(26, 20);
    t.tap(e.x, e.y);
    expect(t.take()).toEqual([{ t: 'Command', ...t.world(e.x, e.y), target: ENEMY, queue: false }]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'cmdr', priority: ENEMY });
    const o = t.tile(21, 15);
    t.wait(500);
    t.tap(o.x, o.y);
    expect(t.take()).toEqual([{ t: 'Command', ...t.world(o.x, o.y), queue: false }]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'cmdr', mineTile: 15 * 64 + 21 });

    const d = rig({ layout: 'phone', settings: { doubleTapToMine: true } });
    d.tap(o.x, o.y);
    d.tap(o.x, o.y);
    expect(d.take()).toEqual([
      { t: 'Select', id: null },
      { t: 'Command', ...d.world(o.x, o.y), queue: false },
    ]);
  });

  it('long-press empty ground = manual fire toward the finger while held', () => {
    const t = rig({ layout: 'phone' });
    t.down(1, EMPTY.x, EMPTY.y);
    t.wait(360);
    const w = t.world(EMPTY.x, EMPTY.y);
    expect(t.take()).toEqual([{ t: 'ManualFire', x: Math.round(w.x), y: Math.round(w.y) }]);
    expect(t.st.manualFire).toEqual({ x: Math.round(w.x), y: Math.round(w.y) });
    t.move(1, EMPTY.x + 40, EMPTY.y);
    t.wait(16);
    t.move(1, EMPTY.x + 80, EMPTY.y);
    t.wait(16); // the frame tick does not resend an unchanged aim
    const w2 = t.world(EMPTY.x + 80, EMPTY.y);
    expect(t.take().at(-1)).toEqual({ t: 'ManualFire', x: Math.round(w2.x), y: Math.round(w2.y) });
    t.up(1, EMPTY.x + 80, EMPTY.y);
    expect(t.take()).toEqual([{ t: 'ManualFire', x: null, y: null }]);
    expect(t.st.manualFire).toBeNull();
  });

  it('long-press a factory (selects it, info card), then tap the map = rally point; panning in between keeps it armed', () => {
    const t = rig({ layout: 'phone' });
    const b = t.tile(16, 5);
    t.down(1, b.x, b.y);
    t.wait(360);
    expect(t.st.infoCard).toEqual({ id: BARRACKS, sx: b.x, sy: b.y });
    t.up(1, b.x, b.y);
    t.wait(500);
    expect(t.take()).toEqual([{ t: 'Select', id: BARRACKS }]);
    t.drag(EMPTY.x, EMPTY.y, EMPTY.x - 60, EMPTY.y); // the press closes the card; the pan keeps the rally armed
    expect(t.st.infoCard).toBeNull();
    expect(types(t.take())).toEqual(['Pan', 'Pan', 'Pan', 'Pan']);
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.take()).toEqual([{ t: 'Rally', ...t.world(EMPTY.x, EMPTY.y), target: undefined, ids: [BARRACKS] }]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'rally', ids: [BARRACKS] });
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y); // one rally per long-press: the next tap deselects
    expect(t.take()).toEqual([{ t: 'Select', id: null }]);
  });

  it('command mode: tap units to add them, tap ground = move (Queue toggle honoured), long-press + drag = rectangle, drag pans', () => {
    const t = rig({ layout: 'phone' });
    t.client.intents.emit({ t: 'SetMode', mode: 'command' });
    t.client.intents.emit({ t: 'QueueToggle', on: true });
    t.take();
    const a = t.tile(12, 10);
    const b = t.tile(14, 12);
    t.tap(a.x, a.y);
    t.wait(500);
    t.tap(b.x, b.y);
    expect([...t.st.selection].sort()).toEqual([RIFLE_A, HARVESTER]);
    t.wait(500);
    t.tap(EMPTY.x, EMPTY.y);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'move', units: [RIFLE_A, HARVESTER], queue: true });
    t.take();
    t.wait(500);
    t.drag(400, 250, 700, 400, 400);
    expect(types(t.take())).toEqual(['BoxSelect']);
    t.wait(500);
    t.drag(400, 250, 700, 400);
    expect(types(t.take()).every((x) => x === 'Pan')).toBe(true);
  });

  it('deconstruct mode: long-press + drag a rectangle sells the own structures inside (never the Core)', () => {
    const t = rig({ layout: 'phone' });
    t.client.intents.emit({ t: 'SetMode', mode: 'sell' });
    t.take();
    const c = t.tile(4, 4);
    const p = t.tile(24, 6);
    t.drag(c.x, c.y, p.x, p.y, 400);
    expect(t.take()).toEqual([{ t: 'Sell', ids: [BARRACKS, PLAN] }]);
    expect(t.transport.sent.slice(-2)).toEqual([
      { t: 'plan_remove', ids: [PLAN] },
      { t: 'sell', ids: [BARRACKS] },
    ]);
  });
});

describe('over the whole map: the Tactical View (D-CLIENT-46)', () => {
  const over = (layout: 'tablet' | 'phone', size?: number) => {
    const t = rig({ layout, zoom: 4 });
    t.client.intents.emit({ t: 'PanTo', x: 500, y: 400 });
    openMap(t, size);
    return t;
  };
  /** Two fingers `d` px apart, side by side round (x, y). */
  const spread = (t: ReturnType<typeof rig>, x: number, y: number, d: number) => {
    t.move(1, x - d / 2, y);
    t.move(2, x + d / 2, y);
    t.wait(16);
    return t.st.camera.zoom;
  };
  const twoDown = (t: ReturnType<typeof rig>, x: number, y: number, d: number) => {
    t.down(1, x - d / 2, y);
    t.down(2, x + d / 2, y);
    t.wait(16);
  };

  for (const layout of ['tablet', 'phone'] as const) {
    it(`${layout}: a drag takes the frame along, and moves a map that is too big for the screen as ever`, () => {
      for (const [size, way] of [[64, 1], [500, -1]]) {
        const t = over(layout, size);
        expect(t.st.camera.map!.still).toBe(way > 0);
        const { x, y, tacticalPx } = t.st.camera;
        t.drag(600, 300, 648, 324);
        expect(Math.abs(t.st.camera.x - (x + (way * 48 * 16) / tacticalPx))).toBeLessThanOrEqual(1);
        expect(Math.abs(t.st.camera.y - (y + (way * 24 * 16) / tacticalPx))).toBeLessThanOrEqual(1);
      }
    });

    it(`${layout}: spreading two fingers goes in at once where they are, at the zoom you played at`, () => {
      const t = over(layout);
      // Far from the camera's frame.
      const p = t.toScreen(800, 700);
      twoDown(t, p.x, p.y, 100);
      expect(spread(t, p.x, p.y, 140)).toBe(ZOOM_TACTICAL);
      expect(spread(t, p.x, p.y, 180)).toBe(4);
      const zooms = t.only('Zoom', t.take());
      expect(zooms.map((z) => z.delta)).toEqual([4]);
      const { anchorX, anchorY } = zooms[0] as { anchorX: number; anchorY: number };
      expect([Math.abs(anchorX - p.x) <= 10, anchorY]).toEqual([true, p.y]);
      // The place that was between the fingers then is between them now.
      const w = t.world(p.x, p.y);
      expect([Math.abs(w.x - 800) <= 1, Math.abs(w.y - 700) <= 1]).toEqual([true, true]);
      // However wide they go on to spread, that is the zoom; together again they zoom out from there, step by step.
      for (const d of [220, 300, 400]) expect(spread(t, p.x, p.y, d), `${d}`).toBe(4);
      const u = t.world(p.x, p.y);
      expect([Math.abs(u.x - w.x) <= 1, Math.abs(u.y - w.y) <= 1]).toEqual([true, true]);
      expect(spread(t, p.x, p.y, 340)).toBe(4);
      expect(spread(t, p.x, p.y, 310)).toBe(3);
      // The next two fingers zoom in as usual.
      t.up(1, p.x - 155, p.y);
      t.up(2, p.x + 155, p.y);
      twoDown(t, p.x, p.y, 100);
      expect(spread(t, p.x, p.y, 126)).toBe(4);
      expect(spread(t, p.x, p.y, 165)).toBe(5);
    });
  }

  it('what was between two fingers when they came down stays between them, also if only one of them moves', () => {
    for (const size of [64, 500]) {
      const t = over('phone', size);
      const p = t.toScreen(...(size === 64 ? [800, 700] : [1500, 900]) as [number, number]);
      const at = t.world(p.x, p.y);
      twoDown(t, p.x, p.y, 100);
      for (let d = 110; d <= 200; d += 10) t.move(2, p.x - 50 + d, p.y + (d - 100) / 5);
      expect(t.st.camera.zoom).toBe(4);
      const w = t.world(p.x + 50, p.y + 10);
      expect([Math.abs(w.x - at.x) <= 2, Math.abs(w.y - at.y) <= 2], `${size}`).toEqual([true, true]);
    }
  });

  it('the pinch that led out to the map leads back to where it came from', () => {
    for (const layout of ['tablet', 'phone'] as const) {
      const t = rig({ layout, zoom: 4 });
      t.client.intents.emit({ t: 'PanTo', x: 500, y: 400 });
      t.wait(ZOOM_STAY_MS);
      t.ctl!.update(t.clock.t, 16);
      twoDown(t, 900, 200, 600);
      for (let d = 590; d >= 60; d -= 10) spread(t, 900, 200, d);
      expect(t.st.camera.zoom, layout).toBe(ZOOM_TACTICAL);
      for (let d = 70; d <= 110; d += 10) spread(t, 900, 200, d);
      expect(t.st.camera.zoom, layout).toBe(4);
      // Give or take the wobble of fingers that move one after the other.
      expect([Math.abs(t.st.camera.x - 500) <= 8, Math.abs(t.st.camera.y - 400) <= 8], layout).toEqual([true, true]);
    }
  });

  it('one pinch goes out to the map and back in, without flickering between the two', () => {
    const t = rig({ layout: 'phone', zoom: 4 });
    twoDown(t, 600, 300, 600);
    expect(spread(t, 600, 300, 90)).toBe(ZOOM_TACTICAL);
    // Back in from where the fingers turn, however close together that is.
    for (const d of [60, 40, 50, 58]) expect(spread(t, 600, 300, d), `${d}`).toBe(ZOOM_TACTICAL);
    expect(spread(t, 600, 300, 64)).toBe(4);
    for (const d of [60, 64, 90, 85]) expect(spread(t, 600, 300, d), `${d}`).toBe(4);
  });

  it('two fingers that only move leave the map and its frame alone', () => {
    for (const [size, moves] of [[64, false], [500, true]] as const) {
      const t = over('phone', size);
      twoDown(t, 600, 300, 200);
      for (let k = 1; k <= 4; k++) spread(t, 600 + 20 * k, 300, 200);
      expect(t.only('Pan', t.take()).length > 0).toBe(moves);
    }
  });
});

describe('Apple Pencil (§17.3)', () => {
  it('a Pencil drag box-selects without a long-press, and the Pencil drives the hover', () => {
    const t = rig({ layout: 'tablet' }, 'pen');
    t.drag(400, 250, 700, 400);
    expect(types(t.take())).toEqual(['BoxSelect']);
    expect([...t.st.selection].sort()).toEqual([RIFLE_A, RIFLE_B, HARVESTER]);
    const a = t.tile(12, 10);
    (t.a as PencilAdapter).hover(t.ev(9, a.x, a.y));
    t.hover.write(t.ctx);
    expect(t.st.hover).toMatchObject({ sx: a.x, sy: a.y, tx: 12, ty: 10, entityId: RIFLE_A, overHud: false });
    (t.a as PencilAdapter).leave();
    t.hover.write(t.ctx);
    expect(t.st.hover.sx).toBeNaN();
    expect(t.st.hover.entityId).toBe(0);
  });

  it('a finger pans while the Pencil selects', () => {
    const f = rig({ layout: 'tablet' });
    const pen = new PencilAdapter(f.ctx, f.hover);
    const pe = (x: number, y: number) => ({ ...f.ev(5, x, y), kind: 'pen' as const });
    pen.down(pe(400, 250));
    f.down(1, 900, 500);
    f.move(1, 950, 500);
    pen.move(pe(700, 400));
    f.move(1, 1000, 500);
    pen.up(pe(700, 400));
    f.up(1, 1000, 500);
    const got = types(f.take());
    expect(got.filter((x) => x === 'Pan').length).toBeGreaterThan(0);
    expect(got.filter((x) => x === 'BoxSelect').length).toBe(1);
  });
});

describe('aim mode (relics, Sweep, Relaunch: D-CLIENT-29)', () => {
  for (const layout of ['tablet', 'phone'] as const) {
    it(`${layout}: contraband and abilities go where you tap next, a long-press only puts the reticle there (D-CLIENT-51)`, () => {
      const t = rig({ layout });
      t.client.view!.you.contraband = ['smoke_bomb'];
      t.client.intents.emit({ t: 'Contraband', item: 'smoke_bomb' });
      t.take();
      const r = t.tile(14, 12);
      t.down(1, r.x, r.y);
      t.wait(t.st.settings.longPressMs + 50);
      t.up(1, r.x, r.y);
      expect(t.take()).toEqual([{ t: 'AimAt', ...t.world(r.x, r.y) }]);
      expect(t.st.mode).toBe('aim');
      t.wait(500);
      const q = t.tile(16, 12);
      t.tap(q.x, q.y);
      expect(t.take()).toEqual([{ t: 'AimFire', ...t.world(q.x, q.y) }]);
      expect(t.transport.sent.filter((c) => c.t === 'contraband')).toMatchObject([{ item: 'smoke_bomb' }]);
      expect(t.st.mode).toBe('normal');
    });

    it(`${layout}: a tap or long-press puts the reticle down, a drag from it carries it, other drags pan, two fingers cancel`, () => {
      const t = rig({ layout });
      t.client.view!.you.relics = ['orbital_strike'];
      t.client.intents.emit({ t: 'Relic', slot: 0 });
      expect(t.st.aim!.at).toEqual({ x: t.st.camera.x, y: t.st.camera.y });
      t.take();
      // A tap (even on a unit) moves the reticle: no selection, no order.
      const r = t.tile(12, 10);
      t.tap(r.x, r.y);
      expect(t.take()).toEqual([{ t: 'AimAt', ...t.world(r.x, r.y) }]);
      expect(t.st.selection.size).toBe(0);
      // A drag that starts on the reticle carries it; the camera stays.
      t.wait(500);
      const cam = { x: t.st.camera.x, y: t.st.camera.y };
      const end = t.world(r.x + 100, r.y + 40);
      t.drag(r.x + 4, r.y, r.x + 100, r.y + 40);
      const moves = t.only('AimAt', t.take());
      expect(moves.length).toBeGreaterThan(1);
      expect(moves.at(-1)).toEqual({ t: 'AimAt', ...end });
      expect(t.st.aim!.at).toEqual(end);
      expect(t.st.camera).toMatchObject(cam);
      // A drag away from it pans.
      t.wait(500);
      t.drag(EMPTY.x, EMPTY.y, EMPTY.x - 64, EMPTY.y);
      expect(t.only('AimAt', t.take())).toEqual([]);
      expect(t.st.camera.x).not.toBe(cam.x);
      // A long-press puts it under the finger, and the drag that follows carries it.
      t.wait(500);
      const q = t.tile(20, 14);
      const qw = t.world(q.x, q.y);
      t.down(1, q.x, q.y);
      t.wait(t.st.settings.longPressMs + 50);
      expect(t.take()).toEqual([{ t: 'AimAt', ...qw }]);
      for (let k = 1; k <= 3; k++) {
        t.move(1, q.x + 20 * k, q.y);
        t.wait(16);
      }
      t.up(1, q.x + 60, q.y);
      t.wait(16);
      expect(t.st.aim!.at).toEqual(t.world(q.x + 60, q.y));
      // Two fingers cancel the aim.
      t.wait(500);
      t.take();
      t.down(1, 400, 400);
      t.wait(20);
      t.down(2, 600, 400);
      t.wait(60);
      t.up(1, 400, 400);
      t.up(2, 600, 400);
      t.wait(16);
      expect(t.take()).toEqual([{ t: 'Cancel' }]);
      expect(t.st.mode).toBe('normal');
      expect(t.transport.sent.filter((c) => c.t === 'relic_use')).toEqual([]);
    });
  }
});

describe('your own ship is in nobody’s way: it follows the camera, so it hovers over whatever you look at (D-CLIENT-59)', () => {
  /** The ship over a tile; `on(sel, mode)` = a tap on it: what goes out, and what is sent. */
  function ship(layout: 'tablet' | 'phone', [x, y]: readonly [number, number]) {
    const t = rig({ layout });
    const last = t.client.view!;
    t.transport.views.emit({ ...last, tick: last.tick + 1, units: last.units.map((u) => (u.id === COMMANDER ? { ...u, x: (x * 16 + 8) * 256, y: (y * 16 + 8) * 256 } : u)) });
    t.wait(500);
    const p = t.tile(x, y);
    const on = (sel: number[], mode: 'normal' | 'command' | 'guard' | 'force_fire' | 'attack_move' | 'patrol') => {
      t.client.intents.emit({ t: 'SetMode', mode });
      t.st.selection = new Set(sel);
      t.take();
      t.transport.sent.length = 0;
      t.tap(p.x, p.y);
      t.wait(500);
      return { out: t.take().map((i) => (i.t === 'Select' ? [i.t, i.id] : i.t === 'Command' || i.t === 'Rally' ? [i.t, i.target] : [i.t])), sent: t.transport.sent };
    };
    return { ...t, p, on };
  }
  const [GROUND, GOLD] = [[19, 20], [21, 15]] as const;

  it('on a tablet the selected are sent to the ground there; with nobody selected a tap picks it', () => {
    const t = ship('tablet', GROUND);
    expect(t.on([RIFLE_A], 'normal')).toMatchObject({ out: [['Command', undefined]], sent: [{ t: 'move', units: [RIFLE_A] }] });
    expect(t.on([RIFLE_A, COMMANDER], 'normal').out).toEqual([['Command', undefined]]);
    expect(t.on([], 'normal').out).toEqual([['Select', COMMANDER]]);
    expect(t.on([BARRACKS], 'normal')).toMatchObject({ out: [['Rally', undefined]], sent: [{ t: 'rally', ids: [BARRACKS] }] });
  });

  it('on a phone it is never what a tap means: units go there, and it mines the ore it hovers over', () => {
    const t = ship('phone', GROUND);
    expect(t.on([RIFLE_A], 'command')).toMatchObject({ out: [['Command', undefined]], sent: [{ t: 'move', units: [RIFLE_A] }] });
    expect(t.on([RIFLE_A], 'normal').out).toEqual([['Select', null]]);
    expect(ship('phone', GOLD).on([], 'normal')).toMatchObject({ out: [['Command', undefined]], sent: [{ t: 'cmdr', mineTile: 15 * 64 + 21 }] });
  });

  for (const layout of ['tablet', 'phone'] as const) {
    it(`${layout}: nobody fires on it because it hovers there; Guard can mean it`, () => {
      const t = ship(layout, GROUND);
      expect(t.on([RIFLE_A], 'force_fire')).toMatchObject({ out: [['Command', undefined]], sent: [{ t: 'attack_ground', units: [RIFLE_A] }] });
      expect(t.on([RIFLE_A], 'attack_move').out).toEqual([['Command', undefined]]);
      expect(t.on([RIFLE_A], 'guard')).toMatchObject({ out: [['Command', COMMANDER]], sent: [{ t: 'guard', units: [RIFLE_A], target: COMMANDER }] });
    });

    it(`${layout}: a rally point is set on the ground there, not on the ship`, () => {
      const t = ship(layout, GROUND);
      const b = t.tile(16, 5);
      t.down(1, b.x, b.y);
      t.wait(360);
      t.up(1, b.x, b.y);
      t.wait(500);
      t.take();
      t.tap(t.p.x, t.p.y);
      expect(t.take()).toEqual([{ t: 'Rally', ...t.world(t.p.x, t.p.y), target: undefined, ids: [BARRACKS] }]);
    });
  }
});

describe('a tap on something of your own sends the selected in, if there is room (§11.9, D-CLIENT-58)', () => {
  const [KEEP, LIFTER, TANK, MAN] = [70, 20, 21, 30];
  const [AT_KEEP, AT_LIFTER, AT_TANK] = [[21, 20], [10, 16], [24, 8]] as const;

  /** A Keep with `men` in it and a Skylifter with `aboard` in it, both yours unless said otherwise. */
  function base(layout: 'tablet' | 'phone', o: { men?: number; aboard?: number; owner?: number; holder?: number } = {}) {
    const t = rig({ layout });
    const last = t.client.view!;
    const [rifle, barracks] = [t.client.units.get(RIFLE_A)!, t.client.structures.get(BARRACKS)!];
    const at = ([x, y]: readonly [number, number]) => ({ x: (x * 16 + 8) * 256, y: (y * 16 + 8) * 256 });
    const { owner = 0, holder = -1, men = 0, aboard = 0 } = o;
    t.transport.views.emit({
      ...last,
      tick: last.tick + 1,
      units: [
        ...last.units,
        { ...rifle, id: LIFTER, def: 'skylifter', ...at(AT_LIFTER), flags: rifle.flags | UF.AIR },
        { ...rifle, id: TANK, def: 'battle_tank', ...at(AT_TANK) },
        ...Array.from({ length: aboard }, (_, i) => ({ ...rifle, id: MAN + i, ...at(AT_LIFTER), inside: LIFTER, flags: UF.OWN | UF.INSIDE })),
      ],
      structures: [...last.structures, { ...barracks, id: KEEP, def: 'keep', tx: 20, ty: 19, w: 3, h: 3, owner, holder, men }],
    });
    t.wait(500);
    if (layout === 'phone') t.client.intents.emit({ t: 'SetMode', mode: 'command' });
    /** Taps there with these selected: what goes out, and what is sent. */
    const on = (sel: number[], [x, y]: readonly [number, number], twice = false) => {
      t.st.selection = new Set(sel);
      t.take();
      t.transport.sent.length = 0;
      const p = t.tile(x, y);
      for (let n = twice ? 2 : 1; n; n--) t.tap(p.x, p.y);
      const out = t.take().map((i) => (i.t === 'Select' ? [i.t, i.id, i.add] : i.t === 'Command' ? [i.t, i.target] : [i.t]));
      t.wait(500);
      return { out, sent: t.transport.sent.map((c) => c.t) };
    };
    return { ...t, on };
  }

  it('on a tablet', () => {
    const t = base('tablet');
    for (const [where, id] of [[AT_KEEP, KEEP], [AT_LIFTER, LIFTER]] as const) {
      expect(t.on([RIFLE_A, RIFLE_B], where)).toEqual({ out: [['Command', id]], sent: ['enter'] });
      expect(t.on([RIFLE_A, TANK], where).out).toEqual([['Command', id]]);
      // Nobody selected who could get in, or nobody at all: it is selected, as before.
      for (const sel of [[], [TANK], [BARRACKS], [COMMANDER], [ENEMY], [id]]) expect(t.on(sel, where)).toEqual({ out: [['Select', id, false]], sent: [] });
    }
    // The second tap of a double tap still asks for all of them on screen.
    expect(t.on([RIFLE_A], AT_LIFTER, true).out).toEqual([['Command', LIFTER], ['SelectType']]);
    // No room: a look at it is all that is left.
    const full = base('tablet', { men: 10, aboard: 8 });
    expect([full.on([RIFLE_A], AT_KEEP).out, full.on([RIFLE_A], AT_LIFTER).out]).toEqual([[['Select', KEEP, false]], [['Select', LIFTER, false]]]);
    const nearly = base('tablet', { men: 9, aboard: 7 });
    expect([nearly.on([RIFLE_A], AT_KEEP).sent, nearly.on([RIFLE_A], AT_LIFTER).sent]).toEqual([['enter'], ['enter']]);
  });

  it('with Shift on its keyboard a tap adds to the selection', () => {
    const t = base('tablet');
    t.st.selection = new Set([RIFLE_A]);
    t.take();
    const p = t.tile(...AT_LIFTER);
    t.a.down({ ...t.ev(1, p.x, p.y), shift: true });
    t.wait(40);
    t.a.up({ ...t.ev(1, p.x, p.y), shift: true });
    expect(t.take()).toEqual([{ t: 'Select', id: LIFTER, add: true }]);
  });

  it('on a phone commanding units', () => {
    const t = base('phone');
    expect(t.on([RIFLE_A], AT_LIFTER)).toEqual({ out: [['Command', LIFTER]], sent: ['enter'] });
    expect(t.on([RIFLE_A], AT_KEEP)).toEqual({ out: [['Command', KEEP]], sent: ['enter'] });
    for (const sel of [[], [TANK], [RIFLE_A, LIFTER]]) expect(t.on(sel, AT_LIFTER)).toEqual({ out: [['Select', LIFTER, true]], sent: [] });
    expect(base('phone', { aboard: 8 }).on([RIFLE_A], AT_LIFTER).out).toEqual([['Select', LIFTER, true]]);
  });

  it('on a phone that isn’t: whoever a tap has selected goes in as well', () => {
    const at = (o: Parameters<typeof base>[1] = {}) => {
      const t = base('phone', o);
      t.client.intents.emit({ t: 'SetMode', mode: 'normal' });
      return t;
    };
    const t = at();
    expect(t.on([RIFLE_A], AT_LIFTER)).toEqual({ out: [['Command', LIFTER]], sent: ['enter'] });
    expect(t.on([RIFLE_A, TANK], AT_KEEP)).toEqual({ out: [['Command', KEEP]], sent: ['enter'] });
    for (const sel of [[], [TANK], [COMMANDER], [LIFTER]]) expect(t.on(sel, AT_LIFTER)).toEqual({ out: [['Select', LIFTER, undefined]], sent: [] });
    expect(at({ aboard: 8 }).on([RIFLE_A], AT_LIFTER).out).toEqual([['Select', LIFTER, undefined]]);
    // An ally's too, and one that is nobody's.
    expect(at({ owner: -1 }).on([RIFLE_A], AT_KEEP)).toEqual({ out: [['Command', KEEP]], sent: ['enter'] });
  });

  it('a damaged vehicle gets mended by Linesmen, if nobody else is selected (§15.5); the next tap selects it', () => {
    const [LINESMAN, SECOND] = [40, 41];
    const at = (layout: 'tablet' | 'phone', mode: 'normal' | 'command', edit: (hurt: UnitView, man: UnitView) => void = () => {}) => {
      const t = base(layout);
      const last = t.client.view!;
      const rifle = t.client.units.get(RIFLE_A)!;
      const units = last.units.map((u) => ({ ...u }));
      const tank = units.find((u) => u.id === TANK)!;
      Object.assign(tank, { hp: 300, maxHp: 750 });
      const men = [LINESMAN, SECOND].map((id, i) => ({ ...rifle, id, def: 'linesman', x: (30 + i) * 4096, y: 20 * 4096 }));
      edit(tank, men[0]);
      t.transport.views.emit({ ...last, tick: last.tick + 1, units: [...units, ...men] });
      t.wait(500);
      if (layout === 'phone') t.client.intents.emit({ t: 'SetMode', mode });
      return t;
    };
    const says = { tablet: false, phone: undefined };
    for (const [layout, mode] of [['tablet', 'normal'], ['phone', 'normal'], ['phone', 'command']] as const) {
      const t = at(layout, mode);
      const looks = [['Select', TANK, mode === 'command' ? true : says[layout]]];
      for (const sel of [[LINESMAN], [LINESMAN, SECOND]]) expect(t.on(sel, AT_TANK), `${layout} ${mode}`).toEqual({ out: [['Command', TANK]], sent: ['repair'] });
      // Somebody else among them, or nobody: a look at it.
      for (const sel of [[], [LINESMAN, RIFLE_A], [RIFLE_A], [BARRACKS]]) expect(t.on(sel, AT_TANK)).toEqual({ out: looks, sent: [] });
      // It is whole, or on the way of it already.
      const here = { order: 'repair', orderX: (AT_TANK[0] * 16 + 8) * 256, orderY: (AT_TANK[1] * 16 + 8) * 256 } as const;
      for (const edit of [
        (u: UnitView) => void (u.hp = u.maxHp),
        (u: UnitView) => void (u.flags |= UF.MENDING),
        (_: UnitView, man: UnitView) => void Object.assign(man, here),
        (_: UnitView, man: UnitView) => void (man.beam = TANK),
      ]) expect(at(layout, mode, edit).on([LINESMAN], AT_TANK)).toEqual({ out: looks, sent: [] });
      // On its way to another one it is sent here all the same.
      expect(at(layout, mode, (_, man) => void Object.assign(man, { ...here, orderX: here.orderX + 5 * 4096 })).on([LINESMAN], AT_TANK).sent).toEqual(['repair']);
    }
  });

  it('one that is nobody’s is yours as long as your men are in it, and a target while an enemy’s are', () => {
    expect(base('tablet', { owner: -1, holder: 0, men: 2 }).on([], AT_KEEP).out).toEqual([['Select', KEEP, false]]);
    expect(base('tablet', { owner: -1, holder: 0, men: 2 }).on([TANK], AT_KEEP).out).toEqual([['Select', KEEP, false]]);
    expect(base('tablet', { owner: -1, holder: 1 }).on([RIFLE_A], AT_KEEP)).toEqual({ out: [['Command', KEEP]], sent: ['attack'] });
    expect(base('tablet', { owner: -1 }).on([RIFLE_A], AT_KEEP)).toEqual({ out: [['Command', KEEP]], sent: ['enter'] });
    // Your ship on a phone goes for the enemy's, and leaves yours alone.
    for (const [holder, out] of [[0, 'Select'], [1, 'Command']] as const) {
      const t = base('phone', { owner: -1, holder });
      t.client.intents.emit({ t: 'SetMode', mode: 'normal' });
      expect(t.on([], AT_KEEP).out[0][0]).toBe(out);
    }
  });
});
