// Mouse half of the KeyboardMouse adapter (§17.1 rows for LMB / RMB / MMB / wheel, §18.6 Tactical View).
import { describe, expect, it } from 'vitest';
import { placementOrigin } from '../../game/placement';
import { MouseAdapter } from '../mouse';
import { BARRACKS, COMMANDER, CORE, RIFLE_A, SCREEN_W, openMap, setup, types, type FixtureOptions } from './helpers';
import type { PointerIn } from '../context';

const BIT = [1, 4, 2];

function mouse(o: FixtureOptions = {}) {
  const f = setup(o);
  const m = new MouseAdapter(f.ctx);
  const ev = (x: number, y: number, button: number, buttons: number, mods: Partial<PointerIn> = {}): PointerIn => ({
    id: 1, kind: 'mouse', x, y, button, buttons, meta: false, shift: false, ctrl: false, alt: false, t: f.clock.t, ...mods,
  });
  const click = (x: number, y: number, button = 0, mods: Partial<PointerIn> = {}) => {
    m.down(ev(x, y, button, BIT[button], mods));
    f.clock.t += 40;
    m.up(ev(x, y, button, 0, mods));
  };
  const drag = (x0: number, y0: number, x1: number, y1: number, button = 0, mods: Partial<PointerIn> = {}) => {
    m.down(ev(x0, y0, button, BIT[button], mods));
    m.move(ev((x0 + x1) / 2, (y0 + y1) / 2, -1, BIT[button], mods));
    m.move(ev(x1, y1, -1, BIT[button], mods));
    m.up(ev(x1, y1, button, 0, mods));
  };
  const world = (x: number, y: number) => ({ ...f.renderer.screenToWorld(x, y) });
  return { ...f, m, ev, click, drag, world };
}

describe('LMB', () => {
  it('click selects; Shift+click adds; empty ground deselects', () => {
    const t = mouse();
    const a = t.tile(12, 10);
    t.click(a.x + 3, a.y - 2);
    t.clock.t += 1000;
    t.click(a.x, a.y, 0, { shift: true });
    t.clock.t += 1000;
    t.click(100, 600);
    expect(t.take()).toEqual([
      { t: 'Select', id: RIFLE_A, add: false },
      { t: 'Select', id: RIFLE_A, add: true },
      { t: 'Select', id: null, add: false },
    ]);
  });

  it('double-click or Ctrl+click selects all of that type on screen; Alt+click pings', () => {
    const t = mouse();
    const a = t.tile(12, 10);
    t.click(a.x, a.y);
    t.clock.t += 100;
    t.click(a.x + 2, a.y);
    t.clock.t += 1000;
    t.click(a.x, a.y, 0, { ctrl: true });
    t.clock.t += 1000;
    t.click(400, 300, 0, { alt: true });
    expect(t.take()).toEqual([
      { t: 'Select', id: RIFLE_A, add: false },
      { t: 'SelectType', id: RIFLE_A, scope: 'screen', add: false },
      { t: 'SelectType', id: RIFLE_A, scope: 'screen', add: false },
      { t: 'Ping', ...t.world(400, 300) },
    ]);
  });

  it('drag = box select in world px, shown in ClientState.dragBox while dragging', () => {
    const t = mouse({ controller: true });
    const p0 = { x: 400, y: 250 };
    const p1 = { x: 700, y: 400 };
    t.m.down(t.ev(p0.x, p0.y, 0, 1));
    t.m.move(t.ev(p0.x + 4, p0.y, -1, 1)); // under the 6 px threshold
    expect(t.st.dragBox).toBeNull();
    t.m.move(t.ev(p1.x, p1.y, -1, 1));
    const w0 = t.world(p0.x, p0.y);
    const w1 = t.world(p1.x, p1.y);
    expect(t.st.dragBox).toEqual({ x0: w0.x, y0: w0.y, x1: w1.x, y1: w1.y });
    t.m.up(t.ev(p1.x, p1.y, 0, 0));
    expect(t.st.dragBox).toBeNull();
    expect(t.take()).toEqual([{ t: 'BoxSelect', x0: w0.x, y0: w0.y, x1: w1.x, y1: w1.y, add: false }]);
    expect([...t.st.selection].sort()).toEqual([2, 3, 4]);
  });

  it('box select and commands work in Tactical View (§18.6)', () => {
    const t = mouse({ controller: true, zoom: 0 });
    t.drag(600, 340, 700, 380);
    const w0 = t.world(600, 340);
    expect(w0.x).toBeCloseTo(256 - 40 / 0.125);
    expect(types(t.take())).toEqual(['BoxSelect']);
    expect(t.st.selection.size).toBeGreaterThan(0);
    t.click(900, 500, 2);
    expect(t.take()).toEqual([{ t: 'Command', ...t.world(900, 500), target: undefined, queue: false, attackMove: false, forceFire: false, forceMove: false }]);
  });

  it('a right-button chord aborts the box; Esc (abortDrag) does too', () => {
    const t = mouse();
    t.m.down(t.ev(100, 100, 0, 1));
    t.m.move(t.ev(200, 200, -1, 1));
    expect(t.st.dragBox).not.toBeNull();
    t.m.chord(t.ev(200, 200, 2, 3)); // RMB pressed while LMB is held
    expect(t.st.dragBox).toBeNull();
    t.m.chord(t.ev(200, 200, 0, 2)); // LMB released
    t.m.up(t.ev(200, 200, 2, 0));
    expect(t.take()).toEqual([]);
    t.m.down(t.ev(100, 100, 0, 1));
    t.m.move(t.ev(200, 200, -1, 1));
    expect(t.m.abortDrag()).toBe(true);
    t.m.up(t.ev(200, 200, 0, 0));
    expect(t.take()).toEqual([]);
  });

  it('in a targeting mode (A-move, G, P, force fire) the click gives the order', () => {
    const t = mouse();
    t.st.mode = 'attack_move';
    t.click(500, 500, 0, { shift: true });
    expect(t.take()).toEqual([{ t: 'Command', ...t.world(500, 500), target: undefined, queue: true }]);
  });
});

describe('RMB', () => {
  it('smart command with the §17.1 modifiers', () => {
    const t = mouse();
    const ground = t.world(500, 500);
    const core = t.tile(5, 5);
    const cw = t.world(core.x, core.y);
    t.click(500, 500, 2);
    t.click(500, 500, 2, { ctrl: true });
    t.click(core.x, core.y, 2, { ctrl: true });
    t.click(500, 500, 2, { ctrl: true, alt: true });
    t.click(500, 500, 2, { alt: true });
    t.click(500, 500, 2, { shift: true });
    const base = { t: 'Command', ...ground, target: undefined, queue: false, attackMove: false, forceFire: false, forceMove: false };
    expect(t.take()).toEqual([
      base,
      { ...base, attackMove: true },
      { ...base, ...cw, target: CORE, forceFire: true },
      { ...base, forceFire: true },
      { ...base, forceMove: true },
      { ...base, queue: true },
    ]);
  });

  it('goes through your own ship to the ground under it; only Guard, a rally point and a click mean the ship itself (D-CLIENT-59)', () => {
    const t = mouse();
    const s = t.tile(10, 10);
    const at = t.world(s.x, s.y);
    const order = { t: 'Command', ...at, target: undefined, queue: false };
    const on = (sel: number[], mode: 'normal' | 'force_fire' | 'guard', button: 0 | 2, mods: Partial<PointerIn> = {}) => {
      t.st.selection = new Set(sel);
      t.st.mode = mode;
      t.clock.t += 1000;
      t.click(s.x, s.y, button, mods);
      return t.take();
    };
    expect(on([RIFLE_A], 'normal', 2)).toEqual([{ ...order, attackMove: false, forceFire: false, forceMove: false }]);
    expect(on([RIFLE_A], 'normal', 2, { ctrl: true })).toEqual([{ ...order, attackMove: true, forceFire: false, forceMove: false }]);
    expect(on([RIFLE_A], 'force_fire', 0)).toEqual([order]);
    expect(on([RIFLE_A], 'guard', 0)).toEqual([{ ...order, target: COMMANDER }]);
    expect(on([BARRACKS], 'normal', 2)).toEqual([{ t: 'Rally', ...at, target: COMMANDER }]);
    expect(on([], 'normal', 0)).toEqual([{ t: 'Select', id: COMMANDER, add: false }]);
  });

  it('with only factories selected RMB sets the rally point', () => {
    const t = mouse({ controller: true });
    t.client.intents.emit({ t: 'Select', id: BARRACKS });
    t.take();
    t.click(500, 500, 2);
    expect(t.take()).toEqual([{ t: 'Rally', ...t.world(500, 500), target: undefined }]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'rally', ids: [BARRACKS] });
  });
});

describe('placement (§17.1, §9.1)', () => {
  it('click places (Shift keeps placing), drag lays a line, RMB cancels', () => {
    const t = mouse({ controller: true });
    t.client.intents.emit({ t: 'Build', id: 'copper_wall' });
    t.take();
    t.click(400, 400, 0, { shift: true });
    expect(t.take()).toEqual([{ t: 'PlacePlan', ...t.world(400, 400), keep: true }]);
    t.m.down(t.ev(400, 300, 0, 1));
    t.m.move(t.ev(480, 300, -1, 1));
    const a = t.world(400, 300);
    expect(t.st.placement?.lineStart).toEqual(placementOrigin('copper_wall', 0, a.x, a.y));
    t.m.up(t.ev(560, 300, 0, 0, { shift: true }));
    expect(t.take()).toEqual([{ t: 'PlaceLine', x0: t.world(400, 300).x, y0: t.world(400, 300).y, ...{ x1: t.world(560, 300).x, y1: t.world(560, 300).y }, keep: true }]);
    t.click(400, 400, 2);
    expect(t.take()).toEqual([{ t: 'Cancel' }]);
    expect(t.st.placement).toBeNull();
  });
});

describe('MMB and wheel', () => {
  it('middle drag pans by the pointer movement in world px', () => {
    const t = mouse();
    t.m.down(t.ev(300, 300, 1, 4));
    t.m.move(t.ev(320, 310, -1, 4));
    t.m.up(t.ev(320, 310, 1, 0));
    expect(t.take()).toEqual([{ t: 'Pan', dx: -10, dy: -5 }]);
  });

  it('over the whole map (D-CLIENT-46) a middle drag takes the frame along', () => {
    const t = mouse({ controller: true });
    openMap(t);
    const s = t.st.camera.tacticalPx / 16;
    t.m.down(t.ev(300, 300, 1, 4));
    t.m.move(t.ev(320, 310, -1, 4));
    t.m.up(t.ev(320, 310, 1, 0));
    expect(t.take()).toEqual([{ t: 'Pan', dx: 20 / s, dy: 10 / s }]);
  });

  it('wheel zooms by integer steps anchored at the cursor; over the sidebar it scrolls the cameo grid by rows', () => {
    const t = mouse();
    t.m.wheel(300, 200, -100, 0, false, 1000);
    t.m.wheel(300, 200, 3, 1, false, 2000); // 3 lines = 120 px
    t.m.wheel(SCREEN_W - 10, 200, 100, 0, false, 3000); // a notch down over the sidebar: the next row
    t.m.wheel(SCREEN_W - 10, 200, -100, 0, false, 4000);
    t.m.wheel(SCREEN_W - 10, 200, -100, 0, true, 5000); // a trackpad pinch over the HUD: nothing
    expect(t.take()).toEqual([
      { t: 'Zoom', delta: 1, anchorX: 300, anchorY: 200 },
      { t: 'Zoom', delta: -1, anchorX: 300, anchorY: 200 },
      { t: 'SidebarScroll', delta: 1 },
      { t: 'SidebarScroll', delta: -1 },
    ]);
    // Phone layout: no sidebar (the build panel has ▲▼ buttons), so the wheel over the HUD does nothing.
    const p = mouse({ layout: 'phone' });
    p.m.wheel(SCREEN_W - 10, 200, 100, 0, false, 1000);
    expect(p.take()).toEqual([]);
  });
});

describe('aim mode (relics, Sweep, Relaunch: D-CLIENT-29)', () => {
  it('LMB fires at the cursor, a drag neither fires nor box-selects, RMB cancels', () => {
    const t = mouse({ controller: true });
    t.client.view!.you.relics = ['orbital_strike'];
    t.client.intents.emit({ t: 'Relic', slot: 0 });
    expect(t.st.mode).toBe('aim');
    t.take();
    t.click(500, 400);
    expect(t.take()).toEqual([{ t: 'AimFire', ...t.world(500, 400) }]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'relic_use', slot: 0 });
    expect(t.st.mode).toBe('normal');
    t.client.intents.emit({ t: 'Relic', slot: 0 });
    t.take();
    t.drag(300, 300, 500, 450);
    expect(t.take()).toEqual([]);
    expect(t.st.mode).toBe('aim');
    expect(t.st.selection.size).toBe(0);
    t.click(500, 400, 2);
    expect(t.take()).toEqual([{ t: 'Cancel' }]);
    expect(t.st.mode).toBe('normal');
    expect(t.st.aim).toBeNull();
  });
});
