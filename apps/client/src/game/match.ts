// In-match canvas: Pixi application, renderer/HUD/input factories, the frame loop and resize handling.
//
// Pixel rules (§19.1, §21.7): antialias off, roundPixels on, nearest-neighbour textures everywhere,
// resolution 1 with a manually sized backing store = CSS size × devicePixelRatio (exact device pixels
// via devicePixelContentBoxSize where supported), so every integer scale is computed on physical
// pixels. The renderer draws the world into a native-resolution target and upscales it by an integer.
//
// Loop (requestAnimationFrame): client.beginFrame → input.update → controller.update →
// renderer.update → hud.update → app.render (the last three pause while the post-match screen covers the canvas).
import { Application, TextureSource } from 'pixi.js';
import { createHud } from '../hud/index';
import { createInput } from '../input/index';
import { createRenderer } from '../render/index';
import type { GameClient } from './client';
import type { Hud, InputSystem, Renderer } from './contracts';
import { GameController } from './controller';
import { defaultZoom, resolveLayout, screenHudScale, usableSize } from './layout';
import { onSafeArea, safeArea } from './safearea';
import type { Screen } from './state';

export interface MatchHandle {
  readonly app: Application;
  readonly controller: GameController;
  readonly renderer: Renderer;
  readonly hud: Hud;
  readonly input: InputSystem;
  destroy(): void;
}

/** Physical backing-store size for a host element (exact device pixels when the browser reports them), and its strips. */
function measure(host: HTMLElement, entry?: ResizeObserverEntry): Screen {
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(1, host.clientWidth);
  const cssH = Math.max(1, host.clientHeight);
  // Exact device pixels when reported and plausible (some emulators report CSS px here).
  let dp = entry?.devicePixelContentBoxSize?.[0];
  if (dp && (Math.abs(dp.inlineSize - cssW * dpr) > dpr + 1 || Math.abs(dp.blockSize - cssH * dpr) > dpr + 1)) dp = undefined;
  const w = dp ? dp.inlineSize : Math.round(cssW * dpr);
  const h = dp ? dp.blockSize : Math.round(cssH * dpr);
  const a = safeArea();
  const px = (css: number) => Math.ceil(css * dpr);
  return { w: Math.max(1, w), h: Math.max(1, h), cssW, cssH, dpr, safe: { l: px(a.l), t: px(a.t), r: px(a.r), b: px(a.b) } };
}

function sameScreen(a: Screen, b: Screen): boolean {
  const { safe: p } = a;
  const { safe: q } = b;
  return a.w === b.w && a.h === b.h && a.dpr === b.dpr && a.cssW === b.cssW && a.cssH === b.cssH && p.l === q.l && p.t === q.t && p.r === q.r && p.b === q.b;
}

/** `onDrawn` is called once, after the first frame that shows the match. */
export async function mountMatch(host: HTMLElement, client: GameClient, onDrawn?: () => void): Promise<MatchHandle> {
  TextureSource.defaultOptions.scaleMode = 'nearest';
  const st = client.state;
  const m = measure(host);
  st.screen = m;
  st.layout = resolveLayout(st.settings);
  st.preset = st.settings.preset;
  st.hudScale = screenHudScale(st.layout, m, st.settings.hudScaleStep);
  const free = usableSize(m);
  st.camera.zoom = st.camera.lastZoom = defaultZoom(free.w, free.h, st.layout, m.dpr);
  // Touch follow-camera flight: the ship follows the camera, so the camera must not follow the ship.
  if (st.layout !== 'desktop') st.camera.follow = false;

  const app = new Application();
  await app.init({
    width: m.w,
    height: m.h,
    resolution: 1,
    autoDensity: false,
    antialias: false,
    roundPixels: true,
    background: 0x2e222f,
    preference: 'webgl',
    powerPreference: 'high-performance',
    autoStart: false,
    sharedTicker: false,
    hello: false,
  });
  app.ticker.stop();
  const canvas = app.canvas;
  canvas.style.width = `${m.cssW}px`;
  canvas.style.height = `${m.cssH}px`;
  canvas.style.imageRendering = 'pixelated';
  canvas.style.touchAction = 'none';
  canvas.style.display = 'block';
  canvas.tabIndex = 0;
  canvas.style.outline = 'none'; // the browser's focus ring is off-palette (§19.1)
  canvas.setAttribute('aria-label', 'FALLPOINT match view');
  host.appendChild(canvas);

  const renderer = createRenderer(app, client);
  const hud = createHud(app, client);
  const controller = new GameController(client, renderer);
  const input = createInput(canvas, client, renderer, hud);
  renderer.resize(m.w, m.h);
  hud.resize(m.w, m.h);

  // Centre the camera on the Core (or commander) once the first snapshot is in.
  let centred = false;
  const centre = () => {
    if (centred || !client.ready) return;
    const core = client.core();
    const cm = client.commander();
    if (client.initialCamera) {
      // A rejoin after a reload: where this player was looking (§22.4).
      st.camera.x = client.initialCamera.x;
      st.camera.y = client.initialCamera.y;
    } else if (core) {
      st.camera.x = Math.round((core.tx + core.w / 2) * 16);
      st.camera.y = Math.round((core.ty + core.h / 2) * 16);
    } else if (cm) {
      st.camera.x = Math.round(cm.x / 256);
      st.camera.y = Math.round(cm.y / 256);
    } else return;
    centred = true;
  };
  const offView = client.onView(centre);
  centre();

  // Debug/test hook for browser checks (dev builds or ?debug=1): window.__fp = { client, state, renderer, hud }.
  const debug = import.meta.env.DEV || new URLSearchParams(location.search).has('debug');
  const g = globalThis as { __fp?: unknown };
  if (debug) g.__fp = { client, state: st, renderer, hud, app };

  // ---- resize ----
  const applySize = (entry?: ResizeObserverEntry) => {
    const s = measure(host, entry);
    if (sameScreen(s, st.screen)) return;
    st.screen = s;
    st.layout = resolveLayout(st.settings);
    st.hudScale = screenHudScale(st.layout, s, st.settings.hudScaleStep);
    canvas.style.width = `${s.cssW}px`;
    canvas.style.height = `${s.cssH}px`;
    app.renderer.resize(s.w, s.h);
    renderer.resize(s.w, s.h);
    hud.resize(s.w, s.h);
  };
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver((entries) => applySize(entries[0]));
    try {
      ro.observe(host, { box: 'device-pixel-content-box' });
    } catch {
      ro.observe(host);
    }
  }
  const onWinResize = () => applySize();
  window.addEventListener('resize', onWinResize);
  const offSafe = onSafeArea(onWinResize);

  // ---- pause offline matches while the tab is hidden (D-CLIENT-9) ----
  const onVisibility = () => {
    if (client.transport.kind !== 'local') return;
    if (document.hidden) client.transport.setPaused(true);
    else if (!st.menuOpen) client.transport.setPaused(false);
  };
  document.addEventListener('visibilitychange', onVisibility);

  // ---- frame loop ----
  let raf = 0;
  let last = performance.now();
  let fpsAcc = 0;
  let fpsFrames = 0;
  let odd = false;
  let destroyed = false;
  let drawn = false;
  const frame = (now: number) => {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    const shows = client.ready;
    // §21.7 battery saver: 30 fps by skipping every other display frame.
    odd = !odd;
    if (st.settings.batterySaver && odd) return;
    const dt = Math.min(250, now - last);
    last = now;
    const t0 = performance.now();
    try {
      client.beginFrame(now);
      input.update(dt);
      controller.update(now, dt);
      // The post-match screen hides the canvas completely: nothing to draw until the player looks around again.
      if (st.finale?.stage !== 'results') {
        renderer.update(now);
        hud.update(now);
        app.render();
      }
    } catch (e) {
      console.error('[frame]', e);
    }
    if (shows && !drawn) {
      drawn = true;
      onDrawn?.();
    }
    st.perf.frameMs = performance.now() - t0;
    fpsAcc += dt;
    fpsFrames++;
    if (fpsAcc >= 500) {
      st.perf.fps = Math.round((fpsFrames * 1000) / fpsAcc);
      fpsAcc = 0;
      fpsFrames = 0;
    }
  };
  raf = requestAnimationFrame(frame);

  return {
    app,
    controller,
    renderer,
    hud,
    input,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', onWinResize);
      offSafe();
      document.removeEventListener('visibilitychange', onVisibility);
      offView();
      if (debug) delete g.__fp;
      input.destroy();
      controller.destroy();
      hud.destroy();
      renderer.destroy();
      app.destroy({ removeView: true }, { children: true, texture: true, textureSource: true });
    },
  };
}
