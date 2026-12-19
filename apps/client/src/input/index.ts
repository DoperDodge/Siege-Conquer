// Input system (§17.0): the factory that wires DOM events to the device adapters and runs the
// per-frame part of input. Every adapter only emits device-independent intents (client.intents) and
// writes the input-owned ClientState fields (hover, dragBox, joystick, infoCard, placement.lineStart);
// gameplay lives in game/controller.ts.
//
//   keyboard.ts  KeyboardMouse, keys: binding tables (bindings.ts), Commander + Classic presets (§17.1, §17.2)
//   mouse.ts     KeyboardMouse, mouse: select / box / smart command / placement / wheel zoom (§17.1)
//   touch.ts     touch: pan, pinch, two-finger tap, joystick → tablet.ts (§17.3) / phone.ts (§17.4)
//   pencil.ts    Apple Pencil: drag = box select, hover = cursor (§17.3)
//   cameoDrag.ts drag a sidebar cameo onto the map (§17.3)
//   continuous.ts per-frame flight (FlyVector/Boost) and arrow / edge panning
//   hover.ts     ClientState.hover every frame
// All of them run at once, so hybrid devices (an iPad with a Magic Keyboard) get desktop bindings and
// touch together. Pointer coordinates are converted to physical canvas px here (CSS px × dpr).
//
// Browser rules (§17.0): preventDefault on bound keys only; the Keyboard Lock API in fullscreen on
// Chromium so Esc / F-keys reach the game; game keys are ignored while the chat input is open or a
// DOM text field has focus; the context menu and Safari's page pinch are suppressed on the canvas.
//
// Listener order: the HUD listens on the canvas itself (hud/pointer.ts) and its pointerdown closes the
// info card. Input's pointerdown / pointerup / pointercancel are window capture listeners, so they run
// before any canvas listener: input sees the card that a press closes (a tap that closes it does
// nothing else, except the rally tap), and a cameo dragged onto the map is placed by cameoDrag.ts at
// the lifted ghost before the HUD's release handler looks at the placement.
import type { GameClient } from '../game/client';
import type { Hud, InputSystem, Renderer } from '../game/contracts';
import { CameoDrag } from './cameoDrag';
import { createContext, type PointerAdapter, type PointerIn, type PointerKind } from './context';
import { ContinuousOutput } from './continuous';
import { HoverTracker } from './hover';
import { KeyboardAdapter, keyboardLockApi, lockCodes, type KeyIn } from './keyboard';
import { MouseAdapter } from './mouse';
import { OrbitInput } from './orbit';
import { PencilAdapter } from './pencil';
import { TouchAdapter } from './touch';

export { ACTIONS, DEFAULT_BINDINGS, chordLabel, compileBindings, keyLabel, listBindings, rebind, resetBindings } from './bindings';

/** <input> types that don't take text: game keys still work while one has focus. */
const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

function isTextField(el: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(el.type);
}

function kindOf(e: PointerEvent): PointerKind {
  return e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse';
}

export function createInput(canvas: HTMLCanvasElement, client: GameClient, renderer: Renderer, hud: Hud): InputSystem {
  const ctx = createContext(client, renderer, hud);
  const st = client.state;
  const hover = new HoverTracker();
  const mouse = new MouseAdapter(ctx);
  const touch = new TouchAdapter(ctx, hover);
  const pencil = new PencilAdapter(ctx, hover);
  const cameo = new CameoDrag(ctx, hover);
  // The drop phase and the landing (§4.1, §4.4): presses on the map pick a landing spot instead.
  const orbit = new OrbitInput(ctx, hover);
  const aimPt = { x: 0, y: 0 };
  const keyboard = new KeyboardAdapter(ctx, {
    aim(out) {
      if (!hover.point(aimPt)) return false;
      const w = ctx.toWorld(aimPt.x, aimPt.y);
      out.x = w.x;
      out.y = w.y;
      return true;
    },
    abortDrag: () => mouse.abortDrag(),
  });
  const continuous = new ContinuousOutput(ctx, keyboard, hover, touch.joystick);
  const adapterFor = (kind: PointerKind): PointerAdapter => (kind === 'mouse' ? mouse : kind === 'pen' ? pencil : touch);

  // ---- canvas rect (CSS px → physical px), cached: refreshed on press, resize and screen changes ----
  let rectL = 0;
  let rectT = 0;
  let rectW = 1;
  let rectH = 1;
  let rectFor = st.screen;
  const refreshRect = () => {
    const r = canvas.getBoundingClientRect();
    rectL = r.left;
    rectT = r.top;
    rectW = Math.max(1, r.width);
    rectH = Math.max(1, r.height);
    rectFor = st.screen;
  };
  refreshRect();

  // One reused sample per event (adapters never keep it).
  const pin: PointerIn = { id: 0, kind: 'mouse', x: 0, y: 0, button: -1, buttons: 0, meta: false, shift: false, ctrl: false, alt: false, t: 0 };
  const fill = (e: PointerEvent): PointerIn => {
    pin.id = e.pointerId;
    pin.kind = kindOf(e);
    pin.x = ((e.clientX - rectL) * st.screen.w) / rectW;
    pin.y = ((e.clientY - rectT) * st.screen.h) / rectH;
    pin.button = e.button;
    pin.buttons = e.buttons;
    pin.shift = e.shiftKey;
    pin.ctrl = e.ctrlKey;
    pin.alt = e.altKey;
    pin.meta = e.metaKey;
    pin.t = ctx.now();
    return pin;
  };

  // ---- pointers ----
  const onPointerDown = (e: PointerEvent) => {
    if (e.target !== canvas) return;
    refreshRect();
    const p = fill(e);
    if (p.shift) keyboard.modifierUsed();
    if (p.kind === 'mouse') hover.setPointer('mouse', p.x, p.y);
    else if (p.kind === 'pen') pencil.hover(p);
    if (ctx.hudHit(p.x, p.y)) {
      cameo.hudDown(p);
      return;
    }
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }
    if (p.kind === 'mouse') {
      // No middle-click autoscroll, text selection or image drag; focus is moved by hand below.
      e.preventDefault();
      if (st.infoCard) st.infoCard = null;
    }
    if (!st.chatOpen && document.activeElement !== canvas) canvas.focus({ preventScroll: true });
    if (orbit.active()) return orbit.down(p);
    adapterFor(p.kind).down(p);
  };

  const onPointerMove = (e: PointerEvent) => {
    const p = fill(e);
    if (e.target === canvas) {
      if (p.kind === 'mouse') hover.setPointer('mouse', p.x, p.y);
      else if (p.kind === 'pen') pencil.hover(p);
    }
    if (cameo.owns(p.id)) return cameo.move(p);
    if (orbit.owns(p.id)) return orbit.move(p);
    if (p.kind === 'mouse') {
      // Pointer Events chords: a second button pressed or released while one is held.
      if (e.button >= 0) mouse.chord(p);
      else mouse.move(p);
      return;
    }
    adapterFor(p.kind).move(p);
  };

  const onPointerUp = (e: PointerEvent) => {
    const p = fill(e);
    if (cameo.owns(p.id)) return cameo.up(p);
    if (orbit.owns(p.id)) return orbit.up(p);
    adapterFor(p.kind).up(p);
  };

  const onPointerCancel = (e: PointerEvent) => {
    const p = fill(e);
    if (cameo.owns(p.id)) return cameo.cancel(p);
    if (orbit.owns(p.id)) return orbit.cancel(p);
    adapterFor(p.kind).cancel(p);
  };

  const onPointerLeave = (e: PointerEvent) => {
    const kind = kindOf(e);
    if (kind === 'pen') pencil.leave();
    else if (kind === 'mouse') hover.leave('mouse');
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (orbit.active()) return; // the Orbital View always shows the whole map
    const x = ((e.clientX - rectL) * st.screen.w) / rectW;
    const y = ((e.clientY - rectT) * st.screen.h) / rectH;
    // ctrlKey wheel = trackpad pinch (Chromium, Firefox, Safari) or Ctrl+wheel: both zoom.
    mouse.wheel(x, y, e.deltaY, e.deltaMode, e.ctrlKey, ctx.now());
  };

  const prevent = (e: Event) => e.preventDefault();

  // ---- keys ----
  const kin: KeyIn = { code: '', key: '', repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: 0 };
  const fillKey = (e: KeyboardEvent): KeyIn => {
    kin.code = e.code;
    kin.key = e.key;
    kin.repeat = e.repeat;
    kin.shift = e.shiftKey;
    kin.ctrl = e.ctrlKey;
    kin.alt = e.altKey;
    kin.meta = e.metaKey;
    kin.typing = e.isComposing || isTextField(e.target) || isTextField(document.activeElement);
    kin.t = ctx.now();
    return kin;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (keyboard.keyDown(fillKey(e))) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (keyboard.keyUp(fillKey(e))) e.preventDefault();
  };

  // ---- focus, visibility, fullscreen ----
  const releaseAll = () => {
    keyboard.blur();
    mouse.reset();
    touch.reset();
    pencil.reset();
    cameo.reset();
    orbit.reset();
    continuous.stop();
  };
  const onBlur = () => releaseAll();
  const onVisibility = () => {
    if (document.hidden) releaseAll();
  };
  const lockApi = keyboardLockApi();
  let locked = false;
  const onFullscreen = () => {
    if (!lockApi) return;
    if (document.fullscreenElement && !locked) {
      locked = true;
      lockApi.lock(lockCodes(keyboard.bindings())).catch(() => {
        locked = false;
      });
    } else if (!document.fullscreenElement && locked) {
      locked = false;
      lockApi.unlock();
    }
  };
  const onResize = () => refreshRect();

  const opts = { passive: false } as const;
  const capture = { capture: true } as const;
  window.addEventListener('pointerdown', onPointerDown, capture);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('lostpointercapture', onPointerCancel);
  canvas.addEventListener('wheel', onWheel, opts);
  canvas.addEventListener('contextmenu', prevent);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp, capture);
  window.addEventListener('pointercancel', onPointerCancel, capture);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('fullscreenchange', onFullscreen);
  // Safari: stop the page-level pinch zoom (touch-action: none covers the other browsers).
  document.addEventListener('gesturestart', prevent, opts);
  document.addEventListener('gesturechange', prevent, opts);
  onFullscreen();

  return {
    update(dtMs) {
      if (rectFor !== st.screen) refreshRect();
      const now = ctx.now();
      mouse.update();
      touch.update(now);
      pencil.update(now);
      hover.write(ctx);
      continuous.update(dtMs, document.hasFocus());
    },
    destroy() {
      window.removeEventListener('pointerdown', onPointerDown, capture);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('lostpointercapture', onPointerCancel);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', prevent);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp, capture);
      window.removeEventListener('pointercancel', onPointerCancel, capture);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('gesturestart', prevent);
      document.removeEventListener('gesturechange', prevent);
      if (locked && lockApi) lockApi.unlock();
      locked = false;
      keyboard.blur();
      mouse.reset();
      touch.reset();
      pencil.reset();
      orbit.reset();
      cameo.destroy();
      hover.reset();
      st.dragBox = null;
      st.joystick = null;
    },
  };
}
