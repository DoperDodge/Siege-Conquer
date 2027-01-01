// GameController: the gameplay side of §17.0 — consumes intents, mutates ClientState and sends
// Commands (§22.2). Also runs the per-frame client logic: commander fly input (keys / follow-camera),
// camera follow & clamping, placement preview, and expiry of markers/banners/alerts.
//
// Commands carry sub-unit positions (world px × 256) and tile indices; intents carry world px.
import { COMMANDER_FLARE, PX_PER_TILE, SUB_PER_PX, contrabandDef, hasStructureDef, hasUnitDef, relicDef, structureDef, unitDef, type Command, type MaterialId, type PlanSpec } from '@fallpoint/shared';
import { FOG_SHROUD, SF, UF, previewPlacement, sideOf, type PlacementPreview, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { mapView, orbitArea, orbitFit, viewFocus, type MapView } from '../hud/layout';
import { canCoolant, canWaterBoost, insideCounts, isCrafter, nextPriority, nextTargeting, selectionActions, targetingModes } from './actions';
import { abilityReady, buttonAbility, selectedUnits, staysPut, unitAbilities } from './abilities';
import { AIM_SLOP_CSS, aimBlocked, aimCheck, aimState, aimedAt, emptyPreview, needsAim, shipBlocked, signatureOf, signatureRefusal, type AimPreview, type AimState, type AimTarget } from './aim';
import { pixelFrame, screenFrame, viewRight, type WorldRect } from './camera';
import { spcPowers } from './powers';
import type { GameClient } from './client';
import type { Renderer } from './contracts';
import { centreTileAt, nearestPick, orbitPhase, randomPick, shownPick, type OrbitPhase } from './drop';
import { FINALE, FINALE_GLIDE_PX, FINALE_LOWER, finaleShot, finaleWinner, resultsAt, type FinaleStage, type FinaleState } from './finale';
import { entitiesInRect } from './hittest';
import type { AbilitySlot, Intent, IntentOf, IntentType } from './intents';
import { ZOOM_MAX, ZOOM_MIN, ZOOM_TACTICAL, effectiveScale } from './layout';
import { medalTurn } from './medals';
import { attackRefusal, canGetIn, canMend, captureRefusal, capturers, isKindFor } from './orders';
import { canRotate, lineOrigins, placementOrigin } from './placement';
import { ALERT_TTL_MS, MARKER_TTL_MS, cameraAnchor, flightMode, lookOnly, mapStill, putAway, screenCentre, setSelection, pushAlert, type ClientState, type MarkerEntry } from './state';
import { exileTarget, landingSpotOf } from './status';
import { contrabandOffer, fenceOffer, sellsContraband, tradeOffer } from './trade';

const FLY_MAX = 1024;
/** Follow-camera flight: dead zone and full-speed distance in world px. */
const FOLLOW_DEADZONE_PX = 6;
const FOLLOW_FULL_PX = 64;

const toSub = (px: number) => Math.round(px * SUB_PER_PX);

/** Intents that still mean something in the Orbital View and during the landing (§4.1, §4.4). */
const ORBIT_INTENTS: ReadonlySet<IntentType> = new Set<IntentType>(['DropPick', 'DropLock', 'DropRandom', 'Menu', 'Chat', 'OpenChat', 'Cancel', 'Pause', 'Speed', 'Surrender', 'ToggleOverlay']);
/** After the end (§3.3): the results and the chat; looking around the map adds the camera. */
const FINALE_INTENTS: ReadonlySet<IntentType> = new Set<IntentType>(['PostMatch', 'Chat', 'OpenChat', 'Cancel']);
const LOOK_INTENTS: ReadonlySet<IntentType> = new Set<IntentType>([...FINALE_INTENTS, 'Menu', 'Pan', 'PanTo', 'Zoom', 'ToggleOverlay']);
/** Out of the match (§13.10): whom you watch, the camera, the chat, pings for a team mate and the menus. */
const SPECTATE_INTENTS: ReadonlySet<IntentType> = new Set<IntentType>([
  'Spectate',
  'Vote',
  'Pan',
  'PanTo',
  'Zoom',
  'CameraFollow',
  'SnapToCommander',
  'JumpCore',
  'JumpAlert',
  'ToggleOverlay',
  'Ping',
  'Chat',
  'OpenChat',
  'Menu',
  'Cancel',
  'Pause',
  'Speed',
]);
/** Rerouted drop (§4.3 rule 4): the camera pans from your pin to the new spot over this long. */
export const REROUTE_PAN_MS = 900;
/** After the landing the view glides from the screen's centre to the HUD's focus (D-CLIENT-34) over this long. */
export const FOCUS_GLIDE_MS = 400;
/** A pixel zoom left sooner than this was only a step on the way out, even by pinches one after the other (D-CLIENT-46). */
export const ZOOM_STAY_MS = 2500;

export class GameController {
  private readonly unsub: () => void;
  /** Last commander input sent (to send only on change). */
  private sentFx = 0;
  private sentFy = 0;
  private sentBoost = false;
  private sentFire: string = '';
  /** Sub-pixel camera accumulator for smooth panning with integer camera coordinates. */
  private camFx = 0;
  private camFy = 0;
  private placementOut: PlacementPreview | undefined;
  private lineOut: PlacementPreview[] = [];
  private pos = { x: 0, y: 0 };
  /** Orbital View phase last frame (camera hand-overs between the drop, the landing and the match). */
  private orbit: OrbitPhase | null = null;
  /** A camera move under way (world px, start and length in ms): a rerouted landing, the last explosion. */
  private glide: { x0: number; y0: number; x1: number; y1: number; t0: number; ms: number } | null = null;
  /** The match was running when we last looked (a rejoin after the end goes straight to the results). */
  private played = false;
  /** Where your Core (an Exile: your ship) last stood, world px: the camera goes there when you fall (§13.10). */
  private stood: { x: number; y: number } | null = null;
  /** Whose view the camera last turned to while spectating (−1 = you still play). */
  private watched = -1;
  /** When the HUD came in after the landing (ms): the view glides to its focus from there. */
  private glideT0 = -Infinity;
  /** What `places` gave for the layout in `placedFor`. */
  private placed: { focus: { x: number; y: number }; map: MapView } | null = null;
  private placedFor = '';
  /** When the last zoom step was (ms). */
  private zoomedAt = -Infinity;
  /** How far the steps of this way out have moved the camera, round the fingers or the cursor (world px). */
  private outX = 0;
  private outY = 0;
  /** Scratch for checking a fire point (the shown preview stays untouched). */
  private readonly fireOut: AimPreview = emptyPreview();
  /** What the trade window opens on: the material picked last. */
  private tradeMaterial: MaterialId = 'copper';
  private tradeShop = false;
  /** Units told to pack up: they go where they are sent, also before a view shows it. */
  private readonly packing = new Set<number>();
  /** When to tell the match about auto-buy again, should it not have heard. */
  private autoBuyAt = 0;

  constructor(
    private readonly client: GameClient,
    private renderer: Renderer | null = null,
  ) {
    this.unsub = client.intents.subscribe((i) => this.handle(i));
  }

  setRenderer(r: Renderer | null): void {
    this.renderer = r;
  }

  destroy(): void {
    this.unsub();
  }

  private get st(): ClientState {
    return this.client.state;
  }

  // ------------------------------------------------------------------------------------------ frame
  update(now: number, _dtMs: number): void {
    const c = this.client;
    const st = this.st;
    if (!c.ready) return;
    const orbit = orbitPhase(c.view);
    if (orbit !== this.orbit) this.enterOrbit(orbit, now);
    if (c.view!.phase === 'ended') {
      this.updateFinale(now);
      return;
    }
    this.played = true;
    if (!st.spectate) this.passOnAutoBuy(now);
    this.updateFocus(orbit, now);
    if (orbit) {
      this.updateOrbit(orbit, now);
      this.expire(now);
      return;
    }
    if (st.spectate) {
      this.updateSpectate(now);
      return;
    }
    this.watched = -1;
    const cmdr = c.commander();
    const mode = flightMode(st);
    const cpos = cmdr ? c.interpolatedPos(cmdr.id, now, this.pos) : null;
    this.stood = this.corePos() ?? (cpos ? { x: cpos.x, y: cpos.y } : this.stood);

    // ---- camera follow (desktop/tablet keys flight) ----
    if (st.camera.follow && cpos && mode !== 'follow_camera') this.setCamera(cpos.x, cpos.y);

    // ---- commander input ----
    let fx = 0;
    let fy = 0;
    if (cmdr && cpos) {
      if (mode === 'keys' || mode === 'joystick') {
        fx = st.commanderFly.x;
        fy = st.commanderFly.y;
      } else if (mode === 'follow_camera' && !st.shipLocked) {
        const dx = st.camera.x - cpos.x;
        const dy = st.camera.y - cpos.y;
        const d = Math.hypot(dx, dy);
        if (d > FOLLOW_DEADZONE_PX) {
          const k = Math.min(1, d / FOLLOW_FULL_PX) / d;
          fx = dx * k;
          fy = dy * k;
        }
      }
      // Keyboard fly input overrides follow-camera on hybrid devices.
      if (mode === 'follow_camera' && (st.commanderFly.x || st.commanderFly.y)) {
        fx = st.commanderFly.x;
        fy = st.commanderFly.y;
      }
    }
    this.sendCmdrIfChanged(Math.round(clamp1(fx) * FLY_MAX), Math.round(clamp1(fy) * FLY_MAX), st.commanderFly.boost);

    this.clampCamera();
    this.updatePlacementPreview();
    this.updateAim();
    this.expire(now);
  }

  /**
   * Auto-buy (D-ECON-13) is a setting of the player's, and the sim does the buying: tell it whenever it has it wrong (a
   * new match, a change, another device), again after a second in case that got lost.
   */
  private passOnAutoBuy(now: number): void {
    const on = this.st.settings.autoBuy;
    if (this.client.view!.you.autoBuy === on) this.autoBuyAt = 0;
    else if (now >= this.autoBuyAt) {
      this.autoBuyAt = now + 1000;
      this.client.send({ t: 'auto_buy', on });
    }
  }

  /** Marks, banners, medals and alerts go away on their own. */
  private expire(now: number): void {
    const st = this.st;
    prune(st.markers, (m: MarkerEntry) => now - m.time < MARKER_TTL_MS);
    prune(st.banners, (b) => b.until > now);
    prune(st.alerts, (a) => now - a.time < ALERT_TTL_MS);
    medalTurn(st, now);
  }

  private sendCmdrIfChanged(fx: number, fy: number, boost: boolean, extra?: Partial<Extract<Command, { t: 'cmdr' }>>): void {
    const fire = this.st.manualFire;
    const fireKey = fire ? `${Math.round(fire.x)},${Math.round(fire.y)}` : '';
    if (!extra && fx === this.sentFx && fy === this.sentFy && boost === this.sentBoost && fireKey === this.sentFire) return;
    this.sentFx = fx;
    this.sentFy = fy;
    this.sentBoost = boost;
    this.sentFire = fireKey;
    this.client.send({ t: 'cmdr', fx, fy, boost, fireX: fire ? toSub(fire.x) : null, fireY: fire ? toSub(fire.y) : null, ...extra });
  }

  private updatePlacementPreview(): void {
    const c = this.client;
    const pl = this.st.placement;
    const h = this.st.hover;
    if (!pl || !c.info || !c.view || Number.isNaN(h.wx)) {
      if (pl) {
        pl.preview = null;
        pl.linePreview.length = 0;
      }
      return;
    }
    const o = placementOrigin(pl.defId, pl.rot, h.wx, h.wy);
    pl.linePreview.length = 0;
    if (pl.lineStart) {
      const pending: PlanSpec[] = pl.ghosts.slice();
      const pts = lineOrigins(pl.defId, pl.rot, pl.lineStart.tx, pl.lineStart.ty, o.tx, o.ty, pl.diagonal);
      for (let i = 0; i < pts.length; i++) {
        const out = (this.lineOut[i] = previewPlacement(c.info, c.view, pl.defId, pts[i].tx, pts[i].ty, pl.rot, { pending, out: this.lineOut[i] }));
        if (out.ok) pending.push({ def: pl.defId, tx: out.tx, ty: out.ty, rot: pl.rot });
        pl.linePreview.push(out);
      }
      pl.preview = pl.linePreview[pl.linePreview.length - 1] ?? null;
    } else {
      this.placementOut = previewPlacement(c.info, c.view, pl.defId, o.tx, o.ty, pl.rot, { pending: pl.ghosts, out: this.placementOut });
      pl.preview = this.placementOut;
    }
  }

  // ------------------------------------------------------------------------------------------ Orbital View
  /** Camera hand-over when the drop phase, the landing or the match begins (§4.1, §4.4). */
  private enterOrbit(next: OrbitPhase | null, now: number): void {
    const prev = this.orbit;
    this.orbit = next;
    const st = this.st;
    const cam = st.camera;
    if (next === 'drop') {
      if (cam.zoom > 0) cam.lastZoom = cam.zoom;
      cam.zoom = ZOOM_TACTICAL;
      cam.follow = false;
      st.overlays.tactical = false;
      st.placement = null;
      st.mode = 'normal';
      st.aim = null;
      st.picker = null;
      st.trade = null;
      setSelection(st, []);
      return;
    }
    if (next === 'landing') {
      // §4.4 t = 0: the camera is centred on the landing spot at the normal zoom; a rerouted pick pans there from the pin.
      cam.zoom = cam.zoom > 0 ? cam.zoom : cam.lastZoom > 0 ? cam.lastZoom : ZOOM_MIN;
      cam.lastZoom = cam.zoom;
      cam.tacticalPx = 0;
      st.overlays.tactical = false;
      const land = this.client.view?.you.drop?.land;
      if (!land) return;
      const x1 = (land.tx + 2) * PX_PER_TILE;
      const y1 = (land.ty + 2) * PX_PER_TILE;
      const pin = st.drop ?? this.client.view?.you.drop?.pick ?? null;
      if (land.rerouted && pin && prev === 'drop') {
        this.glide = { x0: pin.x * PX_PER_TILE, y0: pin.y * PX_PER_TILE, x1, y1, t0: now, ms: REROUTE_PAN_MS };
        this.setCamera(this.glide.x0, this.glide.y0);
      } else this.setCamera(x1, y1);
      return;
    }
    // The match proper: back to the pixel zoom, the Orbital View's state goes away.
    this.glide = null;
    st.drop = null;
    if (prev) {
      cam.tacticalPx = 0;
      if (cam.zoom === ZOOM_TACTICAL) cam.zoom = cam.lastZoom > 0 ? cam.lastZoom : ZOOM_MIN;
    }
  }

  private updateOrbit(orbit: OrbitPhase, now: number): void {
    const st = this.st;
    const cam = st.camera;
    const info = this.client.info;
    if (orbit === 'drop') {
      if (!info) return;
      // The whole map, as big as fits between the HUD panels, centred in the free area (recomputed on resize).
      const area = orbitArea(st.screen.w, st.screen.h, st.hudScale, st.layout !== 'desktop', st.screen.safe);
      const f = orbitFit(area, st.screen.w, st.screen.h, info.mapW, info.mapH);
      cam.zoom = ZOOM_TACTICAL;
      cam.tacticalPx = f.k;
      this.setCamera(f.camX, f.camY);
      return;
    }
    this.stepGlide(now);
  }

  private stepGlide(now: number): void {
    const p = this.glide;
    if (!p) return;
    const t = Math.min(1, Math.max(0, (now - p.t0) / p.ms));
    // Ease in-out so the pan reads as a deliberate move, not a jump.
    const e = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    this.setCamera(p.x0 + (p.x1 - p.x0) * e, p.y0 + (p.y1 - p.y0) * e);
    if (t >= 1) this.glide = null;
  }

  // ------------------------------------------------------------------------------------------ spectating (§13.10)
  /**
   * You are out. First your own view runs on for a moment, with the camera on what you lost; then you look through
   * somebody else's, and the camera stays on their ship until you move it.
   */
  private updateSpectate(now: number): void {
    const c = this.client;
    const cam = this.st.camera;
    if (this.watched !== c.me) {
      this.watched = c.me;
      this.glide = null;
      if (c.me !== c.self) this.lookAtWatched();
      else {
        cam.follow = false;
        const to = this.stood;
        if (to && cam.zoom !== ZOOM_TACTICAL && Math.hypot(to.x - cam.x, to.y - cam.y) <= FINALE_GLIDE_PX) this.glide = { x0: cam.x, y0: cam.y, x1: to.x, y1: to.y, t0: now, ms: FINALE.glideMs };
        else if (to) this.setCamera(to.x, to.y);
      }
    }
    const ship = cam.follow ? this.commanderPos() : null;
    if (ship) this.setCamera(ship.x, ship.y);
    this.stepGlide(now);
    this.clampCamera();
    this.expire(now);
  }

  /** The camera on the ship of whoever you watch, or on their Core while they have none; it follows from there. */
  private lookAtWatched(): void {
    this.st.camera.follow = true;
    this.glide = null;
    const at = this.commanderPos() ?? this.corePos();
    if (at) this.setCamera(at.x, at.y);
  }

  /** Watch somebody on offer, or the next / previous one. The view turns to them once the match has answered. */
  private watch(i: IntentOf<'Spectate'>): void {
    const c = this.client;
    const sp = this.st.spectate;
    const options = c.view?.you.spectate?.options ?? [];
    if (!sp || !options.length) return;
    const from = sp.pick >= 0 ? sp.pick : c.me;
    let player = i.player ?? -1;
    if (i.step) {
      const at = options.findIndex((o) => o.player === from);
      const n = options.length;
      player = options[at < 0 ? (i.step > 0 ? 0 : n - 1) : (at + i.step + n) % n].player;
    } else if (!options.some((o) => o.player === player)) return;
    if (player === c.me) this.lookAtWatched();
    if (player === from) return;
    sp.pick = player === c.me ? -1 : player;
    c.send({ t: 'spectate', player });
  }

  /** Vote on where the next cache lands (D-CLIENT-47). The zone you have voted for already: have a look at it. */
  private vote(zone: number): void {
    const v = this.st.spectate && this.client.view?.you.vote;
    const at = v && v.zones[zone];
    if (!at) return;
    if (v.mine === zone) this.panTo(at.x / SUB_PER_PX, at.y / SUB_PER_PX);
    else this.client.send({ t: 'vote', zone });
  }

  // ------------------------------------------------------------------------------------------ the end (§3.3)
  /** The last explosion, then the results on their own; after that the camera is free if you put them away. */
  private updateFinale(now: number): void {
    const st = this.st;
    let f = st.finale;
    if (!f) {
      f = st.finale = this.beginFinale(now);
      this.client.notifyUi();
    }
    st.focus = null; // the HUD's panels are gone: the whole screen is the view
    this.putMap(this.places(true).map);
    this.stepGlide(now);
    if (f.stage === 'cut' && now - f.t0 >= resultsAt(f)) this.showFinale('results');
    this.clampCamera();
    this.expire(now);
  }

  private beginFinale(now: number): FinaleState {
    const c = this.client;
    const st = this.st;
    const info = c.info!;
    const view = c.view!;
    const cam = st.camera;
    putAway(st);
    st.menuOpen = false;
    st.overlays.scoreboard = false;
    st.banners.length = 0;
    // The world point in the middle of the screen now (the HUD's focus was off-centre): the view moves from there. Over
    // the whole map it is the camera's own.
    const at = cameraAnchor(st);
    const mid = mapStill(st) ? at : screenCentre(st.screen);
    const s = effectiveScale(cam.zoom, st.hudScale, cam.tacticalPx);
    const x0 = cam.x + (mid.x - at.x) / s;
    const y0 = cam.y + (mid.y - at.y) / s;
    const tactical = cam.zoom === ZOOM_TACTICAL;
    if (tactical) {
      cam.zoom = cam.lastZoom > 0 ? cam.lastZoom : ZOOM_MIN;
      st.overlays.tactical = false;
    }
    cam.follow = false;
    // A rejoin after the end shows no explosion: straight to the results.
    const live = this.played;
    const shot = finaleShot(live ? c.frameEvents : [], view, info);
    const x1 = shot ? shot.x : x0;
    const y1 = shot ? shot.y - (st.screen.h * FINALE_LOWER) / effectiveScale(cam.zoom, st.hudScale, cam.tacticalPx) : y0;
    if (live && !tactical && Math.hypot(x1 - x0, y1 - y0) <= FINALE_GLIDE_PX) {
      this.glide = { x0, y0, x1, y1, t0: now, ms: FINALE.glideMs };
      this.setCamera(x0, y0);
    } else {
      this.glide = null;
      this.setCamera(x1, y1);
    }
    return { t0: now, stage: live ? 'cut' : 'results', won: view.winnerTeam === info.team, winner: finaleWinner(view, info), blast: shot?.blast ? { x: shot.x, y: shot.y } : null };
  }

  private showFinale(stage: FinaleStage): void {
    const f = this.st.finale;
    if (!f || f.stage === stage) return;
    f.stage = stage;
    this.client.notifyUi();
  }

  /** The pick shown and sent: the last one we sent this phase, else the server's (reconnects). */
  private dropPick(): { x: number; y: number; locked: boolean } | null {
    return shownPick(this.st.drop, this.client.view?.you.drop);
  }

  /** Pin the Core on the valid centre nearest to tile (cx, cy) (D-CLIENT-26) and tell the server. */
  private pickDrop(cx: number, cy: number): void {
    const c = this.client;
    if (orbitPhase(c.view) !== 'drop' || !c.info) return;
    if (this.dropPick()?.locked) return;
    const p = nearestPick(c.info, cx, cy);
    if (!p) return;
    this.st.drop = { x: p.x, y: p.y, locked: false };
    c.send({ t: 'drop_pick', x: p.x, y: p.y });
  }

  private lockDrop(): void {
    const c = this.client;
    if (orbitPhase(c.view) !== 'drop') return;
    const pick = this.dropPick();
    if (!pick || pick.locked) return;
    this.st.drop = { x: pick.x, y: pick.y, locked: true };
    c.send({ t: 'drop_lock' });
  }

  // ------------------------------------------------------------------------------------------ camera
  /**
   * The camera's point shows in the middle of the map the HUD leaves clear (D-CLIENT-34). The Orbital View and the
   * landing have the whole screen, so they use its centre; when the HUD comes in, the view glides over. Spectators have
   * a HUD of their own.
   */
  private updateFocus(orbit: OrbitPhase | null, now: number): void {
    const st = this.st;
    if (orbit) {
      st.focus = null;
      st.camera.map = null;
      this.glideT0 = now;
      return;
    }
    const { focus: to, map } = this.places();
    this.putMap(map);
    const left = 1 - Math.max(0, now - this.glideT0) / FOCUS_GLIDE_MS;
    if (left <= 0) {
      st.focus = to;
      return;
    }
    const from = screenCentre(st.screen);
    const e = 1 - left * left * left;
    st.focus = { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e) };
  }

  /** The HUD's focus and where the Tactical View has the map: new when the screen, the HUD or the map is. */
  private places(finale = false): { focus: { x: number; y: number }; map: MapView } {
    const st = this.st;
    const { w, h, safe } = st.screen;
    const { mapW, mapH } = this.client.info!;
    const leftHanded = st.settings.leftHanded;
    const spectate = st.spectate !== null;
    const vote = spectate && !!this.client.view?.you.vote;
    const key = `${w},${h},${safe.l},${safe.t},${safe.r},${safe.b},${st.hudScale},${st.layout},${leftHanded},${spectate},${vote},${finale},${mapW},${mapH}`;
    if (!this.placed || key !== this.placedFor) {
      const o = { screenW: w, screenH: h, hudScale: st.hudScale, layout: st.layout, leftHanded, safe, spectate, vote, finale };
      this.placed = { focus: viewFocus(o), map: mapView(o, mapW, mapH) };
      this.placedFor = key;
    }
    return this.placed;
  }

  private putMap(map: MapView): void {
    this.st.camera.map = map;
    this.st.camera.tacticalPx = map.k;
  }

  private setCamera(x: number, y: number): void {
    this.camFx = x;
    this.camFy = y;
    this.st.camera.x = Math.round(x);
    this.st.camera.y = Math.round(y);
  }

  private clampCamera(): void {
    const info = this.client.info;
    if (!info) return;
    const cam = this.st.camera;
    const W = info.mapW * PX_PER_TILE;
    const H = info.mapH * PX_PER_TILE;
    const x = Math.min(W, Math.max(0, cam.x));
    const y = Math.min(H, Math.max(0, cam.y));
    if (x !== cam.x || y !== cam.y) this.setCamera(x, y);
  }

  private panBy(dx: number, dy: number): void {
    const cam = this.st.camera;
    this.glide = null;
    if (Math.round(this.camFx) !== cam.x) this.camFx = cam.x;
    if (Math.round(this.camFy) !== cam.y) this.camFy = cam.y;
    if (flightMode(this.st) !== 'follow_camera') cam.follow = false;
    this.setCamera(this.camFx + dx, this.camFy + dy);
    this.clampCamera();
  }

  private panTo(x: number, y: number, keepFollow = false): void {
    if (!keepFollow) this.st.camera.follow = false;
    this.glide = null;
    this.setCamera(x, y);
    this.clampCamera();
  }

  /** World-px rectangle of the map currently on screen (nothing under the sidebar, while there is one). */
  visibleRect(): WorldRect {
    const st = this.st;
    if (!this.renderer) return screenFrame(st);
    const a = this.renderer.screenToWorld(0, 0);
    const b = this.renderer.screenToWorld(viewRight(st), st.screen.h);
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  }

  private zoom(delta: number, ax?: number, ay?: number): void {
    const st = this.st;
    const cam = st.camera;
    const before = cam.zoom;
    let z = before === ZOOM_TACTICAL ? (delta > 0 ? ZOOM_MIN - 1 + delta : ZOOM_TACTICAL) : before + delta;
    if (z < ZOOM_MIN) z = ZOOM_TACTICAL;
    if (z > ZOOM_MAX) z = ZOOM_MAX;
    if (z === before) return;
    // The Tactical View goes back to the zoom and the place you played at, not to the last step on the way out to it.
    const now = this.client.now();
    const played = z > before || now - this.zoomedAt >= ZOOM_STAY_MS;
    if (played) this.outX = this.outY = 0;
    const { x, y } = cam;
    if (z === ZOOM_TACTICAL) this.setCamera(x - this.outX, y - this.outY);
    else if (ax !== undefined && ay !== undefined) this.aimZoom(z, ax, ay);
    this.clampCamera();
    if (z < before) {
      this.outX += cam.x - x;
      this.outY += cam.y - y;
    }
    if (played) cam.lastZoom = Math.max(z, before);
    this.zoomedAt = now;
    cam.zoom = z;
    st.overlays.tactical = z === ZOOM_TACTICAL;
  }

  /**
   * Before a change to pixel zoom `z` at a point (physical screen px): the place there stays under it. A camera that is
   * tied to your ship stays with the ship instead: it follows it, or the ship flies to it (§17.3). Out of the Tactical
   * View that holds for a place inside the frame; for one elsewhere it lets go, or takes the ship there.
   */
  private aimZoom(z: number, ax: number, ay: number): void {
    const st = this.st;
    const cam = st.camera;
    const s = effectiveScale(cam.zoom, st.hudScale, cam.tacticalPx);
    const at = cameraAnchor(st);
    const wx = cam.x + (ax - at.x) / s;
    const wy = cam.y + (ay - at.y) / s;
    const flies = flightMode(st) === 'follow_camera';
    if (flies ? !st.shipLocked : cam.follow) {
      if (cam.zoom !== ZOOM_TACTICAL) return;
      const f = pixelFrame(st);
      if (wx >= f.x0 && wx <= f.x1 && wy >= f.y0 && wy <= f.y1) return;
      if (!flies) cam.follow = false;
    }
    const to = st.focus ?? screenCentre(st.screen);
    this.setCamera(wx - (ax - to.x) / z, wy - (ay - to.y) / z);
  }

  // ------------------------------------------------------------------------------------------ helpers
  /** Own selectable units in the selection, your ship too if it is among them. */
  selectedUnits(): UnitView[] {
    return selectedUnits(this.client);
  }

  /** Loaded transports and garrisoned buildings among `ids` let their passengers out where they are (§11.9). */
  private unload(ids: number[]): void {
    const c = this.client;
    const counts = insideCounts(c, ids);
    for (const id of ids) {
      if (!counts.get(id)) continue;
      const u = c.units.get(id);
      if (u) {
        if (u.owner === c.me && u.flags & UF.SELECTABLE) c.send({ t: 'unload', unit: id, x: u.x, y: u.y });
        continue;
      }
      const s = c.structures.get(id);
      if (s) c.send({ t: 'unload', unit: id, x: toSub((s.tx + s.w / 2) * PX_PER_TILE), y: toSub((s.ty + s.h / 2) * PX_PER_TILE) });
    }
  }

  private selectedOwnStructures(): number[] {
    const out: number[] = [];
    for (const id of this.st.selection) {
      const s = this.client.structures.get(id);
      if (s && s.owner === this.client.me) out.push(s.id);
    }
    return out;
  }

  private marker(kind: MarkerEntry['kind'], x: number, y: number): void {
    this.st.markers.push({ kind, x, y, time: this.client.now() });
  }

  private oreTileAt(x: number, y: number): number {
    const info = this.client.info;
    if (!info) return -1;
    const tx = Math.floor(x / PX_PER_TILE);
    const ty = Math.floor(y / PX_PER_TILE);
    if (tx < 0 || ty < 0 || tx >= info.mapW || ty >= info.mapH) return -1;
    const i = ty * info.mapW + tx;
    if (info.ore[i] === 0 || info.oreAmount[i] === 0) return -1;
    if (this.client.fog && this.client.fog[i] === FOG_SHROUD) return -1;
    return i;
  }

  private pickupAt(x: number, y: number): number {
    for (const p of this.client.pickups.values()) {
      const dx = p.x / SUB_PER_PX - x;
      const dy = p.y / SUB_PER_PX - y;
      if (dx * dx + dy * dy <= 10 * 10) return p.id;
    }
    return 0;
  }

  private setMode(mode: ClientState['mode']): void {
    const st = this.st;
    // Aim mode needs a power to aim (aim()); SetMode can only leave it.
    if (mode === 'aim' && !st.aim) return;
    if (mode !== 'place') {
      st.placement = null;
    }
    if (mode !== 'aim') st.aim = null;
    st.mode = mode;
  }

  // ------------------------------------------------------------------------------------------ intents
  handle(i: Intent): void {
    const c = this.client;
    const st = this.st;
    // The Orbital View and the landing have no units, camera or building: only the drop and the menus (§4.1).
    if (orbitPhase(c.view) && !ORBIT_INTENTS.has(i.t)) return;
    if (st.finale && !(st.finale.stage === 'look' ? LOOK_INTENTS : FINALE_INTENTS).has(i.t)) return;
    if (st.spectate && !SPECTATE_INTENTS.has(i.t)) return;
    switch (i.t) {
      case 'PostMatch':
        return this.showFinale(i.show);
      case 'Spectate':
        return this.watch(i);
      case 'Vote':
        return this.vote(i.zone);
      case 'DropPick': {
        const t = centreTileAt(i.x, i.y);
        return this.pickDrop(t.x, t.y);
      }
      case 'DropLock':
        return this.lockDrop();
      case 'DropRandom': {
        if (orbitPhase(c.view) !== 'drop' || !c.info || this.dropPick()?.locked) return;
        const p = randomPick(c.info);
        if (p) this.pickDrop(p.x, p.y);
        return;
      }
      case 'Select':
        return this.select(i);
      case 'BoxSelect': {
        const ids = entitiesInRect(c, i.x0, i.y0, i.x1, i.y1, { includeCommander: st.preset === 'classic' });
        setSelection(st, i.add ? [...st.selection, ...ids] : ids);
        return;
      }
      case 'SelectType': {
        const ref = c.units.get(i.id);
        if (!ref || ref.owner !== c.me) return;
        const r = this.visibleRect();
        const ids = entitiesInRect(c, i.scope === 'screen' ? r.x0 : -1e9, i.scope === 'screen' ? r.y0 : -1e9, i.scope === 'screen' ? r.x1 : 1e9, i.scope === 'screen' ? r.y1 : 1e9, {
          includeCommander: true,
          where: (u) => u.def === ref.def,
        });
        setSelection(st, i.add ? [...st.selection, ...ids] : ids);
        return;
      }
      case 'SelectSpecial':
        return this.selectSpecial(i);
      case 'Command':
        return this.command(i);
      case 'UnitOrder': {
        const units = this.selectedUnits().map((u) => u.id);
        if (!units.length) return;
        if (i.order === 'stop') c.send({ t: 'stop', units });
        else c.send({ t: 'stance', units, stance: i.order });
        return;
      }
      case 'Rally': {
        const ids = i.ids ?? this.selectedOwnStructures();
        if (ids.length) c.send({ t: 'rally', ids, x: toSub(i.x), y: toSub(i.y), target: i.target });
        this.marker('rally', i.x, i.y);
        return;
      }
      case 'SetPrimary':
        c.send({ t: 'primary', id: i.id });
        return;
      case 'Unload':
        return this.unload(i.ids ?? [...st.selection]);
      case 'StructAbility':
        for (const id of i.ids) c.send({ t: 'struct_ability', id });
        return;
      case 'Config': {
        // Structure settings (D-CLIENT-30, D-CLIENT-31) on the eligible structures only.
        const eligible = i.key === 'coolant' || i.key === 'targeting' ? canCoolant : i.key === 'waterBoost' ? canWaterBoost : isCrafter;
        const ids = (i.ids ?? this.selectedOwnStructures()).filter((id) => {
          const s = c.structures.get(id);
          return !!s && s.owner === c.me && s.state !== 'plan' && eligible(s.def);
        });
        if (!ids.length) return;
        const first = c.structures.get(ids[0])!;
        if (i.key === 'priority') {
          c.send({ t: 'config', ids, key: 'priority', value: i.value ?? nextPriority(first.priority) });
          return;
        }
        if (i.key === 'targeting') {
          const modes = targetingModes(ids.map((id) => c.structures.get(id)!.def));
          c.send({ t: 'config', ids, key: 'targeting', value: i.value ?? nextTargeting(first.targeting, modes) });
          return;
        }
        // Toggles: `on` omitted = on unless all of them already are.
        const isOn = (s: StructureView) => (i.key === 'on' ? !(s.flags & SF.OFF) : (s.flags & (i.key === 'coolant' ? SF.COOLANT : SF.WATER_BOOST)) !== 0);
        const on = i.on ?? !ids.every((id) => isOn(c.structures.get(id)!));
        c.send({ t: 'config', ids, key: i.key, value: on });
        return;
      }
      case 'Upgrade':
        c.send(i.id === undefined ? { t: 'upgrade', upgrade: i.upgrade } : { t: 'upgrade', upgrade: i.upgrade, id: i.id });
        return;
      case 'Setting':
        st.settings = { ...st.settings, [i.key]: i.value };
        return;
      case 'Trade': {
        const shop = !!c.view && sellsContraband(c.view.you);
        if (i.shop && !shop) return;
        const desk = !!i.shop || !!i.material;
        if (desk) this.tradeShop = !!i.shop;
        if (i.material) this.tradeMaterial = i.material;
        st.trade = (i.open ?? (desk || !st.trade)) ? { material: this.tradeMaterial, shop: (shop && this.tradeShop) || undefined } : null;
        if (st.trade) st.picker = null;
        return;
      }
      case 'Exchange': {
        const v = c.view;
        if (!st.trade || !v) return;
        const { material } = st.trade;
        const o = tradeOffer(v.you, material, i.buy, i.bundle);
        if (o.ok) c.send({ t: 'exchange', material, amount: o.units, buy: i.buy });
        return;
      }
      case 'BuyContraband':
        if (c.view && contrabandOffer(c.view.you, i.item).ok) c.send({ t: 'contraband_buy', item: i.item });
        return;
      case 'Fence':
        if (c.view && fenceOffer(c.view.you, i.slot).ok) c.send({ t: 'fence', slot: i.slot });
        return;
      case 'Build':
        return this.build(i);
      case 'QuickBuild': {
        const list = c.view?.you.buildables ?? [];
        const L = i.letter.toUpperCase();
        let hit = list.find((b) => b.tab === st.sidebar.tab && b.hotkey === L);
        // The SPC tab's powers have letters too (D-CLIENT-32): B, then S aims Sweep; B, then L a Core Relaunch.
        if (!hit && st.sidebar.tab === 'SPC') {
          const p = spcPowers(c).find((x) => x.hotkey === L);
          if (p) {
            if (p.enabled) this.handle(p.intent);
            return;
          }
        }
        hit ??= list.find((b) => b.hotkey === L && b.kind === 'structure');
        if (hit) this.build({ t: 'Build', id: hit.id });
        return;
      }
      case 'PlacePlan':
        return this.placePlan(i);
      case 'PlaceLine':
        return this.placeLine(i);
      case 'ConfirmPlans': {
        // The phone's OK also fires an aimed power (D-CLIENT-29).
        if (st.mode === 'aim' && st.aim) {
          this.fireAim();
          return;
        }
        // Send the pending plans that are still valid (a ShiftPlans may have moved some onto blocked tiles);
        // the others stay pending (drawn red) to be shifted or removed.
        const pl = st.placement;
        if (pl && pl.ghosts.length && c.info && c.view) {
          const ok: PlanSpec[] = [];
          const bad: PlanSpec[] = [];
          for (const g of pl.ghosts) (previewPlacement(c.info, c.view, g.def, g.tx, g.ty, g.rot, { pending: ok }).ok ? ok : bad).push(g);
          if (ok.length) c.send({ t: 'plan_add', plans: ok });
          pl.ghosts.length = 0;
          pl.ghosts.push(...bad);
        }
        return;
      }
      case 'CancelPlans':
        this.setMode('normal');
        return;
      case 'ShiftPlans': {
        const pl = st.placement;
        if (pl) {
          for (const g of pl.ghosts) {
            g.tx += i.dx;
            g.ty += i.dy;
          }
        }
        const plans = this.selectedOwnStructures().filter((id) => c.structures.get(id)?.state === 'plan');
        if (plans.length) c.send({ t: 'plan_shift', ids: plans, dx: i.dx, dy: i.dy });
        return;
      }
      case 'RemovePlanAt': {
        const tx = Math.floor(i.x / PX_PER_TILE);
        const ty = Math.floor(i.y / PX_PER_TILE);
        const pl = st.placement;
        if (pl) {
          const k = pl.ghosts.findIndex((g) => {
            const [w, h] = footprint(g.def, g.rot);
            return tx >= g.tx && tx < g.tx + w && ty >= g.ty && ty < g.ty + h;
          });
          if (k >= 0) {
            pl.ghosts.splice(k, 1);
            return;
          }
        }
        for (const s of c.structures.values()) {
          if (s.owner === c.me && s.state === 'plan' && tx >= s.tx && tx < s.tx + s.w && ty >= s.ty && ty < s.ty + s.h) {
            c.send({ t: 'plan_remove', ids: [s.id] });
            return;
          }
        }
        return;
      }
      case 'Rotate': {
        const pl = st.placement;
        if (pl && canRotate(pl.defId)) pl.rot = (pl.rot + (i.dir ?? 1) + 4) % 4;
        return;
      }
      case 'ToggleDiagonal':
        if (st.placement) st.placement.diagonal = !st.placement.diagonal;
        return;
      case 'Sell': {
        const ids = i.ids ?? this.selectedOwnStructures();
        const plans = ids.filter((id) => c.structures.get(id)?.state === 'plan');
        const built = ids.filter((id) => c.structures.get(id)?.state !== 'plan');
        if (plans.length) c.send({ t: 'plan_remove', ids: plans });
        if (built.length) c.send({ t: 'sell', ids: built });
        return;
      }
      case 'Repair': {
        const ids = i.ids ?? this.selectedOwnStructures();
        if (!ids.length) return;
        const repairing = !!((c.structures.get(ids[0])?.flags ?? 0) & SF.REPAIRING);
        c.send({ t: 'config', ids, key: 'repairing', value: i.on ?? !repairing });
        return;
      }
      case 'QueuePause':
        if (i.cat === 'plans') c.send({ t: 'cmdr', fx: this.sentFx, fy: this.sentFy, boost: this.sentBoost, assist: !i.paused });
        else c.send({ t: 'queue_pause', cat: i.cat, paused: i.paused });
        return;
      case 'FlyVector':
        st.commanderFly.x = clamp1(i.x);
        st.commanderFly.y = clamp1(i.y);
        return;
      case 'Boost':
        st.commanderFly.boost = i.on;
        return;
      case 'Ability':
        return this.ability(i);
      case 'ManualFire':
        st.manualFire = i.x === null || i.y === null ? null : { x: i.x, y: i.y };
        return;
      case 'Relic':
        return this.relic(i);
      case 'Contraband':
        return this.contraband(i);
      case 'Sweep':
      case 'Relaunch': {
        const t: AimTarget = { kind: i.t === 'Sweep' ? 'sweep' : 'relaunch', slot: 0, relic: '' };
        if (i.x !== undefined && i.y !== undefined) {
          this.fireAt(t, i.x, i.y);
          return;
        }
        const a = st.aim;
        // The same power again fires at the reticle (like pressing a relic key twice).
        if (a && a.kind === t.kind) this.fireAim();
        else this.aim(t);
        return;
      }
      case 'AimAt':
        if (st.aim) st.aim.at = { x: i.x, y: i.y };
        return;
      case 'AimFire':
        this.fireAim(i.x, i.y);
        return;
      case 'Assist':
        this.sendCmdrIfChanged(this.sentFx, this.sentFy, this.sentBoost, { assist: i.on });
        return;
      case 'SetMode':
        this.setMode(i.mode);
        return;
      case 'Cancel':
        return this.cancel();
      case 'QueueToggle':
        st.queueToggle = i.on ?? !st.queueToggle;
        return;
      case 'ControlGroup':
        return this.controlGroup(i);
      case 'Pan':
        this.panBy(i.dx, i.dy);
        return;
      case 'PanTo':
        this.panTo(i.x, i.y);
        return;
      case 'Zoom':
        this.zoom(i.delta, i.anchorX, i.anchorY);
        return;
      case 'CameraFollow': {
        st.camera.follow = i.on ?? !st.camera.follow;
        const cp = st.camera.follow ? this.commanderPos() : null;
        if (st.camera.follow) this.glide = null;
        if (cp) this.setCamera(cp.x, cp.y);
        return;
      }
      case 'SnapToCommander': {
        const cp = this.commanderPos();
        if (cp) this.panTo(cp.x, cp.y, true);
        return;
      }
      case 'JumpAlert': {
        const n = st.alerts.length;
        if (!n) return;
        st.alertCursor = (st.alertCursor + 1) % n;
        const a = st.alerts[n - 1 - st.alertCursor];
        this.panTo(a.x / SUB_PER_PX, a.y / SUB_PER_PX);
        return;
      }
      case 'JumpCore': {
        // A Core in flight: where it comes down. An Exile: the nearest Derelict Core it could reboot at.
        const to = c.view?.you.relaunch?.stage === 'flight' ? landingSpotOf(c.view) : exileTarget(c)?.site;
        const at = to ?? this.corePos();
        if (at) this.panTo(at.x, at.y);
        return;
      }
      case 'ToggleOverlay': {
        // Orbital View: only the scoreboard (the map is already the whole map). With nothing of your own: that and the map.
        if (i.overlay !== 'scoreboard' && (orbitPhase(c.view) || (lookOnly(st) && i.overlay !== 'tactical'))) return;
        if (i.overlay === 'tactical') {
          const on = i.on ?? st.camera.zoom !== ZOOM_TACTICAL;
          if (on && st.camera.zoom !== ZOOM_TACTICAL) {
            st.camera.lastZoom = st.camera.zoom;
            st.camera.zoom = ZOOM_TACTICAL;
          } else if (!on && st.camera.zoom === ZOOM_TACTICAL) st.camera.zoom = st.camera.lastZoom || ZOOM_MIN;
          st.overlays.tactical = st.camera.zoom === ZOOM_TACTICAL;
        } else st.overlays[i.overlay] = i.on ?? !st.overlays[i.overlay];
        return;
      }
      case 'SidebarTab':
        st.sidebar.tab = i.tab;
        st.sidebar.scroll = 0;
        return;
      case 'SidebarScroll':
        st.sidebar.scroll = Math.max(0, st.sidebar.scroll + i.delta);
        return;
      case 'Ping':
        // Only your own team sees your pings: those who are out can point things out to a team mate they watch.
        if (st.spectate && c.player(c.me)?.team !== c.info?.team) return;
        c.send({ t: 'ping_mark', x: toSub(i.x), y: toSub(i.y) });
        this.marker('ping', i.x, i.y);
        return;
      case 'Chat':
        if (i.text.trim()) c.send({ t: 'chat', text: i.text.slice(0, 200), team: i.team });
        st.chatOpen = null;
        c.notifyUi();
        return;
      case 'OpenChat':
        st.chatOpen = { team: i.team };
        c.notifyUi();
        return;
      case 'Menu': {
        // After the end the results are the menu.
        if (st.finale) return this.showFinale('results');
        const open = i.open ?? !st.menuOpen;
        if (open === st.menuOpen) return;
        st.menuOpen = open;
        // Offline skirmish pauses behind the menu (D-CLIENT-9).
        if (c.transport.kind === 'local') c.transport.setPaused(open);
        c.notifyUi();
        return;
      }
      case 'Pause':
        c.transport.setPaused(i.paused ?? !st.paused);
        return;
      case 'Speed':
        c.transport.setSpeed(i.speed);
        return;
      case 'Surrender':
        c.send({ t: 'surrender' });
        return;
    }
  }

  private commanderPos(): { x: number; y: number } | null {
    const cm = this.client.commander();
    return cm ? this.client.interpolatedPos(cm.id, this.client.now(), { x: 0, y: 0 }) : null;
  }

  /** The middle of the Core, world px. */
  private corePos(): { x: number; y: number } | null {
    const core = this.client.core();
    return core ? { x: (core.tx + core.w / 2) * PX_PER_TILE, y: (core.ty + core.h / 2) * PX_PER_TILE } : null;
  }

  private select(i: IntentOf<'Select'>): void {
    const c = this.client;
    const st = this.st;
    if (st.mode === 'sell' && i.id) {
      const s = c.structures.get(i.id);
      if (s && s.owner === c.me) this.handle({ t: 'Sell', ids: [s.id] });
      return;
    }
    if (st.mode === 'repair' && i.id) {
      const s = c.structures.get(i.id);
      if (s && s.owner === c.me) this.handle({ t: 'Repair', ids: [s.id], on: true });
      return;
    }
    if (i.id === null) {
      if (!i.add) setSelection(st, []);
      return;
    }
    const u = c.units.get(i.id);
    const s = c.structures.get(i.id);
    const own = (u && u.flags & UF.SELECTABLE) || (s && s.owner === c.me);
    if (!u && !s) return;
    if (i.add && own) {
      // Shift+LMB toggles membership among own entities; foreign entities are never mixed in.
      for (const id of st.selection) {
        const x = c.units.get(id) ?? c.structures.get(id);
        if (x && x.owner !== c.me) st.selection.delete(id);
      }
      if (st.selection.has(i.id)) st.selection.delete(i.id);
      else st.selection.add(i.id);
      st.selectionVersion++;
      return;
    }
    setSelection(st, [i.id]);
  }

  private selectSpecial(i: IntentOf<'SelectSpecial'>): void {
    const c = this.client;
    const v = c.view;
    if (!v) return;
    let ids: number[];
    if (i.what === 'commander') ids = v.you.commanderId && c.units.has(v.you.commanderId) ? [v.you.commanderId] : [];
    else {
      ids = [];
      for (const u of v.units) {
        if (!(u.flags & UF.SELECTABLE)) continue;
        if (i.what === 'all') ids.push(u.id);
        else if (u.flags & UF.COMMANDER) continue;
        else if (i.what === 'idle_builders') {
          if (u.flags & UF.IDLE && hasUnitDef(u.def) && unitDef(u.def).flags?.includes('builder')) ids.push(u.id);
        } else if (isArmy(u.def)) ids.push(u.id);
      }
    }
    setSelection(this.st, i.add ? [...this.st.selection, ...ids] : ids);
  }

  private command(i: IntentOf<'Command'>): void {
    const c = this.client;
    const st = this.st;
    if (!c.view) return;
    const x = toSub(i.x);
    const y = toSub(i.y);
    const queue = !!i.queue || st.queueToggle;
    const target = i.target ?? 0;
    const tu = target ? c.units.get(target) : undefined;
    const ts = target ? c.structures.get(target) : undefined;
    const rel = tu ? c.relation(tu.owner) : ts ? c.relation(sideOf(ts)) : null;
    const hostile = rel === 'enemy' || (rel === 'neutral' && !(ts && ts.site));
    // The ship takes no orders for units (D-BEHAV-1): by itself it is driven as with nothing selected.
    let units = this.selectedUnits().filter((u) => !(u.flags & UF.COMMANDER));
    let ids = units.map((u) => u.id);
    // Whoever has set up goes nowhere before it has packed up (§15.6, D-BEHAV-16); it can shoot from there.
    const stay = units.every((u) => this.staysPut(u));
    const refuse = (why = 'PACK UP FIRST') => pushAlert(st, { kind: why, x: 0, y: 0, tick: c.view!.tick, time: c.now() });
    /** By force (on your own, on what nobody would shoot at, on the ground), or the reason why none of them can. */
    const forceFire = () => {
      const why = attackRefusal(units, tu ?? ts ?? null);
      if (why) return refuse(why);
      if (target) c.send({ t: 'attack', units: ids, target, queue, force: true });
      else c.send({ t: 'attack_ground', units: ids, x, y, queue });
      this.marker('attack', i.x, i.y);
    };
    /** Some have their order; true when nobody is left for the next one. */
    const sent = (done: readonly UnitView[]): boolean => {
      units = units.filter((u) => !done.includes(u) && u.id !== target);
      ids = units.map((u) => u.id);
      if (!units.length) this.marker('move', i.x, i.y);
      return !units.length;
    };

    // Targeting modes (G / P / A-move / force fire, then click).
    if (st.mode === 'attack_move' || st.mode === 'force_fire' || st.mode === 'patrol' || st.mode === 'guard') {
      const mode = st.mode;
      if (!queue) this.setMode('normal');
      if (!ids.length) return;
      if (stay && mode !== 'force_fire') return refuse();
      if (mode === 'attack_move') {
        c.send({ t: 'move', units: ids, x, y, queue, attackMove: true, formation: ids.length > 1 });
        this.marker('attack_move', i.x, i.y);
      } else if (mode === 'force_fire') forceFire();
      else if (mode === 'patrol') {
        c.send({ t: 'patrol', units: ids, x, y, queue });
        this.marker('patrol', i.x, i.y);
      } else {
        if (target) c.send({ t: 'guard', units: ids, target, queue });
        else c.send({ t: 'move', units: ids, x, y, queue });
        this.marker('guard', i.x, i.y);
      }
      return;
    }

    // Nothing selected: drive the commander (§17.1 last line, §17.4).
    if (!ids.length) {
      if (target && hostile) {
        this.sendCmdrIfChanged(this.sentFx, this.sentFy, this.sentBoost, { priority: target });
        this.marker('attack', i.x, i.y);
        return;
      }
      const ore = this.oreTileAt(i.x, i.y);
      if (ore >= 0) {
        this.sendCmdrIfChanged(this.sentFx, this.sentFy, this.sentBoost, { mineTile: ore });
        this.marker('mine', i.x, i.y);
      }
      return;
    }

    if (i.forceFire) return forceFire();
    // Engineers take over a building of an enemy's or of nobody's (§11.3); the others do what they would do without them.
    let taken = false;
    if (ts && !i.forceMove && (rel === 'enemy' || ts.owner < 0)) {
      const engineers = capturers(units);
      const why = engineers.length ? captureRefusal(c, ts) : '';
      if (engineers.length && !why) {
        c.send({ t: 'capture', units: engineers.map((u) => u.id), target, queue });
        if (sent(engineers)) return;
        taken = true;
      } else if (why && engineers.length === units.length && !this.pickupAt(i.x, i.y)) return refuse(why);
    }
    // Into a building go all of them: whoever finds no room mans another one near by, or comes along (D-BEHAV-15). Into a
    // transport goes what it has room for (§11.9).
    const board = i.forceMove ? [] : units.filter((u) => isKindFor(c, u, target));
    if (board.length && ts) {
      c.send({ t: 'enter', units: ids, target });
      this.marker('move', i.x, i.y);
      return;
    }
    if (board.length) {
      const fit = board.filter((u) => canGetIn(c, u, target));
      if (!fit.length && board.length === units.length) return refuse('NO ROOM ABOARD');
      if (fit.length) {
        c.send({ t: 'enter', units: fit.map((u) => u.id), target });
        if (sent(fit)) return;
      }
    }
    // Linesmen mend a damaged vehicle (§15.5).
    const menders = tu && !i.forceMove ? units.filter((u) => canMend(c, u, tu)) : [];
    if (menders.length) {
      c.send({ t: 'repair', units: menders.map((u) => u.id), target, queue });
      if (sent(menders)) return;
    }
    // Without a weapon among them they go there: the simulation gives nobody an order to attack who can't.
    const armed = units.some((u) => hasUnitDef(u.def) && unitDef(u.def).weapons.length > 0);
    if (target && hostile && armed && !i.forceMove && !(taken && rel === 'neutral')) {
      const why = attackRefusal(units, tu ?? ts!);
      if (!why) {
        c.send({ t: 'attack', units: ids, target, queue });
        this.marker('attack', i.x, i.y);
        return;
      }
      if (!this.pickupAt(i.x, i.y)) return refuse(why);
    }
    if (stay) return refuse();
    // A Repair Depot (or, for aircraft, an Airpad): the hurt ones go there and stay until they are whole (§9.2).
    const mend = ts && (rel === 'own' || rel === 'ally') && ts.state === 'active' && hasStructureDef(ts.def) ? structureDef(ts.def).repair : undefined;
    if (mend) {
      const hurt = units.filter((u) => u.hp < u.maxHp && (!mend.airOnly || u.flags & UF.AIR)).map((u) => u.id);
      if (hurt.length) {
        c.send({ t: 'repair', units: hurt, target, queue });
        this.marker('guard', i.x, i.y);
        return;
      }
    }
    const pickup = this.pickupAt(i.x, i.y);
    if (pickup) {
      c.send({ t: 'claim', units: ids, target: pickup });
      this.marker('move', i.x, i.y);
      return;
    }
    const ore = this.oreTileAt(i.x, i.y);
    if (ore >= 0) {
      const harvesters = units.filter((u) => hasUnitDef(u.def) && unitDef(u.def).flags?.includes('harvester')).map((u) => u.id);
      if (harvesters.length) {
        c.send({ t: 'harvest', units: harvesters, tile: ore });
        const rest = ids.filter((id) => !harvesters.includes(id));
        if (rest.length) c.send({ t: 'move', units: rest, x, y, queue, formation: rest.length > 1 });
        this.marker('mine', i.x, i.y);
        return;
      }
    }
    c.send({ t: 'move', units: ids, x, y, queue, attackMove: !!i.attackMove, force: !!i.forceMove, formation: ids.length > 1 });
    this.marker(i.attackMove ? 'attack_move' : 'move', i.x, i.y);
  }

  private build(i: IntentOf<'Build'>): void {
    const c = this.client;
    const st = this.st;
    const b = c.view?.you.buildables.find((x) => x.id === i.id);
    if (!b) return;
    if (b.kind === 'unit') {
      if (i.cancel) c.send({ t: 'produce_cancel', def: b.id, count: i.count ?? 1 });
      else if (b.enabled) c.send({ t: 'produce', def: b.id, count: i.count ?? 1 });
      return;
    }
    if (!b.enabled) return;
    const keepGhosts = st.placement?.ghosts ?? [];
    st.placement = { defId: b.id, rot: 0, lineStart: null, confirm: st.layout === 'phone', diagonal: false, ghosts: keepGhosts, preview: null, linePreview: [] };
    st.mode = 'place';
    st.aim = null;
    st.trade = null;
  }

  private placePlan(i: IntentOf<'PlacePlan'>): void {
    const c = this.client;
    const pl = this.st.placement;
    if (!pl || !c.info || !c.view) return;
    const o = placementOrigin(pl.defId, pl.rot, i.x, i.y);
    if (pl.confirm) {
      // Tap an existing pending ghost to remove it (§17.4 step 2).
      const k = pl.ghosts.findIndex((g) => g.tx === o.tx && g.ty === o.ty && g.def === pl.defId);
      if (k >= 0) {
        pl.ghosts.splice(k, 1);
        return;
      }
    }
    const p = previewPlacement(c.info, c.view, pl.defId, o.tx, o.ty, pl.rot, { pending: pl.ghosts });
    if (!p.ok) return;
    const spec: PlanSpec = { def: pl.defId, tx: o.tx, ty: o.ty, rot: pl.rot };
    if (pl.confirm) pl.ghosts.push(spec);
    else {
      c.send({ t: 'plan_add', plans: [spec] });
      if (!i.keep) this.setMode('normal');
    }
  }

  private placeLine(i: IntentOf<'PlaceLine'>): void {
    const c = this.client;
    const pl = this.st.placement;
    if (!pl || !c.info || !c.view) return;
    const a = placementOrigin(pl.defId, pl.rot, i.x0, i.y0);
    const b = placementOrigin(pl.defId, pl.rot, i.x1, i.y1);
    const pending: PlanSpec[] = pl.ghosts.slice();
    const add: PlanSpec[] = [];
    for (const o of lineOrigins(pl.defId, pl.rot, a.tx, a.ty, b.tx, b.ty, pl.diagonal)) {
      const p = previewPlacement(c.info, c.view, pl.defId, o.tx, o.ty, pl.rot, { pending });
      if (!p.ok) continue;
      const spec = { def: pl.defId, tx: o.tx, ty: o.ty, rot: pl.rot };
      pending.push(spec);
      add.push(spec);
    }
    pl.lineStart = null;
    if (!add.length) return;
    if (pl.confirm) pl.ghosts.push(...add);
    else {
      c.send({ t: 'plan_add', plans: add });
      if (!i.keep) this.setMode('normal');
    }
  }

  // ------------------------------------------------------------------------------------------ relics & aim
  /**
   * Relic key / button (§13.3): instant relics fire at once; the Signal Scrambler opens the player picker (or fires
   * at `player`); point relics enter aim mode, and the same slot again fires at the reticle (D-CLIENT-29).
   */
  private relic(i: IntentOf<'Relic'>): void {
    const c = this.client;
    const st = this.st;
    const v = c.view;
    const id = v?.you.relics[i.slot];
    if (!v || !id) return;
    const d = relicDef(id);
    if (!d) return;
    if (d.targeting === 'none') {
      if (st.aim) this.setMode('normal');
      st.picker = null;
      c.send({ t: 'relic_use', slot: i.slot });
      return;
    }
    if (d.targeting === 'player') {
      if (st.aim) this.setMode('normal');
      if (i.player === undefined) {
        st.picker = st.picker?.slot === i.slot ? null : { slot: i.slot, relic: id };
        st.trade = null;
        return;
      }
      st.picker = null;
      c.send({ t: 'relic_use', slot: i.slot, player: i.player });
      return;
    }
    st.picker = null;
    const t: AimTarget = { kind: 'relic', slot: i.slot, relic: id };
    if (i.x !== undefined && i.y !== undefined) {
      this.fireAt(t, i.x, i.y);
      return;
    }
    const a = st.aim;
    if (a && a.kind === 'relic' && a.relic === id) this.fireAim();
    else this.aim(t);
  }

  /** A key or button of the hold (§15.1): the same as for a relic (D-CLIENT-51). */
  private contraband(i: IntentOf<'Contraband'>): void {
    const c = this.client;
    const st = this.st;
    const ability = contrabandDef(i.item);
    if (!ability || !c.view?.you.contraband.includes(ability.id)) return;
    const t: AimTarget = { kind: 'contraband', slot: 0, relic: '', ability };
    if (ability.targeting === 'none') {
      if (st.aim) this.setMode('normal');
      if (!aimBlocked(c, t)) c.send({ t: 'contraband', item: ability.id });
    } else if (i.x !== undefined && i.y !== undefined) this.fireAt(t, i.x, i.y);
    else if (st.aim?.ability === ability) this.fireAim();
    else this.aim(t);
  }

  /** Enter aim mode for a power. A cursor carries the reticle; on touch layouts it starts somewhere useful. */
  private aim(t: AimTarget, cursor = this.st.layout === 'desktop'): void {
    const st = this.st;
    st.placement = null;
    st.picker = null;
    st.trade = null;
    st.aim = aimState(t, cursor ? null : this.aimStart(t), this.client.now());
    st.mode = 'aim';
    this.updateAim();
  }

  /**
   * The middle of the view; for an ability that needs a target, the nearest one in view (nowhere if there is none); for
   * what your ship puts somewhere, ahead of it.
   */
  private aimStart(t: AimTarget): { x: number; y: number } {
    const { x, y } = this.st.camera;
    if (!t.ability?.on) return (t.kind === 'ship' && this.ahead(t.ability!.range!)) || { x, y };
    const e = aimedAt(this.client, t.ability, x, y, this.viewRadius());
    return e ? { x: e.x, y: e.y } : { x: NaN, y: NaN };
  }

  /** Half as far as it reaches (tiles) in the direction your ship looks, but well inside the view; null: the ship isn't itself. */
  private ahead(range: number): { x: number; y: number } | null {
    const c = this.client;
    const { camera } = this.st;
    const ship = c.commander();
    const p = ship && c.interpolatedPos(ship.id, c.now(), this.pos);
    const room = this.viewRadius() - 2 * PX_PER_TILE;
    if (!p || Math.max(Math.abs(p.x - camera.x), Math.abs(p.y - camera.y)) > room) return null;
    const dir = (c.displayFacing(ship, c.now()) * Math.PI) / 8;
    const dx = Math.cos(dir);
    const dy = Math.sin(dir);
    const toEdge = (from: number, mid: number, d: number) => (Math.abs(d) < 1e-9 ? Infinity : (mid - from) / d + room / Math.abs(d));
    const far = Math.min((range / 2) * PX_PER_TILE, toEdge(p.x, camera.x, dx), toEdge(p.y, camera.y, dy));
    return { x: Math.round(p.x + dx * far), y: Math.round(p.y + dy * far) };
  }

  /** World px from the camera's point to the nearer edges of the screen. */
  private viewRadius(): number {
    const { w, h } = this.st.screen;
    return Math.min(w, h) / 2 / this.pxPerWorld();
  }

  /** How far beside a unit or building the pointer may be to mean it, in world px. */
  private aimSlop(): number {
    return (AIM_SLOP_CSS[this.st.layout === 'desktop' ? 'mouse' : 'touch'] * this.st.screen.dpr) / this.pxPerWorld();
  }

  /** Physical screen px per world px. */
  private pxPerWorld(): number {
    const { camera, hudScale } = this.st;
    return effectiveScale(camera.zoom, hudScale, camera.tacticalPx);
  }

  /** Aiming is over: what a held key interrupted goes on. */
  private endAim(): void {
    const { st } = this;
    const before = st.aim?.before;
    this.setMode('normal');
    if (before) Object.assign(st, before);
  }

  /** Can what is being aimed still be used? Relics and contraband may run out, your ship and units die, units lose the selection. */
  private stillAimed(a: AimState): boolean {
    const { you } = this.client.view!;
    if (a.kind === 'relic') return you.relics.includes(a.relic);
    if (a.kind === 'contraband') return you.contraband.includes(a.ability!.id);
    if (a.kind === 'ship') return you.commanderRespawnTick < 0;
    if (a.kind !== 'ability') return true;
    a.units = unitAbilities(this.selectedUnits(), a.ability!.hotkeySlot!).find((g) => g.def.id === a.ability!.id)?.units ?? [];
    return a.units.length > 0;
  }

  /** Per frame: the reticle's preview, and leaving aim mode when the power went away (relic used elsewhere, death). */
  private updateAim(): void {
    const c = this.client;
    const st = this.st;
    const v = c.view;
    if (st.picker && v?.you.relics[st.picker.slot] !== st.picker.relic) st.picker = null;
    const a = st.aim;
    if (!a) {
      if (st.mode === 'aim') st.mode = 'normal';
      return;
    }
    // A Relaunch under way: the aim moves its landing spot, and ends when the Core lands.
    const landed = a.moving && !v?.you.relaunch;
    if (!v || !v.you.alive || landed || !this.stillAimed(a)) return this.endAim();
    a.moving = a.kind === 'relaunch' && !!v.you.relaunch;
    const h = st.hover;
    const x = a.at ? a.at.x : h.overHud ? NaN : h.wx;
    const y = a.at ? a.at.y : h.overHud ? NaN : h.wy;
    aimCheck(c, a, x, y, a.preview, this.aimSlop());
    // A reticle put on a unit goes with it.
    if (a.at && a.preview.target) a.at = { x: a.preview.x, y: a.preview.y };
  }

  /** Fire the aimed power at world (x, y), or at the reticle; false (still aiming) when it can't go there. */
  private fireAim(x?: number, y?: number): boolean {
    const st = this.st;
    const a = st.aim;
    if (!a) return false;
    if (x === undefined || y === undefined) {
      this.updateAim();
      if (!st.aim || !a.preview.has) return false;
      x = a.at ? a.at.x : a.preview.x;
      y = a.at ? a.at.y : a.preview.y;
    }
    const ok = this.fireAt(a, x, y);
    if (!ok) this.denyAim(x, y);
    return ok;
  }

  /** It can't go there: the reticle flashes, on touch layouts where the finger was. */
  private denyAim(x: number, y: number): void {
    const a = this.st.aim;
    if (!a) return;
    a.denied = this.client.now();
    if (a.at) a.at = { x, y };
  }

  /** Check a power at world (x, y) and send it when valid (leaving aim mode). */
  private fireAt(t: AimTarget, x: number, y: number): boolean {
    const c = this.client;
    const v = c.view;
    if (!v) return false;
    const p = aimCheck(c, t, x, y, this.fireOut, this.aimSlop());
    if (!p.ok) return false;
    const sx = toSub(p.x);
    const sy = toSub(p.y);
    if (t.kind === 'relic') {
      // The slot may have shifted since aiming began (the other relic was used): find this relic again.
      const slot = v.you.relics[t.slot] === t.relic ? t.slot : v.you.relics.indexOf(t.relic);
      if (slot !== 0 && slot !== 1) return false;
      c.send({ t: 'relic_use', slot, x: sx, y: sy });
      this.marker(t.relic === 'orbital_strike' ? 'attack' : 'ping', p.x, p.y);
    } else if (t.ability) {
      const target = p.target || undefined;
      if (t.kind === 'contraband') c.send({ t: 'contraband', item: t.ability.id, x: sx, y: sy, target });
      else if (t.kind === 'ship') c.send({ t: 'cmdr_ability', slot: t.ability === COMMANDER_FLARE ? 'E' : 'Q', x: sx, y: sy, target });
      else c.send({ t: 'ability', units: [...t.units!], ability: t.ability.id, x: sx, y: sy, target });
      this.marker(t.ability.hostile ? 'attack' : 'ping', p.x, p.y);
    } else if (t.kind === 'sweep') {
      c.send({ t: 'sweep', x: sx, y: sy });
      this.marker('ping', p.x, p.y);
    } else {
      c.send({ t: 'relaunch', x: sx, y: sy });
      this.marker('rally', p.x, p.y);
    }
    if (this.st.aim) this.endAim();
    return true;
  }

  /** Your ship's abilities (Q, E, T) or the selected units' (Z, X, C). What needs no target goes out as the key goes down. */
  private ability(i: IntentOf<'Ability'>): void {
    const c = this.client;
    const v = c.view;
    const { slot, x, y, hold } = i;
    const at = x !== undefined && y !== undefined ? { x, y } : null;
    if (!v) return;
    if (hold === false) {
      // The key was let go: nothing more if what it showed has been used or called off, or if it's over the HUD.
      const a = this.st.aim;
      if (a?.held !== slot) return;
      a.held = null;
      if (!at) return;
    }
    if (slot === 'Q' || slot === 'E' || slot === 'T') return this.shipAbility(v, slot, at, i.target, hold);
    const units = this.selectedUnits();
    if (!units.length) {
      for (const a of selectionActions(c, this.st.selection)) if (a.ability?.hotkeySlot === slot) c.intents.emit(a.intent);
      return;
    }
    // A button is for one ability, a key for everybody's.
    const one = at ? undefined : buttonAbility(v, units, slot);
    const toAim: AimTarget[] = [];
    let used = false;
    for (const g of at ? unitAbilities(units, slot) : one ? [one] : []) {
      if (!abilityReady(v, g.def, g.units).ready) continue;
      if (needsAim(g.def)) toAim.push({ kind: 'ability', slot: 0, relic: '', ability: g.def, units: g.units });
      else if (hold !== false) {
        if (g.def.id === 'deploy') this.deploy(g.units, !!i.queue || this.st.queueToggle);
        else c.send({ t: 'ability', units: g.units, ability: g.def.id });
        used = true;
      }
    }
    this.useAt(slot, toAim, at, hold, used);
  }

  /** One order for all of them (D-BEHAV-16): set up, or pack up once none of them is left that could go. */
  private deploy(ids: number[], queue: boolean): void {
    const c = this.client;
    const up = ids.some((id) => !this.staysPut(c.units.get(id)!));
    for (const id of ids) {
      if (up) this.packing.delete(id);
      else this.packing.add(id);
    }
    c.send(queue ? { t: 'deploy', units: ids, queue } : { t: 'deploy', units: ids });
  }

  private staysPut(u: UnitView): boolean {
    return staysPut(u) && !this.packing.has(u.id);
  }

  private shipAbility(v: ViewSnapshot, slot: 'Q' | 'E' | 'T', at: { x: number; y: number } | null, target: number | undefined, hold: boolean | undefined): void {
    const c = this.client;
    const a = slot === 'Q' ? signatureOf(c.info, c.me) : slot === 'E' ? COMMANDER_FLARE : null;
    const why = slot === 'Q' ? signatureRefusal(c) : a ? shipBlocked(v, a) : '';
    if (why) pushAlert(this.st, { kind: why, x: 0, y: 0, tick: v.tick, time: c.now() });
    if (a && needsAim(a)) {
      const t: AimTarget = { kind: 'ship', slot: 0, relic: '', ability: a };
      if (!aimBlocked(c, t)) this.useAt(slot, [t], at, hold);
    } else {
      // The simulation picks the target, so it hears every press.
      c.send({ t: 'cmdr_ability', slot, x: at ? toSub(at.x) : undefined, y: at ? toSub(at.y) : undefined, target });
    }
  }

  /**
   * What needs a target. A key uses all that can go where the cursor is (§17.5 smart cast), and aims the first if nothing
   * can; one that is held down shows the first that could, until it comes up. A button aims, and pressed again uses it there.
   */
  private useAt(slot: AbilitySlot, ts: readonly AimTarget[], at: { x: number; y: number } | null, hold: boolean | undefined, used = false): void {
    const st = this.st;
    if (!ts.length) return;
    if (at && hold) {
      if (!ts.some((t) => t.ability === st.aim?.ability)) {
        const before = st.aim ? st.aim.before : { mode: st.mode, placement: st.placement };
        this.aim(ts.find((t) => aimCheck(this.client, t, at.x, at.y, this.fireOut, this.aimSlop()).ok) ?? ts[0], true);
        if (st.aim) st.aim.before = before;
      }
      if (st.aim) st.aim.held = slot;
      return;
    }
    if (at) for (const t of ts) if (this.fireAt(t, at.x, at.y)) used = true;
    if (used) return;
    if (!ts.some((t) => t.ability === st.aim?.ability)) this.aim(ts[0]);
    else if (at) this.denyAim(at.x, at.y);
    else this.fireAim();
  }

  private controlGroup(i: IntentOf<'ControlGroup'>): void {
    const c = this.client;
    const st = this.st;
    const idx = ((i.index % 10) + 10) % 10;
    const exists = (id: number) => c.units.has(id) || c.structures.has(id);
    switch (i.op) {
      case 'recall':
        setSelection(st, st.controlGroups[idx].filter(exists));
        return;
      case 'assign':
      case 'add': {
        const own = [...st.selection].filter((id) => c.units.get(id)?.owner === c.me || c.structures.get(id)?.owner === c.me);
        st.controlGroups[idx] = i.op === 'assign' ? own : [...new Set([...st.controlGroups[idx].filter(exists), ...own])];
        // Stored server-side too so a reconnect restores them (§22.4).
        c.send({ t: 'control_group', index: idx, units: st.controlGroups[idx] });
        return;
      }
      case 'center': {
        let sx = 0;
        let sy = 0;
        let n = 0;
        const p = { x: 0, y: 0 };
        for (const id of st.controlGroups[idx]) {
          if (c.interpolatedPos(id, c.now(), p)) {
            sx += p.x;
            sy += p.y;
            n++;
          } else {
            const s = c.structures.get(id);
            if (s) {
              sx += (s.tx + s.w / 2) * PX_PER_TILE;
              sy += (s.ty + s.h / 2) * PX_PER_TILE;
              n++;
            }
          }
        }
        if (n) this.panTo(sx / n, sy / n);
        return;
      }
    }
  }

  private cancel(): void {
    const c = this.client;
    const st = this.st;
    if (st.aim?.held) return this.endAim();
    if (st.trade) {
      st.trade = null;
      return;
    }
    if (st.placement?.lineStart) {
      st.placement.lineStart = null;
      return;
    }
    if (st.placement) {
      this.setMode('normal');
      return;
    }
    if (st.picker) {
      st.picker = null;
      return;
    }
    if (st.mode !== 'normal') return this.endAim();
    if (st.chatOpen) {
      st.chatOpen = null;
      c.notifyUi();
      return;
    }
    this.handle({ t: 'Menu' });
  }
}

function clamp1(v: number): number {
  return v < -1 ? -1 : v > 1 ? 1 : v || 0;
}

function prune<T>(arr: T[], keep: (v: T) => boolean): void {
  let j = 0;
  for (let k = 0; k < arr.length; k++) if (keep(arr[k])) arr[j++] = arr[k];
  arr.length = j;
}

function footprint(def: string, rot: number): [number, number] {
  if (!hasStructureDef(def)) return [1, 1];
  const [w, h] = structureDef(def).size;
  return rot % 2 === 1 ? [h, w] : [w, h];
}

const ARMY_EXCLUDE = ['builder', 'harvester', 'guardian', 'summon'];
/** Combat units for "select all army" (§17.1 Ctrl+A): armed, not builders/harvesters/guardians. */
function isArmy(def: string): boolean {
  if (!hasUnitDef(def)) return false;
  const d = unitDef(def);
  if (!d.weapons.length) return false;
  return !d.flags?.some((f) => ARMY_EXCLUDE.includes(f));
}
