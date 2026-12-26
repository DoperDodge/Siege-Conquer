// Per-frame input (input.update(dt)): hover, flight (FlyVector / Boost), arrow and edge panning,
// and the tablet cameo drag (§17.3) that drives the hover while a ghost is dragged onto the map.
import { describe, expect, it } from 'vitest';
import { blipScale } from '../../game/layout';
import { CameoDrag } from '../cameoDrag';
import { ContinuousOutput } from '../continuous';
import { HoverTracker } from '../hover';
import { Joystick } from '../joystick';
import { KeyboardAdapter, type KeyIn } from '../keyboard';
import { ENEMY, RIFLE_A, SCREEN_H, SCREEN_W, openMap, ptr, setup, types, type FixtureOptions } from './helpers';

function frame(o: FixtureOptions = {}) {
  const f = setup(o);
  const hover = new HoverTracker();
  const keyboard = new KeyboardAdapter(f.ctx, { aim: () => false, abortDrag: () => false });
  const joystick = new Joystick(f.st);
  const out = new ContinuousOutput(f.ctx, keyboard, hover, joystick);
  const key = (code: string, isDown: boolean, m: Partial<KeyIn> = {}) => {
    const k: KeyIn = { code, key: '', repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: f.clock.t, ...m };
    return isDown ? keyboard.keyDown(k) : keyboard.keyUp(k);
  };
  return { ...f, hover, keyboard, joystick, out, key };
}

describe('hover', () => {
  it('writes screen, world, tile, entity and HUD flags; NaN when the pointer left', () => {
    const t = frame();
    t.hover.write(t.ctx);
    expect(t.st.hover).toEqual({ sx: NaN, sy: NaN, wx: NaN, wy: NaN, tx: -1, ty: -1, entityId: 0, overHud: false });
    const a = t.tile(12, 10);
    t.hover.setPointer('mouse', a.x, a.y);
    t.hover.write(t.ctx);
    expect(t.st.hover).toEqual({ sx: a.x, sy: a.y, wx: 200, wy: 168, tx: 12, ty: 10, entityId: RIFLE_A, overHud: false });
    t.hover.setPointer('mouse', SCREEN_W - 20, 100);
    t.hover.write(t.ctx);
    expect(t.st.hover).toMatchObject({ overHud: true, entityId: 0 });
    // The world point follows the camera under a still cursor.
    t.hover.setPointer('mouse', a.x, a.y);
    t.st.camera.x += 16;
    t.hover.write(t.ctx);
    expect(t.st.hover.tx).toBe(13);
    t.hover.leave('mouse');
    t.hover.write(t.ctx);
    expect(t.st.hover.sx).toBeNaN();
  });

  it('Tactical View: picks reach a whole blip (6 CSS px from the unit), not just its tiny footprint', () => {
    for (const dpr of [1, 2]) {
      const t = frame({ zoom: 0, dpr });
      const e = t.tile(26, 20); // ENEMY, 1 world px = 1/8 screen px here
      t.hover.setPointer('mouse', e.x + 4 * dpr, e.y + 3 * dpr); // 5 CSS px: a 7-px blip's corner
      t.hover.write(t.ctx);
      expect(t.st.hover.entityId).toBe(ENEMY);
      t.hover.setPointer('mouse', e.x + 8 * dpr, e.y);
      t.hover.write(t.ctx);
      expect(t.st.hover.entityId).toBe(0);
    }
  });

  it('a whole map has bigger blips (D-CLIENT-46): picks reach all of them too', () => {
    const t = frame({ controller: true });
    openMap(t);
    const b = blipScale(1, t.st.camera.tacticalPx);
    expect(b).toBeGreaterThan(1);
    const e = t.tile(26, 20); // ENEMY
    for (const [dx, dy] of [[3.4, 2.4], [-3.4, 2.4], [0, -3.4]]) {
      t.hover.setPointer('mouse', e.x + dx * b, e.y + dy * b);
      t.hover.write(t.ctx);
      expect(t.st.hover.entityId).toBe(ENEMY);
    }
    t.hover.setPointer('mouse', e.x + 7 * b, e.y);
    t.hover.write(t.ctx);
    expect(t.st.hover.entityId).toBe(0);
  });
});

describe('flight', () => {
  it('held WASD → FlyVector once per change; Shift → Boost only while flying', () => {
    const t = frame();
    t.out.update(16, true);
    expect(t.take()).toEqual([]);
    t.key('KeyW', true);
    t.out.update(16, true);
    t.out.update(16, true);
    t.key('ShiftLeft', true, { shift: true });
    t.out.update(16, true);
    t.key('KeyW', false, { shift: true });
    t.out.update(16, true);
    t.key('ShiftLeft', false);
    t.out.update(16, true);
    expect(t.take()).toEqual([
      { t: 'FlyVector', x: 0, y: -1 },
      { t: 'Boost', on: true },
      { t: 'FlyVector', x: 0, y: 0 },
      { t: 'Boost', on: false },
    ]);
  });

  it('the joystick drives the fly vector while active', () => {
    const t = frame({ layout: 'tablet', settings: { touchFlight: 'joystick' } });
    t.joystick.start(100, 500, 100, 452); // full deflection up (radius 42)
    t.out.update(16, true);
    t.joystick.end();
    t.out.update(16, true);
    const got = t.take();
    expect(got[0]).toMatchObject({ t: 'FlyVector', x: 0 });
    expect((got[0] as { y: number }).y).toBeCloseTo(-1);
    expect(got[1]).toEqual({ t: 'FlyVector', x: 0, y: 0 });
  });

  it('the Classic preset never flies', () => {
    const t = frame({ settings: { preset: 'classic' } });
    t.st.preset = 'classic';
    t.key('KeyW', true);
    t.out.update(16, true);
    expect(t.take()).toEqual([]);
  });
});

describe('panning', () => {
  it('arrow keys pan at the Settings speed, scaled by dt and by the zoom', () => {
    const t = frame();
    t.key('ArrowRight', true);
    t.out.update(100, true);
    // (240 + 96 × 5) CSS px/s × dpr 1 / scale 2 × 0.1 s = 36 world px
    expect(t.take()).toEqual([{ t: 'Pan', dx: 36, dy: 0 }]);
    t.st.camera.zoom = 4;
    t.out.update(50, true);
    expect(t.take()).toEqual([{ t: 'Pan', dx: 9, dy: 0 }]);
  });

  it('the screen edge pans with the mouse (not when unfocused, not with edgePanSpeed 0)', () => {
    const t = frame({ dpr: 2 });
    t.hover.setPointer('mouse', 4, SCREEN_H - 3);
    t.out.update(100, true);
    const [p] = t.take() as { t: 'Pan'; dx: number; dy: number }[];
    expect(p.t).toBe('Pan');
    expect(p.dx).toBeLessThan(0);
    expect(p.dy).toBeCloseTo(-p.dx); // diagonal: both axes at 1/√2
    t.hover.setPointer('mouse', SCREEN_W / 2, SCREEN_H / 2);
    t.out.update(100, true);
    t.hover.setPointer('mouse', 4, 300);
    t.out.update(100, false);
    t.hover.setPointer('touch', 4, 300);
    t.out.update(100, true);
    expect(t.take()).toEqual([]);
    const off = frame({ settings: { edgePanSpeed: 0 } });
    off.hover.setPointer('mouse', 0, 300);
    off.out.update(100, true);
    expect(off.take()).toEqual([]);
  });

  it('over the whole map (D-CLIENT-46) the edge has nothing to bring in; the arrows still move the frame', () => {
    const t = frame({ controller: true });
    openMap(t);
    t.hover.setPointer('mouse', 1, 300);
    t.out.update(100, true);
    expect(t.take()).toEqual([]);
    t.key('ArrowRight', true);
    t.out.update(100, true);
    expect(t.take()).toEqual([{ t: 'Pan', dx: 72 / (t.st.camera.tacticalPx / 16), dy: 0 }]);
    // One that scrolls has.
    const big = frame({ controller: true });
    openMap(big, 500);
    big.hover.setPointer('mouse', 1, 300);
    big.out.update(100, true);
    expect(types(big.take())).toEqual(['Pan']);
  });
});

describe('cameo drag (§17.3)', () => {
  function cameo() {
    const t = setup({ layout: 'tablet', controller: true });
    const hover = new HoverTracker();
    const c = new CameoDrag(t.ctx, hover);
    return { ...t, hover, c };
  }

  it('drags the ghost from a cameo, floating ~2 tiles above the finger, and places it on release', () => {
    const t = cameo();
    const p = (x: number, y: number) => ptr('touch', 3, x, y, t.clock.t);
    t.c.hudDown(p(1200, 300)); // a press the HUD consumed...
    t.client.intents.emit({ t: 'Build', id: 'barracks' }); // ...and turned into a Build
    t.clock.t += 30;
    t.c.move(p(1180, 300));
    t.c.move(p(700, 500));
    t.hover.write(t.ctx);
    // Lift: max(2 tiles × 16 × scale 2, 48 CSS px) = 64 px.
    expect(t.st.hover).toMatchObject({ sx: 700, sy: 436, overHud: false });
    t.c.move(p(1200, 500)); // back over the sidebar: no ghost
    t.hover.write(t.ctx);
    expect(t.st.hover.sx).toBeNaN();
    t.c.move(p(700, 500));
    t.take();
    t.c.up(p(700, 500));
    expect(t.take()).toEqual([{ t: 'PlacePlan', ...t.renderer.screenToWorld(700, 436), keep: false }]);
    expect(t.transport.sent.at(-1)).toMatchObject({ t: 'plan_add' });
    expect(t.st.placement).toBeNull();
    t.hover.write(t.ctx);
    expect(t.st.hover.sx).toBeNaN();
  });

  it('released over the HUD places nothing; a press that started no placement never drags', () => {
    const t = cameo();
    const p = (x: number, y: number) => ptr('touch', 3, x, y, t.clock.t);
    t.c.hudDown(p(1200, 300));
    t.client.intents.emit({ t: 'Build', id: 'barracks' });
    t.c.move(p(700, 500));
    t.c.up(p(1200, 500));
    expect(t.take().map((i) => i.t)).toEqual(['Build']);
    expect(t.st.placement).not.toBeNull();

    const u = cameo();
    u.clock.t += 1000; // the last Build is old
    u.c.hudDown(ptr('touch', 4, 1200, 300, u.clock.t));
    u.c.move(ptr('touch', 4, 700, 500, u.clock.t));
    u.hover.write(u.ctx);
    expect(u.st.hover.sx).toBeNaN();
    expect(u.c.owns(4)).toBe(false);
  });

  it('on the phone a drag-out adds a pending plan at the lifted ghost (§17.4: confirm with ✓)', () => {
    const t = setup({ layout: 'phone', controller: true });
    const hover = new HoverTracker();
    const c = new CameoDrag(t.ctx, hover);
    c.hudDown(ptr('touch', 3, 1200, 300, t.clock.t));
    t.client.intents.emit({ t: 'Build', id: 'barracks' });
    t.clock.t += 30;
    c.move(ptr('touch', 3, 1180, 300, t.clock.t));
    c.move(ptr('touch', 3, 700, 500, t.clock.t));
    expect(c.isDragging).toBe(true);
    t.take();
    c.up(ptr('touch', 3, 700, 500, t.clock.t));
    expect(types(t.take())).toEqual(['PlacePlan']);
    expect(t.st.placement?.ghosts.length).toBe(1); // pending, not sent
    expect(t.transport.sent.some((m) => (m as { t?: string }).t === 'plan_add')).toBe(false);
  });

  it('the mouse drags the ghost at the cursor (no lift)', () => {
    const t = cameo();
    t.c.hudDown(ptr('mouse', 1, 1200, 300, t.clock.t));
    t.client.intents.emit({ t: 'Build', id: 'barracks' });
    t.c.move(ptr('mouse', 1, 700, 500, t.clock.t));
    t.hover.write(t.ctx);
    expect(t.st.hover).toMatchObject({ sx: 700, sy: 500 });
  });
});
