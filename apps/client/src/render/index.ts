// The pixel renderer (§19.1–§19.4, §21.7, §18.6): createRenderer(app, client) per game/contracts.ts.
//
// Pixel zoom (camera.zoom 1..6), every frame (§21.7):
//   1. view.ts turns camera + screen into a native target of ceil(screen / s) + 2 px whose texel (0, 0) is world px
//      (viewX, viewY), the camera rounded to whole native pixels (§19.1 rule 3);
//   2. the world container (offset by −viewX, −viewY) is rendered into the world target: chunked tile layer
//      (chunks.ts), decals, y-sorted ground entities, aircraft shadows, aircraft / commanders (entities.ts, plus
//      the benchmark scene), shield bubbles (shield.ts), ropes and mines (gadgets.ts), effects (effects.ts);
//   3. the fog pass (fog.ts) copies it into the final target through the dithered fog / palette-LUT shader;
//   4. smoke clouds (gadgets.ts), whatever flies over them and the overlays (overlays.ts) are drawn on top of the final
//      target, unaffected by fog;
//   5. one stage sprite shows the final target scaled by the integer s at an integer screen offset, nearest
//      sampling: every native pixel is an exact s×s block (§21.7 step 8). The HUD is drawn above it (§21.7 step 9).
// Tactical View (zoom 0, §18.6) skips the targets and draws the strategic map straight on screen (tactical.ts); in the
// drop phase that is the Orbital View instead (orbit.ts, §4.1). During the landing (§4.4) the pixel zoom shows your pod
// falling (landing.ts, over the fog) and the fog darkens the ground around your spot until the Core is down; a Core
// Relaunch (§13.8) lifts off and comes down the same way.
// Screen shake (ClientState.shake, §4.4 impact) offsets the camera by whole world px, never a fraction (§19.1 rule 10).
//
// screenToWorld / worldToScreen / nativeSize recompute the same geometry from the current camera and screen, so
// input, controller and hit-testing always agree with what is (or is about to be) drawn, in both modes.
// Stats for the benchmark (§26 M0) are published on globalThis.__fpRender every frame.
import { MASTER_PALETTE } from '@fallpoint/shared/data/palette';
import { FOG_VISIBLE } from '@fallpoint/shared/net/index';
import { orbitPhase } from '../game/drop';
import { Container, RenderTexture, Sprite, type Application } from 'pixi.js';
import { getArt } from '../assets/art';
import type { GameClient } from '../game/client';
import type { Renderer } from '../game/contracts';
import { cameraAnchor } from '../game/state';
import { BenchScene } from './bench';
import { AimLayer } from './aim';
import { BrMarks } from './brmarks';
import { VeilLayer } from './veil';
import { ChunkLayer } from './chunks';
import { ArtKeys, MarkList, RingCache, rampForOwner, type RenderCtx } from './context';
import { CoreBlasts, FxClock } from './blast';
import { EffectsLayer } from './effects';
import { EntityLayers } from './entities';
import { FogLayer } from './fog';
import { Gadgets } from './gadgets';
import { Garrisons } from './garrison';
import { LandingFx, coreVision, landingFog } from './landing';
import { OrbitView } from './orbit';
import { OverlayLayer } from './overlays';
import { Shields } from './shield';
import { DitherCache, FrameCache, Swatches } from './sprites';
import { TacticalView } from './tactical';
import { computeView, createViewGeom, nativeSizeOf, screenToWorld, visibleWorldRect, worldToScreen, type ViewGeom } from './view';

/** Per-frame renderer stats (globalThis.__fpRender). */
export interface RenderStats {
  /** Sprites drawn this frame (all layers, including tile chunks, overlays and the screen sprite). */
  sprites: number;
  /** Tile chunks built since the renderer started. */
  chunksBuilt: number;
  /** Tile chunks currently cached. */
  chunksCached: number;
  /** Entities (units, structures, ghosts, pickups, benchmark sprites) drawn this frame. */
  drawnEntities: number;
  /** CPU time of renderer.update this frame (ms). */
  ms: number;
}

/** World px around the visible rect still processed (sprites reaching in from outside: tall structures, lifts). */
const CULL_MARGIN = 24;
const CLEAR = MASTER_PALETTE[0];
/** Fog version used for the benchmark's all-visible fog (never a real GameClient version). */
const BENCH_FOG_VERSION = -1000;

/** Whole-pixel shake offset at `now` (world px; 0 when idle): amplitude falls linearly to 0, direction re-rolled every 33 ms. */
export function shakeOffset(sh: { t0: number; amp: number; ms: number } | null, now: number, out: { x: number; y: number }): { x: number; y: number } {
  out.x = 0;
  out.y = 0;
  if (!sh) return out;
  const age = now - sh.t0;
  if (age < 0 || age >= sh.ms) return out;
  const a = sh.amp * (1 - age / sh.ms);
  const step = Math.floor(age / 33);
  const h = Math.imul(step + 1, 0x9e3779b1) >>> 0;
  out.x = Math.round(a * (((h & 0xffff) / 0xffff) * 2 - 1));
  out.y = Math.round(a * (((h >>> 16) / 0xffff) * 2 - 1));
  return out;
}

export function createRenderer(app: Application, client: GameClient): Renderer {
  const st = client.state;
  const pixi = app.renderer;
  const lib = getArt();
  const frames = new FrameCache(lib);
  const dither = new DitherCache(lib);
  const swatch = new Swatches();
  const rings = new RingCache();
  const art = new ArtKeys(lib);
  const marks = new MarkList();
  const geom = createViewGeom();
  const apiGeom = createViewGeom();
  const ctx: RenderCtx = {
    client,
    st,
    lib,
    frames,
    dither,
    swatch,
    rings,
    art,
    marks,
    geom,
    cull: { x0: 0, y0: 0, x1: 0, y1: 0 },
    now: 0,
    fx: new FxClock(),
    blasts: new CoreBlasts(),
    garrisons: new Garrisons(),
    ramp: (owner) => rampForOwner(client, owner),
  };

  const chunks = new ChunkLayer(pixi, frames, dither);
  const entities = new EntityLayers();
  const effects = new EffectsLayer(st.layout !== 'desktop' || st.settings.batterySaver);
  const shields = new Shields();
  const gadgets = new Gadgets();
  const overlays = new OverlayLayer();
  const tactical = new TacticalView();
  const orbit = new OrbitView();
  const landing = new LandingFx();
  const veils = new VeilLayer();
  const brmarks = new BrMarks();
  const aim = new AimLayer();
  const bench = new BenchScene();
  const fog = new FogLayer();

  // Offscreen roots (never on the stage): world → world target, fog → final target, overlays → final target.
  const worldRoot = new Container();
  worldRoot.addChild(chunks.layer.container, effects.decals.container, entities.ground.container, entities.shadows.container, entities.air.container, shields.layer.container, gadgets.layer.container, effects.layer.container);
  const fogRoot = new Container();
  fogRoot.addChild(fog.mesh);
  const overlayRoot = new Container();
  overlayRoot.addChild(gadgets.clouds.container, entities.high.container, veils.layer.container, overlays.layer.container, brmarks.layer.container, aim.layer.container, landing.layer.container);

  // On the stage, under the HUD (the renderer is created first; addChildAt(0) keeps it at the bottom anyway).
  const stageRoot = new Container();
  const screenSprite = new Sprite();
  screenSprite.visible = false;
  stageRoot.addChild(screenSprite, tactical.root, orbit.root);
  app.stage.addChildAt(stageRoot, 0);

  let worldRT: RenderTexture | null = null;
  let finalRT: RenderTexture | null = null;
  let screenW = Math.max(1, st.screen.w || pixi.width);
  let screenH = Math.max(1, st.screen.h || pixi.height);
  let lastInfo: unknown = null;
  let terrainVersion = -1;
  let destroyed = false;

  const stats: RenderStats = { sprites: 0, chunksBuilt: 0, chunksCached: 0, drawnEntities: 0, ms: 0 };
  const g = globalThis as { __fpRender?: RenderStats };
  g.__fpRender = stats;

  /** (Re)create the two native targets when the size changes (resize or zoom change). */
  const ensureTargets = (w: number, h: number): void => {
    if (worldRT && finalRT && worldRT.width === w && worldRT.height === h) return;
    const oldWorld = worldRT;
    const oldFinal = finalRT;
    worldRT = RenderTexture.create({ width: w, height: h, scaleMode: 'nearest', antialias: false });
    finalRT = RenderTexture.create({ width: w, height: h, scaleMode: 'nearest', antialias: false });
    screenSprite.texture = finalRT;
    fog.releaseWorld();
    oldWorld?.destroy(true);
    oldFinal?.destroy(true);
  };

  /** This frame's shake offset (world px), applied to the camera in pixel zoom. */
  const shake = { x: 0, y: 0 };
  /** Geometry of the current camera / screen (shared by the frame and the coordinate API). */
  const currentGeom = (out: ViewGeom): ViewGeom =>
    computeView(out, screenW, screenH, st.camera.x + (st.camera.zoom > 0 ? shake.x : 0), st.camera.y + (st.camera.zoom > 0 ? shake.y : 0), st.camera.zoom, st.hudScale, st.camera.tacticalPx, cameraAnchor(st));

  // The landing's fog (landing.ts): its own versions, never a GameClient fog version (≥ 0) or the benchmark's.
  let landFog: Uint8Array | null = null;
  let landFogKey = '';
  let landFogVersion = -2000;
  const landingFogStates = (): Uint8Array | null => {
    const v = client.view;
    const land = v && v.phase === 'landing' ? v.you.drop?.land ?? null : null;
    const info = client.info;
    if (!land || !client.fog || !info) return null;
    const key = `${land.tx},${land.ty},${client.fogVersion},${info.mapW}`;
    if (key !== landFogKey) {
      landFogKey = key;
      landFogVersion--;
      if (!landFog || landFog.length !== client.fog.length) landFog = new Uint8Array(client.fog.length);
      landingFog(client.fog, info.mapW, info.mapH, land.tx, land.ty, coreVision(), landFog);
    }
    return landFog;
  };

  let benchFogStates: Uint8Array | null = null;
  const benchFog = (w: number, h: number): Uint8Array => {
    if (!benchFogStates || benchFogStates.length !== w * h) benchFogStates = new Uint8Array(w * h).fill(FOG_VISIBLE);
    return benchFogStates;
  };

  const drawPixelZoom = (): void => {
    const info = client.info!;
    ensureTargets(geom.rtW, geom.rtH);
    const wrt = worldRT!;
    const frt = finalRT!;
    worldRoot.position.set(-geom.viewX, -geom.viewY);
    chunks.draw(info, geom.viewX, geom.viewY, geom.viewX + geom.rtW, geom.viewY + geom.rtH);
    entities.draw(ctx, st.bench > 0 ? bench : null);
    shields.draw(ctx);
    gadgets.draw(ctx);
    effects.draw(ctx, entities.beams, entities.beamCount);
    // The benchmark scene is a renderer stress test: its sprites orbit the whole view, so the fog pass runs (same
    // cost) with everything visible instead of hiding most of them in shroud.
    const lf = st.bench > 0 ? null : landingFogStates();
    const fogStates = st.bench > 0 ? benchFog(info.mapW, info.mapH) : lf ?? client.fog;
    if (fogStates) {
      pixi.render({ container: worldRoot, target: wrt, clear: true, clearColor: CLEAR });
      fog.updateFog(fogStates, info.mapW, info.mapH, st.bench > 0 ? BENCH_FOG_VERSION : lf ? landFogVersion : client.fogVersion);
      fog.setView(wrt.source, geom.viewX, geom.viewY, geom.rtW, geom.rtH, !!client.view?.night);
      pixi.render({ container: fogRoot, target: frt, clear: true, clearColor: CLEAR });
    } else {
      // No fog information (yet): nothing is hidden.
      pixi.render({ container: worldRoot, target: frt, clear: true, clearColor: CLEAR });
    }
    overlayRoot.position.set(-geom.viewX, -geom.viewY);
    veils.draw(ctx);
    overlays.draw(ctx);
    brmarks.draw(ctx);
    aim.draw(ctx);
    landing.draw(ctx);
    pixi.render({ container: overlayRoot, target: frt, clear: false });
    screenSprite.texture = frt;
    screenSprite.position.set(geom.offX, geom.offY);
    screenSprite.scale.set(geom.scale);
    screenSprite.visible = true;
    tactical.root.visible = false;
    orbit.root.visible = false;
  };

  const r: Renderer = {
    update(now) {
      if (destroyed) return;
      const t0 = performance.now();
      ctx.now = now;
      rings.sweep();
      marks.begin();
      const info = client.info;
      if (!client.ready || !info) {
        screenSprite.visible = false;
        tactical.root.visible = false;
        orbit.root.visible = false;
        stats.sprites = 0;
        stats.drawnEntities = 0;
        stats.ms = performance.now() - t0;
        return;
      }
      if (info !== lastInfo) {
        // New match / map: drop everything map-specific.
        lastInfo = info;
        chunks.reset();
        entities.reset();
        tactical.reset();
        orbit.reset();
        landing.reset();
        veils.reset();
        brmarks.reset();
        aim.reset();
        shields.reset();
        gadgets.reset();
        effects.reset();
        ctx.fx.reset();
        ctx.blasts.reset();
        ctx.garrisons.reset();
        terrainVersion = -1;
      }
      if (client.terrainVersion !== terrainVersion) {
        terrainVersion = client.terrainVersion;
        chunks.invalidate(client.takeDirtyTiles(), info.mapW, info.mapH);
      }
      shakeOffset(st.shake, now, shake);
      if (st.shake && now - st.shake.t0 >= st.shake.ms) st.shake = null;
      currentGeom(geom);
      visibleWorldRect(geom, CULL_MARGIN, ctx.cull);
      ctx.fx.tick(now, st.finale);
      ctx.blasts.track(ctx);
      ctx.garrisons.track(ctx);
      entities.track(ctx);
      landing.track(ctx);
      let drawn: number;
      const orbitView = geom.tactical && orbitPhase(client.view) === 'drop';
      if (orbitView) {
        screenSprite.visible = false;
        tactical.root.visible = false;
        orbit.root.visible = true;
        orbit.draw(ctx);
        drawn = 0;
      } else if (geom.tactical) {
        screenSprite.visible = false;
        orbit.root.visible = false;
        tactical.root.visible = true;
        tactical.draw(ctx);
        drawn = client.view ? client.view.units.length + client.view.structures.length : 0;
      } else {
        drawPixelZoom();
        drawn = entities.drawn;
      }
      stats.sprites = orbitView ? orbit.count : geom.tactical ? tactical.count : chunks.layer.count + entities.spriteCount + shields.count + gadgets.count + effects.spriteCount + overlays.count + veils.count + brmarks.count + aim.count + landing.count + 1;
      stats.chunksBuilt = chunks.built;
      stats.chunksCached = chunks.cached;
      stats.drawnEntities = drawn;
      stats.ms = performance.now() - t0;
    },

    resize(w, h) {
      screenW = Math.max(1, Math.floor(w));
      screenH = Math.max(1, Math.floor(h));
    },

    screenToWorld(sx, sy) {
      return screenToWorld(currentGeom(apiGeom), sx, sy, { x: 0, y: 0 });
    },

    worldToScreen(wx, wy) {
      return worldToScreen(currentGeom(apiGeom), wx, wy, { x: 0, y: 0 });
    },

    nativeSize() {
      return nativeSizeOf(currentGeom(apiGeom), { w: 0, h: 0, scale: 1 });
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      // Off the stage first, so app.destroy({ texture: true }) never reaches the shared art textures.
      stageRoot.removeFromParent();
      chunks.destroy();
      entities.destroy();
      shields.destroy();
      gadgets.destroy();
      effects.destroy();
      overlays.destroy();
      tactical.destroy();
      orbit.destroy();
      landing.destroy();
      veils.destroy();
      brmarks.destroy();
      aim.destroy();
      fog.destroy();
      worldRoot.destroy({ children: true });
      fogRoot.destroy({ children: true });
      overlayRoot.destroy({ children: true });
      stageRoot.destroy({ children: true });
      worldRT?.destroy(true);
      finalRT?.destroy(true);
      worldRT = null;
      finalRT = null;
      swatch.destroy();
      dither.destroy();
      rings.clear();
      if (g.__fpRender === stats) delete g.__fpRender;
    },
  };
  return r;
}
