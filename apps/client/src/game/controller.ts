// GameController: the gameplay side of §17.0 — consumes intents, mutates ClientState and sends
// Commands (§22.2). Also runs the per-frame client logic: commander fly input (keys / follow-camera),
// camera follow & clamping, placement preview, and expiry of markers/banners/alerts.
//
// Commands carry sub-unit positions (world px × 256) and tile indices; intents carry world px.
import { PX_PER_TILE, SUB_PER_PX, hasStructureDef, hasUnitDef, structureDef, unitDef, type Command, type PlanSpec } from '@fallpoint/shared';
import { FOG_SHROUD, SF, UF, previewPlacement, type PlacementPreview, type UnitView } from '@fallpoint/shared/net/index';
import type { GameClient } from './client';
import type { Renderer } from './contracts';
import { entitiesInRect } from './hittest';
import type { Intent, IntentOf } from './intents';
import { ZOOM_MAX, ZOOM_MIN, ZOOM_TACTICAL, effectiveScale } from './layout';
import { canRotate, lineOrigins, placementOrigin } from './placement';
import { ALERT_TTL_MS, MARKER_TTL_MS, flightMode, setSelection, type ClientState, type MarkerEntry } from './state';

const FLY_MAX = 1024;
/** Follow-camera flight: dead zone and full-speed distance in world px. */
const FOLLOW_DEADZONE_PX = 6;
const FOLLOW_FULL_PX = 64;

const toSub = (px: number) => Math.round(px * SUB_PER_PX);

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
    const cmdr = c.commander();
    const mode = flightMode(st);
    const cpos = cmdr ? c.interpolatedPos(cmdr.id, now, this.pos) : null;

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

    // ---- expiry ----
    prune(st.markers, (m: MarkerEntry) => now - m.time < MARKER_TTL_MS);
    prune(st.banners, (b) => b.until > now);
    prune(st.alerts, (a) => now - a.time < ALERT_TTL_MS);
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

  // ------------------------------------------------------------------------------------------ camera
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
    if (Math.round(this.camFx) !== cam.x) this.camFx = cam.x;
    if (Math.round(this.camFy) !== cam.y) this.camFy = cam.y;
    if (flightMode(this.st) !== 'follow_camera') cam.follow = false;
    this.setCamera(this.camFx + dx, this.camFy + dy);
    this.clampCamera();
  }

  private panTo(x: number, y: number, keepFollow = false): void {
    if (!keepFollow) this.st.camera.follow = false;
    this.setCamera(x, y);
    this.clampCamera();
  }

  /** World-px rectangle currently on screen. */
  visibleRect(): { x0: number; y0: number; x1: number; y1: number } {
    const st = this.st;
    if (this.renderer) {
      const a = this.renderer.screenToWorld(0, 0);
      const b = this.renderer.screenToWorld(st.screen.w, st.screen.h);
      return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
    }
    const s = effectiveScale(st.camera.zoom, st.hudScale);
    const hw = st.screen.w / s / 2;
    const hh = st.screen.h / s / 2;
    return { x0: st.camera.x - hw, y0: st.camera.y - hh, x1: st.camera.x + hw, y1: st.camera.y + hh };
  }

  private zoom(delta: number, ax?: number, ay?: number): void {
    const st = this.st;
    const cam = st.camera;
    const before = cam.zoom;
    let z = before === ZOOM_TACTICAL ? (delta > 0 ? ZOOM_MIN - 1 + delta : ZOOM_TACTICAL) : before + delta;
    if (z < ZOOM_MIN) z = ZOOM_TACTICAL;
    if (z > ZOOM_MAX) z = ZOOM_MAX;
    if (z === before) return;
    // Keep the world point under the anchor fixed (anchor in physical screen px).
    if (ax !== undefined && ay !== undefined && z !== ZOOM_TACTICAL && before !== ZOOM_TACTICAL) {
      const s0 = effectiveScale(before, st.hudScale);
      const s1 = effectiveScale(z, st.hudScale);
      // The renderer centres the camera on floor(W / 2) (render/view.ts): same anchor, or odd sizes drift by ½ px.
      const ox = ax - Math.floor(Math.max(1, Math.floor(st.screen.w)) / 2);
      const oy = ay - Math.floor(Math.max(1, Math.floor(st.screen.h)) / 2);
      const wx = cam.x + ox / s0;
      const wy = cam.y + oy / s0;
      if (!cam.follow) this.setCamera(wx - ox / s1, wy - oy / s1);
    }
    if (z !== ZOOM_TACTICAL) cam.lastZoom = z;
    cam.zoom = z;
    st.overlays.tactical = z === ZOOM_TACTICAL;
  }

  // ------------------------------------------------------------------------------------------ helpers
  /** Own selectable units in the selection (commander included only in the Classic preset or if alone). */
  selectedUnits(): UnitView[] {
    const out: UnitView[] = [];
    for (const id of this.st.selection) {
      const u = this.client.units.get(id);
      if (u && u.flags & UF.SELECTABLE) out.push(u);
    }
    return out;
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
    if (mode !== 'place') {
      st.placement = null;
    }
    st.mode = mode;
  }

  // ------------------------------------------------------------------------------------------ intents
  handle(i: Intent): void {
    const c = this.client;
    const st = this.st;
    switch (i.t) {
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
        else if (i.order === 'deploy') c.send({ t: 'deploy', units });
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
      case 'Build':
        return this.build(i);
      case 'QuickBuild': {
        const list = c.view?.you.buildables ?? [];
        const L = i.letter.toUpperCase();
        const hit = list.find((b) => b.tab === st.sidebar.tab && b.hotkey === L) ?? list.find((b) => b.hotkey === L && b.kind === 'structure');
        if (hit) this.build({ t: 'Build', id: hit.id });
        return;
      }
      case 'PlacePlan':
        return this.placePlan(i);
      case 'PlaceLine':
        return this.placeLine(i);
      case 'ConfirmPlans': {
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
        c.send({ t: 'relic_use', slot: i.slot, x: i.x !== undefined ? toSub(i.x) : undefined, y: i.y !== undefined ? toSub(i.y) : undefined, player: i.player });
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
        const core = c.core();
        if (core) this.panTo((core.tx + core.w / 2) * PX_PER_TILE, (core.ty + core.h / 2) * PX_PER_TILE);
        return;
      }
      case 'ToggleOverlay': {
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
    const rel = tu ? c.relation(tu.owner) : ts ? c.relation(ts.owner) : null;
    const hostile = rel === 'enemy' || (rel === 'neutral' && !(ts && ts.site));
    const units = this.selectedUnits().filter((u) => st.preset === 'classic' || !(u.flags & UF.COMMANDER) || st.selection.size === 1);
    const ids = units.map((u) => u.id);

    // Targeting modes (G / P / A-move / force fire, then click).
    if (st.mode === 'attack_move' || st.mode === 'force_fire' || st.mode === 'patrol' || st.mode === 'guard') {
      const mode = st.mode;
      if (!queue) this.setMode('normal');
      if (!ids.length) return;
      if (mode === 'attack_move') {
        c.send({ t: 'move', units: ids, x, y, queue, attackMove: true, formation: ids.length > 1 });
        this.marker('attack_move', i.x, i.y);
      } else if (mode === 'force_fire') {
        if (target) c.send({ t: 'attack', units: ids, target, queue, force: true });
        else c.send({ t: 'attack_ground', units: ids, x, y, queue });
        this.marker('attack', i.x, i.y);
      } else if (mode === 'patrol') {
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

    if (i.forceFire) {
      if (target) c.send({ t: 'attack', units: ids, target, queue, force: true });
      else c.send({ t: 'attack_ground', units: ids, x, y, queue });
      this.marker('attack', i.x, i.y);
      return;
    }
    if (target && hostile && !i.forceMove) {
      c.send({ t: 'attack', units: ids, target, queue });
      this.marker('attack', i.x, i.y);
      return;
    }
    if (ts && ts.site && ts.owner < 0) {
      const capturers = units.filter((u) => hasUnitDef(u.def) && unitDef(u.def).flags?.includes('canCapture')).map((u) => u.id);
      if (capturers.length) {
        c.send({ t: 'capture', units: capturers, target, queue });
        this.marker('move', i.x, i.y);
        return;
      }
    }
    if ((tu && rel === 'own' && hasUnitDef(tu.def) && unitDef(tu.def).transport) || (ts && rel === 'own' && hasStructureDef(ts.def) && structureDef(ts.def).garrison)) {
      c.send({ t: 'enter', units: ids.filter((id) => id !== target), target });
      this.marker('move', i.x, i.y);
      return;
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

  private ability(i: IntentOf<'Ability'>): void {
    const c = this.client;
    const x = i.x !== undefined ? toSub(i.x) : undefined;
    const y = i.y !== undefined ? toSub(i.y) : undefined;
    if (i.slot === 'Q' || i.slot === 'E' || i.slot === 'T') {
      c.send({ t: 'cmdr_ability', slot: i.slot, x, y, target: i.target });
      return;
    }
    // Z/X/C: each selected unit's ability bound to that slot, grouped by ability id.
    const groups = new Map<string, number[]>();
    for (const u of this.selectedUnits()) {
      if (!hasUnitDef(u.def)) continue;
      const ab = unitDef(u.def).abilities.find((a) => a.hotkeySlot === i.slot);
      if (!ab) continue;
      const g = groups.get(ab.id);
      if (g) g.push(u.id);
      else groups.set(ab.id, [u.id]);
    }
    for (const [ability, units] of groups) c.send({ t: 'ability', units, ability, x, y, target: i.target });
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
    if (st.placement?.lineStart) {
      st.placement.lineStart = null;
      return;
    }
    if (st.placement) {
      this.setMode('normal');
      return;
    }
    if (st.mode !== 'normal') {
      this.setMode('normal');
      return;
    }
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
