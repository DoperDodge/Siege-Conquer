// STUB input system (written by the client-core module so the match is playable end to end).
// The input module replaces these internals with the real adapters (KeyboardMouse, TouchPhone,
// TouchTablet, Pencil; rebinding; §17) but MUST keep the factory signature:
//   createInput(canvas, client, renderer, hud): InputSystem   (see game/contracts.ts)
// Adapters only emit intents (client.intents.emit) and write client.state.hover; gameplay lives in
// game/controller.ts.
import type { SidebarTab } from '@fallpoint/shared';
import type { GameClient } from '../game/client';
import type { Hud, InputSystem, Renderer } from '../game/contracts';
import { pickEntityAt } from '../game/hittest';

const TABS: SidebarTab[] = ['CMD', 'IND', 'PWR', 'DEF', 'INF', 'VEH', 'AIR', 'SPC'];

export function createInput(canvas: HTMLCanvasElement, client: GameClient, renderer: Renderer, hud: Hud): InputSystem {
  const st = client.state;
  const emit = client.intents.emit.bind(client.intents);
  const keys = new Set<string>();
  let px = NaN; // pointer, physical px
  let py = NaN;
  let down: { button: number; sx: number; sy: number; drag: boolean; pointerId: number } | null = null;
  const touches = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  let quickBuild = false;

  const phys = (e: PointerEvent | WheelEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * st.screen.w) / Math.max(1, r.width), y: ((e.clientY - r.top) * st.screen.h) / Math.max(1, r.height) };
  };
  const world = (sx: number, sy: number) => renderer.screenToWorld(sx, sy);
  const thresh = () => st.settings.dragThresholdPx * st.screen.dpr;

  const onPointerDown = (e: PointerEvent) => {
    canvas.focus();
    const p = phys(e);
    px = p.x;
    py = p.y;
    if (e.pointerType === 'touch') touches.set(e.pointerId, p);
    if (hud.hitTest(p.x, p.y)) return;
    canvas.setPointerCapture(e.pointerId);
    down = { button: e.button, sx: p.x, sy: p.y, drag: false, pointerId: e.pointerId };
  };

  const onPointerMove = (e: PointerEvent) => {
    const p = phys(e);
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
      const prev = touches.get(e.pointerId)!;
      touches.set(e.pointerId, p);
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist && Math.abs(d - pinchDist) > 60 * st.screen.dpr) {
          emit({ t: 'Zoom', delta: d > pinchDist ? 1 : -1, anchorX: (a.x + b.x) / 2, anchorY: (a.y + b.y) / 2 });
          pinchDist = d;
        } else if (!pinchDist) pinchDist = d;
        down = null;
        return;
      }
      if (down && (down.drag || Math.hypot(p.x - down.sx, p.y - down.sy) > thresh())) {
        down.drag = true;
        const s = renderer.nativeSize().scale;
        emit({ t: 'Pan', dx: -(p.x - prev.x) / s, dy: -(p.y - prev.y) / s });
      }
      px = p.x;
      py = p.y;
      return;
    }
    const dx = p.x - px;
    const dy = p.y - py;
    px = p.x;
    py = p.y;
    if (!down) return;
    if (!down.drag && Math.hypot(p.x - down.sx, p.y - down.sy) > thresh()) down.drag = true;
    if (down.drag && down.button === 1) {
      const s = renderer.nativeSize().scale;
      emit({ t: 'Pan', dx: -dx / s, dy: -dy / s });
    }
    if (down.drag && down.button === 0 && st.placement && !st.placement.lineStart) {
      const w = world(down.sx, down.sy);
      st.placement.lineStart = { tx: Math.round(w.x / 16 - 0.5), ty: Math.round(w.y / 16 - 0.5) };
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    const p = phys(e);
    if (e.pointerType === 'touch') {
      touches.delete(e.pointerId);
      if (touches.size < 2) pinchDist = 0;
    }
    const d = down;
    down = null;
    if (!d || d.pointerId !== e.pointerId) return;
    const w = world(p.x, p.y);
    const touch = e.pointerType === 'touch';
    if (d.button === 0) {
      if (st.placement) {
        if (d.drag) {
          const a = world(d.sx, d.sy);
          emit({ t: 'PlaceLine', x0: a.x, y0: a.y, x1: w.x, y1: w.y, keep: e.shiftKey });
        } else if (!touch || !d.drag) emit({ t: 'PlacePlan', x: w.x, y: w.y, keep: e.shiftKey });
        return;
      }
      if (d.drag && !touch) {
        const a = world(d.sx, d.sy);
        emit({ t: 'BoxSelect', x0: a.x, y0: a.y, x1: w.x, y1: w.y, add: e.shiftKey });
        return;
      }
      if (d.drag) return; // touch pan
      const id = pickEntityAt(client, w.x, w.y, { slop: touch ? 4 : 0 });
      if (e.altKey) emit({ t: 'Ping', x: w.x, y: w.y });
      else if (st.mode !== 'normal' && st.mode !== 'sell' && st.mode !== 'repair' && st.mode !== 'place') emit({ t: 'Command', x: w.x, y: w.y, target: id || undefined, queue: e.shiftKey });
      else if (touch && st.selection.size && (!id || client.relation(client.units.get(id)?.owner ?? client.structures.get(id)?.owner ?? -1) !== 'own')) emit({ t: 'Command', x: w.x, y: w.y, target: id || undefined, queue: st.queueToggle });
      else if (e.ctrlKey && id) emit({ t: 'SelectType', id, scope: 'screen', add: e.shiftKey });
      else if (e.detail >= 2 && id) emit({ t: 'SelectType', id, scope: 'screen' });
      else emit({ t: 'Select', id: id || null, add: e.shiftKey });
    } else if (d.button === 2 && !d.drag) {
      if (st.placement) {
        emit({ t: 'Cancel' });
        return;
      }
      const id = pickEntityAt(client, w.x, w.y);
      emit({ t: 'Command', x: w.x, y: w.y, target: id || undefined, queue: e.shiftKey, attackMove: e.ctrlKey && !id && !e.altKey, forceFire: e.ctrlKey && (!!id || e.altKey), forceMove: e.altKey && !e.ctrlKey });
    }
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = phys(e);
    if (hud.hitTest(p.x, p.y)) {
      emit({ t: 'SidebarScroll', delta: Math.sign(e.deltaY) });
      return;
    }
    emit({ t: 'Zoom', delta: e.deltaY < 0 ? 1 : -1, anchorX: p.x, anchorY: p.y });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (st.chatOpen || st.menuOpen) {
      if (e.code === 'Escape' && st.menuOpen) emit({ t: 'Menu', open: false });
      return;
    }
    keys.add(e.code);
    const w = Number.isNaN(px) ? null : world(px, py);
    const cmdrPreset = st.preset === 'commander';
    const handled = () => e.preventDefault();
    if (quickBuild && /^Key[A-Z]$/.test(e.code)) {
      quickBuild = false;
      emit({ t: 'QuickBuild', letter: e.code.slice(3) });
      return handled();
    }
    const fkey = /^F([1-8])$/.exec(e.code);
    if (fkey) {
      emit({ t: 'SidebarTab', tab: TABS[Number(fkey[1]) - 1] });
      return handled();
    }
    const digit = /^Digit(\d)$/.exec(e.code);
    if (digit) {
      const index = Number(digit[1]);
      emit({ t: 'ControlGroup', index, op: e.ctrlKey ? 'assign' : e.shiftKey ? 'add' : 'recall' });
      return handled();
    }
    switch (e.code) {
      case 'Escape':
      case 'F10':
        emit(e.code === 'F10' ? { t: 'Menu' } : { t: 'Cancel' });
        return handled();
      case 'Space':
        emit({ t: 'SnapToCommander' });
        return handled();
      case 'KeyF':
        emit({ t: 'CameraFollow' });
        return handled();
      case 'KeyM':
        emit({ t: 'ToggleOverlay', overlay: 'tactical' });
        return handled();
      case 'KeyO':
        emit({ t: 'ToggleOverlay', overlay: 'grid' });
        return handled();
      case 'Home':
        emit({ t: 'JumpCore' });
        return handled();
      case 'Backspace':
        emit({ t: 'JumpAlert' });
        return handled();
      case 'KeyR':
        if (st.placement) emit({ t: 'Rotate' });
        return handled();
      case 'Backquote':
        emit({ t: 'SelectSpecial', what: 'commander' });
        return handled();
      case 'KeyN':
        emit({ t: 'SelectSpecial', what: 'idle_builders' });
        return handled();
      case 'KeyB':
        quickBuild = true;
        return handled();
      case 'KeyK':
        emit({ t: 'SetMode', mode: st.mode === 'sell' ? 'normal' : 'sell' });
        return handled();
      case 'KeyJ':
        emit({ t: 'SetMode', mode: st.mode === 'repair' ? 'normal' : 'repair' });
        return handled();
      case 'KeyV':
        emit({ t: 'UnitOrder', order: 'stop' });
        return handled();
      case 'KeyH':
        emit({ t: 'UnitOrder', order: 'hold' });
        return handled();
      case 'KeyG':
        emit({ t: 'SetMode', mode: 'guard' });
        return handled();
      case 'KeyP':
        emit({ t: 'SetMode', mode: 'patrol' });
        return handled();
      case 'Enter':
        emit({ t: 'OpenChat', team: !e.shiftKey });
        return handled();
      case 'Tab':
        emit({ t: 'ToggleOverlay', overlay: 'scoreboard', on: true });
        return handled();
      case 'KeyQ':
      case 'KeyE':
      case 'KeyT':
        if (cmdrPreset) emit({ t: 'Ability', slot: e.code.slice(3) as 'Q' | 'E' | 'T', x: w?.x, y: w?.y, target: w ? pickEntityAt(client, w.x, w.y) || undefined : undefined });
        return handled();
      case 'KeyZ':
      case 'KeyX':
      case 'KeyC':
        emit({ t: 'Ability', slot: e.code.slice(3) as 'Z' | 'X' | 'C', x: w?.x, y: w?.y });
        return handled();
      case 'KeyA':
        if (e.ctrlKey) {
          emit({ t: 'SelectSpecial', what: 'army' });
          return handled();
        }
        if (!cmdrPreset) emit({ t: 'SetMode', mode: 'attack_move' });
        return;
      case 'KeyS':
        if (!cmdrPreset) emit({ t: 'UnitOrder', order: 'stop' });
        return;
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.code);
    if (e.code === 'Tab') emit({ t: 'ToggleOverlay', overlay: 'scoreboard', on: false });
  };
  const onBlur = () => keys.clear();
  const onContext = (e: Event) => e.preventDefault();

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  let lastFly = '';
  return {
    update(dtMs) {
      // Hover (for placement preview / tooltips).
      const h = st.hover;
      h.sx = px;
      h.sy = py;
      if (!Number.isNaN(px)) {
        const w = world(px, py);
        h.wx = w.x;
        h.wy = w.y;
        h.tx = Math.floor(w.x / 16);
        h.ty = Math.floor(w.y / 16);
        h.overHud = hud.hitTest(px, py);
      }
      // Commander flight (WASD, ignored with Ctrl/Alt — §17.1) and arrow-key panning.
      const mod = keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('AltLeft') || keys.has('AltRight');
      let fx = 0;
      let fy = 0;
      if (st.preset === 'commander' && !mod) {
        fx = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
        fy = (keys.has('KeyS') ? 1 : 0) - (keys.has('KeyW') ? 1 : 0);
      }
      const boost = keys.has('ShiftLeft') || keys.has('ShiftRight');
      const fly = `${fx},${fy},${boost && (fx || fy) ? 1 : 0}`;
      if (fly !== lastFly) {
        lastFly = fly;
        const n = fx && fy ? Math.SQRT1_2 : 1;
        emit({ t: 'FlyVector', x: fx * n, y: fy * n });
        emit({ t: 'Boost', on: boost && (fx !== 0 || fy !== 0) });
      }
      const pan = (st.settings.edgePanSpeed + 3) * 0.12 * dtMs;
      const ax = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
      const ay = (keys.has('ArrowDown') ? 1 : 0) - (keys.has('ArrowUp') ? 1 : 0);
      if (ax || ay) emit({ t: 'Pan', dx: ax * pan, dy: ay * pan });
    },
    destroy() {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    },
  };
}
