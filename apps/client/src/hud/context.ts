// Shared context handed to every HUD component: the GameClient + ClientState, the hit-region registry,
// pointer hover/press state, the three draw layers (base panels → popups → overlay: tooltip, info card,
// joystick), the intent emitter (all gameplay goes through client.intents, §17.0 / controller.ts) and
// small lookups (team ramps, player names, def names) used across components.
import { hasStructureDef, hasUnitDef, structureDef, unitDef } from '@fallpoint/shared';
import type { RampDef } from '@fallpoint/shared/data/palette';
import type { Container } from 'pixi.js';
import { rampOf } from '../assets/art';
import type { GameClient } from '../game/client';
import type { Intent } from '../game/intents';
import { effectiveScale } from '../game/layout';
import { cameraAnchor, type ClientState } from '../game/state';
import type { HudCanvas } from './layout';
import type { RegionSet } from './regions';
import { Button, type ButtonOptions, type UiPointerState } from './widgets';

export interface HudLayers {
  /** Panels and buttons. */
  base: Container;
  /** Popups over the panels (materials list, scoreboard, relic picker, full map). */
  popup: Container;
  /** Tooltip, info card, joystick. */
  overlay: Container;
}

export class HudCtx {
  /** Every button created through `button()`, synced once per frame. */
  readonly buttons: Button[] = [];
  /** Current HUD canvas (set on every layout). */
  geom: HudCanvas = { W: 640, H: 360, ox: 0, oy: 0, scale: 1 };
  /** Mouse/pen position in HUD px (NaN when not hovering), mirrored from the pointer router each frame. */
  readonly hover = { x: NaN, y: NaN };

  constructor(
    readonly client: GameClient,
    readonly regions: RegionSet,
    readonly ui: UiPointerState,
    readonly layers: HudLayers,
  ) {}

  get st(): ClientState {
    return this.client.state;
  }

  emit(i: Intent): void {
    this.client.intents.emit(i);
  }

  /** Create a button, add it to `parent` and register it for style sync. */
  button(parent: Container, o: ButtonOptions): Button {
    const b = new Button(this.regions, o);
    parent.addChild(b.view);
    this.buttons.push(b);
    return b;
  }

  /** HUD px → physical screen px (info card anchors are stored in screen px, state.ts). */
  toScreen(hx: number, hy: number): { sx: number; sy: number } {
    const g = this.geom;
    return { sx: Math.round(g.ox + hx * g.scale), sy: Math.round(g.oy + hy * g.scale) };
  }

  /**
   * HUD px → world px, mirroring Renderer.screenToWorld (the camera's point + offset / effective scale).
   * The HUD factory doesn't receive the renderer (contracts.ts), so this duplicates its convention;
   * null in Tactical View, where the far zoom maps differently.
   */
  hudToWorld(hx: number, hy: number): { x: number; y: number } | null {
    const st = this.st;
    if (st.camera.zoom <= 0) return null;
    const p = this.toScreen(hx, hy);
    const s = effectiveScale(st.camera.zoom, st.hudScale, st.camera.tacticalPx);
    const at = cameraAnchor(st);
    return { x: st.camera.x + (p.sx - at.x) / s, y: st.camera.y + (p.sy - at.y) / s };
  }

  /** HUD px per world px at the current zoom; 0 in Tactical View. */
  worldScale(): number {
    const st = this.st;
    return st.camera.zoom <= 0 ? 0 : effectiveScale(st.camera.zoom, st.hudScale, st.camera.tacticalPx) / this.geom.scale;
  }

  /** World px → HUD px (the inverse of hudToWorld), into `out`; null in Tactical View. */
  worldToHud(wx: number, wy: number, out: { x: number; y: number } = { x: 0, y: 0 }): { x: number; y: number } | null {
    const k = this.worldScale();
    if (!k) return null;
    const st = this.st;
    const g = this.geom;
    const at = cameraAnchor(st);
    out.x = (at.x - g.ox) / g.scale + (wx - st.camera.x) * k;
    out.y = (at.y - g.oy) / g.scale + (wy - st.camera.y) * k;
    return out;
  }

  /** Show the long-press info card for a buildable def at a HUD point (§17.3 "long-press = info"). */
  infoCardForDef(defId: string, hx: number, hy: number): void {
    const p = this.toScreen(hx, hy);
    this.st.infoCard = { defId, sx: p.sx, sy: p.sy };
  }

  /** Team ramp of a player (neutral for −1 / unknown). */
  rampOf(pid: number): RampDef {
    return rampOf(pid >= 0 ? this.client.player(pid)?.color : -1);
  }

  myRamp(): RampDef {
    return this.rampOf(this.client.me);
  }

  /** Player name in capitals for the pixel font ("NEUTRAL" for −1). */
  nameOf(pid: number): string {
    if (pid < 0) return 'NEUTRAL';
    return (this.client.player(pid)?.name ?? `P${pid + 1}`).toUpperCase();
  }

  /** A team colour index that reads on dark panels: the ramp's lightest shade. */
  teamInk(pid: number): number {
    return this.rampOf(pid).indices[3];
  }
}

/** Display name of a unit/structure def. */
export function defName(id: string): string {
  if (hasUnitDef(id)) return unitDef(id).name;
  if (hasStructureDef(id)) return structureDef(id).name;
  if (id === 'core') return 'Core';
  return id.replace(/_/g, ' ');
}

/** One-line description of a def (tooltips / info card). */
export function defDesc(id: string): string {
  if (hasUnitDef(id)) return unitDef(id).desc ?? '';
  if (hasStructureDef(id)) return structureDef(id).desc ?? '';
  return '';
}
