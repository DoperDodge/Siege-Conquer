// Device-independent intents (§17.0). Input adapters (keyboard/mouse, phone touch, tablet touch,
// Pencil, later gamepad) translate raw events into these; gameplay code (game/controller.ts) only
// ever sees intents. The HUD emits intents too (sidebar cameos, command card, phone buttons).
//
// Coordinate conventions (all intents):
//  - world px  = native pixels (16 per tile), floats allowed; convert with Renderer.screenToWorld.
//  - tiles     = integer tile coordinates.
//  - screen px = physical (backing-store) pixels: CSS px × devicePixelRatio.
// Positions in Commands sent to the sim are sub-units (world px × 256); the controller converts.

import type { MaterialId, SidebarTab } from '@fallpoint/shared';
import type { QueueCategory, Stance } from '@fallpoint/shared';
import type { StructureView } from '@fallpoint/shared/net/index';
import type { InputMode } from './state';
import type { Bundle } from './trade';

export type AbilitySlot = 'Q' | 'E' | 'T' | 'Z' | 'X' | 'C';
export type OverlayId = 'grid' | 'tactical' | 'ranges' | 'scoreboard';
export type ControlGroupOp = 'recall' | 'assign' | 'add' | 'center';
export type SpecialSelection = 'commander' | 'army' | 'idle_builders' | 'all';
export type UnitOrderKind = 'stop' | Stance;

export type Intent =
  // ---- selection (§17.1 LMB, §17.3 tap, §17.4 command mode) --------------------------------
  /** Click/tap an entity (id) or empty ground (null = deselect unless `add`). `add` = Shift (toggle membership). */
  | { t: 'Select'; id: number | null; add?: boolean }
  /** Box select in world px (own selectable units). `add` keeps the current selection. */
  | { t: 'BoxSelect'; x0: number; y0: number; x1: number; y1: number; add?: boolean }
  /** Double-click / Ctrl+LMB / double-tap: all own units of that def, on screen or everywhere. */
  | { t: 'SelectType'; id: number; scope: 'screen' | 'all'; add?: boolean }
  /** ` commander · Ctrl+A army · N idle builders · phone "Select All Army". */
  | { t: 'SelectSpecial'; what: SpecialSelection; add?: boolean }
  // ---- orders --------------------------------------------------------------------------------
  /**
   * Smart command at a world point (RMB / tap with a selection): move / attack / capture / harvest /
   * enter / claim depending on what's there. With nothing selected it drives the commander
   * (priority target on enemies, mine on ore, §17.1 last line / §17.4). `target` = picked entity id.
   * Modifiers: queue = Shift (or the phone Queue toggle), attackMove = Ctrl+RMB on ground,
   * forceFire = Ctrl+RMB on ally/structure or Ctrl+Alt+RMB on ground, forceMove = Alt+RMB.
   */
  | { t: 'Command'; x: number; y: number; target?: number; queue?: boolean; attackMove?: boolean; forceFire?: boolean; forceMove?: boolean }
  /** V stop · H hold · deploy · stance changes (applies to the selection). */
  | { t: 'UnitOrder'; order: UnitOrderKind }
  /** Rally point for the selected factories (or `ids`). */
  | { t: 'Rally'; x: number; y: number; target?: number; ids?: number[] }
  | { t: 'SetPrimary'; id: number }
  /** U: loaded transports and garrisoned buildings (ids, or the selection) let their passengers out where they are. */
  | { t: 'Unload'; ids?: number[] }
  /** What these buildings can do themselves (a Capacitor Bank's Discharge, §15.5). */
  | { t: 'StructAbility'; ids: number[] }
  // ---- building (§9.1, §17.1 placement, §17.4 plan-then-confirm) -----------------------------
  /** Pick a sidebar cameo: units → queue `count` (cancel removes), structures → enter placement. */
  | { t: 'Build'; id: string; count?: number; cancel?: boolean }
  /** Quick build (B + letter, or the letter directly in Classic/open tab): the cameo with that hotkey in the current tab. */
  | { t: 'QuickBuild'; letter: string }
  /** Place the current placement def centred at world px (desktop: sends a plan; phone: adds a pending ghost). `keep` = Shift. */
  | { t: 'PlacePlan'; x: number; y: number; keep?: boolean }
  /** Line placement from one world point to another (walls, nodes, drills). */
  | { t: 'PlaceLine'; x0: number; y0: number; x1: number; y1: number; keep?: boolean }
  /** Phone ✓ / ✗: commit or clear pending plans; ShiftPlans drags them by whole tiles. */
  | { t: 'ConfirmPlans' }
  | { t: 'CancelPlans' }
  | { t: 'ShiftPlans'; dx: number; dy: number }
  /** Phone: tap a pending plan to remove it (world px). */
  | { t: 'RemovePlanAt'; x: number; y: number }
  /** R / rotate button: next of the 4 pre-drawn orientations. */
  | { t: 'Rotate'; dir?: 1 | -1 }
  /** Phone diagonal-line toggle (§17.4). */
  | { t: 'ToggleDiagonal' }
  /** Sell / deconstruct structures or plans (ids, or the selection). */
  | { t: 'Sell'; ids?: number[] }
  /** Toggle repair on structures (ids, or the selection). */
  | { t: 'Repair'; ids?: number[]; on?: boolean }
  /** Structure toggles on the eligible ids, or the selection: Coolant (turrets, §8.9), Water Boost (drills, §8.3),
   * power on/off (crafters, §8.5); `on` omitted = turn on unless all of them already are. */
  | { t: 'Config'; key: 'coolant' | 'waterBoost' | 'on'; ids?: number[]; on?: boolean }
  /** Crafter priority (§8.5): 0 Low · 1 Normal · 2 High; omitted = the step after the first one's. */
  | { t: 'Config'; key: 'priority'; ids?: number[]; value?: 0 | 1 | 2 }
  /** Turret targeting priority (§10.2); omitted = the next mode after the first one's. */
  | { t: 'Config'; key: 'targeting'; ids?: number[]; value?: StructureView['targeting'] }
  /** Core tier upgrade ('core' / 'core_cancel') or research on its host structure (Sweep, Detection Suite...). */
  | { t: 'Upgrade'; upgrade: string; id?: number }
  /** The trade window (§8.8): opened, shut or the other way round; with a material or `shop`, open on that desk. */
  | { t: 'Trade'; open?: boolean; material?: MaterialId; shop?: boolean }
  /** Buy or sell this much of the material picked there (what doesn't go through now isn't sent). */
  | { t: 'Exchange'; buy: boolean; bundle: Bundle }
  /** A Black Market's other business (§15.1): buy a piece of contraband, sell the relic in a slot. */
  | { t: 'BuyContraband'; item: string }
  | { t: 'Fence'; slot: 0 | 1 }
  /** Pause/resume building (phone ⏸) or a production category. */
  | { t: 'QueuePause'; cat: QueueCategory | 'plans'; paused: boolean }
  // ---- commander (§7, §17.1, §17.4) -----------------------------------------------------------
  /** Fly vector, each axis −1..1 (WASD, joystick). Follow-camera flight is computed by the controller. */
  | { t: 'FlyVector'; x: number; y: number }
  | { t: 'Boost'; on: boolean }
  /**
   * Q signature · E flare · T payload (commander); Z/X/C abilities of the selected units, or buildings: with x/y they go out where
   * they fit there, else (and always without) the next click or tap is the target (aim mode, D-CLIENT-51). `hold`: a key
   * went down that shows them there (true) until it comes up and they go out (false, D-CLIENT-56). `queue`: behind the
   * orders before it, for units that set themselves up (D-CLIENT-57).
   */
  | { t: 'Ability'; slot: AbilitySlot; x?: number; y?: number; target?: number; hold?: boolean; queue?: boolean }
  /** Phone long-press: manual fire toward a point while held (null releases). */
  | { t: 'ManualFire'; x: number | null; y: number | null }
  /**
   * Use relic 1/2 (§13.3, Y / Shift+Y / relic buttons). Without a target: instant relics fire, point relics enter
   * aim mode (pressing the same slot again fires at the reticle), the Signal Scrambler opens the player picker.
   * With x/y (world px) or a player: fire at it.
   */
  | { t: 'Relic'; slot: 0 | 1; x?: number; y?: number; player?: number }
  /** A piece of contraband in the hold (§15.1): used or aimed just like a relic. */
  | { t: 'Contraband'; item: string; x?: number; y?: number }
  /** Comms Array Sweep (§9.2) / Core Relaunch (§13.8): enter aim mode, or fire at x/y (world px) when given. */
  | { t: 'Sweep'; x?: number; y?: number }
  | { t: 'Relaunch'; x?: number; y?: number }
  /** Touch aim: put the reticle on a world point (world px); the aim strip's USE fires it (game/aim.ts). */
  | { t: 'AimAt'; x: number; y: number }
  /** Fire the aimed power at a world point (mouse click), or at the reticle when x/y are omitted (USE). */
  | { t: 'AimFire'; x?: number; y?: number }
  /** Commander Assist mode (Classic preset/phone force it on). */
  | { t: 'Assist'; on: boolean }
  // ---- modes ----------------------------------------------------------------------------------
  | { t: 'SetMode'; mode: InputMode }
  /** Esc / RMB / two-finger tap: cancel placement → mode → selection; with nothing to cancel opens the menu. */
  | { t: 'Cancel' }
  /** Phone Queue toggle (waypoints without Shift). */
  | { t: 'QueueToggle'; on?: boolean }
  // ---- control groups (§17.1, §17.3 strip) ----------------------------------------------------
  | { t: 'ControlGroup'; index: number; op: ControlGroupOp }
  // ---- camera ---------------------------------------------------------------------------------
  /** Pan by world px (detaches follow). */
  | { t: 'Pan'; dx: number; dy: number }
  /** Centre the camera on a world point (minimap tap, alert jump). */
  | { t: 'PanTo'; x: number; y: number }
  /** Zoom by integer steps (+ = closer) around an optional screen anchor (physical px). Below 1 → Tactical View. */
  | { t: 'Zoom'; delta: number; anchorX?: number; anchorY?: number }
  | { t: 'CameraFollow'; on?: boolean }
  | { t: 'SnapToCommander' }
  | { t: 'JumpAlert' }
  | { t: 'JumpCore' }
  // ---- drop phase (§4.1) ----------------------------------------------------------------------
  /** Orbital View: pin the Core's centre at a world point (snapped to the nearest valid spot, D-CLIENT-26). */
  | { t: 'DropPick'; x: number; y: number }
  /** LOCK IN (Space / button): the pick can't move any more, and locked picks resolve first (§4.3). */
  | { t: 'DropLock' }
  /** RANDOM SPOT (R / button): a uniformly random valid spot. */
  | { t: 'DropRandom' }
  // ---- the end (§3.3) -------------------------------------------------------------------------
  /** Skip the last explosion to the results, put them away to look around the map, or bring them back. */
  | { t: 'PostMatch'; show: 'results' | 'look' }
  // ---- spectating (§13.10) --------------------------------------------------------------------
  /** Out of the match: watch this player, or the next (1) / previous (−1) of those you may watch. */
  | { t: 'Spectate'; player?: number; step?: 1 | -1 }
  /** Out of the match: your vote on where the next cache lands (docs/IDEAS.md #2). The zone you already have: look there. */
  | { t: 'Vote'; zone: number }
  // ---- UI -------------------------------------------------------------------------------------
  | { t: 'ToggleOverlay'; overlay: OverlayId; on?: boolean }
  | { t: 'SidebarTab'; tab: SidebarTab }
  | { t: 'SidebarScroll'; delta: number }
  /** Alt+LMB / minimap long-press (§17.1). */
  | { t: 'Ping'; x: number; y: number }
  | { t: 'Chat'; text: string; team: boolean }
  /** A setting changed on the HUD (MatchScreen saves it). */
  | { t: 'Setting'; key: 'autoBuy'; value: boolean }
  /** Open the chat input (Enter / Shift+Enter). */
  | { t: 'OpenChat'; team: boolean }
  | { t: 'Menu'; open?: boolean }
  // ---- local skirmish / sandbox ---------------------------------------------------------------
  | { t: 'Pause'; paused?: boolean }
  | { t: 'Speed'; speed: 1 | 2 | 4 }
  | { t: 'Surrender' };

export type IntentType = Intent['t'];
export type IntentOf<K extends IntentType> = Extract<Intent, { t: K }>;
export type IntentHandler = (intent: Intent) => void;

/** Synchronous intent bus. Subscribers run in subscription order; a throwing subscriber doesn't block the rest. */
export class IntentBus {
  private subs: IntentHandler[] = [];
  /** Optional tap for debugging/replays/tests. */
  history: Intent[] | null = null;

  emit(intent: Intent): void {
    if (this.history) this.history.push(intent);
    for (const fn of this.subs.slice()) {
      try {
        fn(intent);
      } catch (e) {
        console.error('[intent]', intent.t, e);
      }
    }
  }

  subscribe(fn: IntentHandler): () => void {
    this.subs.push(fn);
    return () => {
      const i = this.subs.indexOf(fn);
      if (i >= 0) this.subs.splice(i, 1);
    };
  }

  on<K extends IntentType>(type: K, fn: (intent: IntentOf<K>) => void): () => void {
    return this.subscribe((i) => {
      if (i.t === type) fn(i as IntentOf<K>);
    });
  }

  clear(): void {
    this.subs.length = 0;
  }
}
