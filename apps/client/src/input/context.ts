// Input context: the narrow surface every adapter uses (client state, intent bus, screen → world
// mapping, HUD hit test, clock), plus the small world queries the mouse, touch and Pencil adapters
// share (what's under a point, ore, pending plans, structures in a rectangle). index.ts builds it from
// the real GameClient / Renderer / Hud; tests build it from fakes (no DOM, no Pixi).
//
// Adapters only emit intents (§17.0) and write the input-owned ClientState fields (hover, dragBox,
// joystick, infoCard, placement.lineStart while dragging); gameplay stays in game/controller.ts.
import { PX_PER_TILE, hasStructureDef, structureDef } from '@fallpoint/shared';
import { FOG_SHROUD, UF, footprintOf, sideOf } from '@fallpoint/shared/net/index';
import type { GameClient, Relation } from '../game/client';
import type { Hud, Renderer } from '../game/contracts';
import { pickEntityAt } from '../game/hittest';
import type { Intent } from '../game/intents';
import { blipScale, effectiveScale } from '../game/layout';
import { canGetIn, canMend, isMending } from '../game/orders';
import { mapStill, type ClientState, type InputMode } from '../game/state';

export type PointerKind = 'mouse' | 'touch' | 'pen';

/** Modifier keys held during a pointer event (a hardware keyboard on hybrid devices, §17.0). */
export interface Mods {
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
}

/** A pointer sample in physical canvas px. index.ts reuses one object: adapters must not keep it. */
export interface PointerIn extends Mods {
  id: number;
  kind: PointerKind;
  x: number;
  y: number;
  /** Button that changed (0 left, 1 middle, 2 right; −1 on plain moves). */
  button: number;
  /** Buttons held (bit 0 left, 1 right, 2 middle). */
  buttons: number;
  meta: boolean;
  /** Clock in ms (same base as InputContext.now). */
  t: number;
}

/** One pointer device kind (mouse, touch, Pencil). index.ts routes each pointer by its kind. */
export interface PointerAdapter {
  down(p: PointerIn): void;
  move(p: PointerIn): void;
  up(p: PointerIn): void;
  cancel(p: PointerIn): void;
  /** Once per frame (long-press timers, drags that follow a moving camera). */
  update(now: number): void;
  /** Drop every pointer and abort drags (window blur, destroy). */
  reset(): void;
}

export interface InputContext {
  readonly client: GameClient;
  readonly st: ClientState;
  emit(i: Intent): void;
  /** Screen px (physical) → world px. Returns a shared scratch object, valid until the next call. */
  toWorld(sx: number, sy: number): { x: number; y: number };
  /** Physical px per world px at the current zoom (integer 1..6, below 1 in Tactical View). */
  scale(): number;
  /** The HUD consumes the pointer at this screen point. */
  hudHit(sx: number, sy: number): boolean;
  now(): number;
}

export function createContext(client: GameClient, renderer: Pick<Renderer, 'screenToWorld'>, hud: Pick<Hud, 'hitTest'>): InputContext {
  const st = client.state;
  const scratch = { x: 0, y: 0 };
  return {
    client,
    st,
    emit: (i) => client.intents.emit(i),
    toWorld(sx, sy) {
      const w = renderer.screenToWorld(sx, sy);
      scratch.x = w.x;
      scratch.y = w.y;
      return scratch;
    },
    scale: () => effectiveScale(st.camera.zoom, st.hudScale, st.camera.tacticalPx),
    hudHit: (sx, sy) => hud.hitTest(sx, sy),
    now: () => client.now(),
  };
}

/** Pick slop per pointer kind in CSS px (screen distance, converted to world px at the current zoom). */
export const PICK_SLOP_CSS: Readonly<Record<PointerKind | 'hover', number>> = { mouse: 3, pen: 4, touch: 10, hover: 2 };
/**
 * Tactical View (§18.6) draws units as blips of 4–7 px × blipScale centred on the unit (render/tactical.ts), far larger
 * than a footprint at k / 16 screen px per world px. Every pick there reaches at least this many CSS px from a unit's
 * centre, and across its whole blip, so hover, click and tap all find the unit.
 */
export const TACTICAL_PICK_MIN_CSS = 6;
/** From a blip's centre to its farthest pixel, in blip px (an aircraft's corner). */
const BLIP_REACH = 4.5;

/** Physical px for a length given in CSS px. */
export function cssPx(ctx: InputContext, css: number): number {
  return css * ctx.st.screen.dpr;
}

const pickOpts = { slop: 0 };

/** Entity under a world point (0 = none) with a slop of `slopCss` CSS px. Allocation-free (hover runs it every frame). */
export function pickAt(ctx: InputContext, wx: number, wy: number, slopCss: number): number {
  const s = ctx.scale();
  let px = cssPx(ctx, slopCss);
  if (ctx.st.camera.zoom <= 0) px = Math.max(px, cssPx(ctx, TACTICAL_PICK_MIN_CSS), BLIP_REACH * blipScale(ctx.st.screen.dpr, s * PX_PER_TILE));
  pickOpts.slop = px / s;
  return pickEntityAt(ctx.client, wx, wy, pickOpts);
}

/**
 * What an order at a world point is meant for (0 = the ground there). Never your own ship: it hovers over whatever you
 * look at (on touch screens it follows the camera), and no order is about it but Guard (D-CLIENT-59).
 */
export function targetAt(ctx: InputContext, wx: number, wy: number, slopCss: number): number {
  const id = pickAt(ctx, wx, wy, slopCss);
  return id && id === ctx.client.view?.you.commanderId && ctx.st.mode !== 'guard' ? 0 : id;
}

/**
 * A drag went (dx, dy) screen px on: the map stays under the finger or the cursor. A whole map that stands still
 * (D-CLIENT-46) can't be moved; there the camera's frame goes along instead.
 */
export function dragPan(ctx: InputContext, dx: number, dy: number): void {
  if (!dx && !dy) return;
  const s = mapStill(ctx.st) ? ctx.scale() : -ctx.scale();
  ctx.emit({ t: 'Pan', dx: dx / s, dy: dy / s });
}

/** On whose side a unit or building is (null = unknown id). One that is nobody's is on the side of whoever is in it. */
export function relationOf(client: GameClient, id: number): Relation | null {
  const u = client.units.get(id);
  if (u) return client.relation(u.owner);
  const s = client.structures.get(id);
  return s ? client.relation(sideOf(s)) : null;
}

/** An own unit the viewer can select. */
export function isOwnUnit(client: GameClient, id: number): boolean {
  const u = client.units.get(id);
  return !!u && !!(u.flags & UF.SELECTABLE);
}

/** Something to attack (same rule as the controller: enemies, and neutral units but not neutral sites). */
export function isHostile(client: GameClient, id: number): boolean {
  const rel = relationOf(client, id);
  if (rel === 'enemy') return true;
  if (rel !== 'neutral') return false;
  return !client.structures.get(id)?.site;
}

/** The selection holds own selectable units (tap = smart command, §17.3). */
export function hasUnitSelection(client: GameClient): boolean {
  for (const id of client.state.selection) if (isOwnUnit(client, id)) return true;
  return false;
}

/**
 * A tap on something of yours is an order for those who are selected: somebody gets into it, a transport or a building with room
 * (§11.9); or it is damaged and they mend it, Linesmen and nobody else, unless that is being done already (§15.5).
 */
export function isForSelected(client: GameClient, id: number): boolean {
  const { selection } = client.state;
  if (selection.has(id)) return false;
  const units = [...selection].flatMap((s) => client.units.get(s) ?? []).filter((u) => u.flags & UF.SELECTABLE);
  if (units.some((u) => canGetIn(client, u, id))) return true;
  const t = client.units.get(id);
  return !!t && !(t.flags & UF.MENDING) && units.length > 0 && units.every((u) => canMend(client, u, t) && !isMending(u, t));
}

/** G / P / A-move / force fire: the next click or tap gives the order. */
export function isTargetingMode(mode: InputMode): boolean {
  return mode === 'attack_move' || mode === 'force_fire' || mode === 'patrol' || mode === 'guard';
}

/**
 * Shift as a modifier (queue / add to selection / keep placing): held, or latched by a Shift tap when
 * Settings.modifierMode is 'toggle' (§17.5 hold-vs-toggle; the latch is the Queue toggle).
 */
export function shiftHeld(st: ClientState, shift: boolean): boolean {
  return shift || (st.settings.modifierMode === 'toggle' && st.queueToggle);
}

/** Something Esc / two-finger tap would cancel before reaching the menu. */
export function hasSomethingToCancel(st: ClientState): boolean {
  return !!st.placement || st.mode !== 'normal' || !!st.picker || !!st.trade || !!st.chatOpen;
}

/** A mineable ore tile the viewer has seen (mirrors the controller's check). */
export function isOreAt(client: GameClient, wx: number, wy: number): boolean {
  const info = client.info;
  if (!info) return false;
  const tx = Math.floor(wx / PX_PER_TILE);
  const ty = Math.floor(wy / PX_PER_TILE);
  if (tx < 0 || ty < 0 || tx >= info.mapW || ty >= info.mapH) return false;
  const i = ty * info.mapW + tx;
  if (!info.ore[i] || !info.oreAmount[i]) return false;
  return !client.fog || client.fog[i] !== FOG_SHROUD;
}

/** With nothing of yours to select (`lookOnly`), a click or tap on the whole map goes there (§18.4 "tap to jump"). */
export function goThere(ctx: InputContext, wx: number, wy: number): void {
  if (ctx.st.camera.zoom > 0) return;
  ctx.emit({ t: 'PanTo', x: wx, y: wy });
  ctx.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: false });
}

/** Index of the pending (unconfirmed) plan ghost covering a world point, or −1. */
export function pendingGhostAt(st: ClientState, wx: number, wy: number): number {
  const pl = st.placement;
  if (!pl || !pl.ghosts.length) return -1;
  const tx = Math.floor(wx / PX_PER_TILE);
  const ty = Math.floor(wy / PX_PER_TILE);
  for (let k = 0; k < pl.ghosts.length; k++) {
    const g = pl.ghosts[k];
    const [w, h] = hasStructureDef(g.def) ? footprintOf(structureDef(g.def), g.rot) : [1, 1];
    if (tx >= g.tx && tx < g.tx + w && ty >= g.ty && ty < g.ty + h) return k;
  }
  return -1;
}

/** Own plan (sent to the server, not built yet) covering a world point, or 0. */
export function ownPlanAt(client: GameClient, wx: number, wy: number): number {
  const tx = Math.floor(wx / PX_PER_TILE);
  const ty = Math.floor(wy / PX_PER_TILE);
  for (const s of client.structures.values()) {
    if (s.owner === client.me && s.state === 'plan' && tx >= s.tx && tx < s.tx + s.w && ty >= s.ty && ty < s.ty + s.h) return s.id;
  }
  return 0;
}

/** Own structures (and plans) whose footprint overlaps a world-px rectangle; never the Core. */
export function ownStructuresInRect(client: GameClient, x0: number, y0: number, x1: number, y1: number): number[] {
  const ax = Math.min(x0, x1) / PX_PER_TILE;
  const bx = Math.max(x0, x1) / PX_PER_TILE;
  const ay = Math.min(y0, y1) / PX_PER_TILE;
  const by = Math.max(y0, y1) / PX_PER_TILE;
  const core = client.view?.you.coreId ?? 0;
  const out: number[] = [];
  for (const s of client.structures.values()) {
    if (s.owner !== client.me || s.id === core) continue;
    if (s.tx < bx && s.tx + s.w > ax && s.ty < by && s.ty + s.h > ay) out.push(s.id);
  }
  return out;
}

/** An own factory (produces units, has a rally point, §17.4 "long-press a factory"); not the Core (drones). */
export function isOwnProducer(client: GameClient, id: number): boolean {
  const s = client.structures.get(id);
  if (!s || s.owner !== client.me || s.state === 'plan' || s.id === client.view?.you.coreId) return false;
  return hasStructureDef(s.def) && !!structureDef(s.def).produces?.length;
}

/** The selection holds own unit-producing structures: a map tap / RMB sets their rally point. */
export function hasProducerSelection(client: GameClient): boolean {
  for (const id of client.state.selection) if (isOwnProducer(client, id)) return true;
  return false;
}
