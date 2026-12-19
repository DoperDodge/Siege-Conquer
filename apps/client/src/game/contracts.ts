// Factory contracts between the match loop (match.ts) and the renderer / HUD / input modules.
// render/index.ts, hud/index.ts and input/index.ts must export factories with exactly these
// signatures; their internals are free to change.
//
// Coordinate spaces:
//  - screen px: physical backing-store pixels of the canvas (CSS px × devicePixelRatio), origin top-left.
//  - world px:  native art pixels (16 per tile), origin at the map's top-left.
//  - tiles:     world px / 16.
//
// Frame order (match.ts): client.beginFrame(now) → input.update(dt) → controller.update(now, dt)
//   → renderer.update(now) → hud.update(now) → app.render(). renderer/hud only update display
//   objects; the loop renders the stage once. Resize: renderer.resize(w, h) then hud.resize(w, h)
//   with the physical canvas size (both integers).
import type { Application } from 'pixi.js';
import type { GameClient } from './client';

export interface Renderer {
  /** Update the world display for this frame (interpolated positions via client.interpolatedPos). */
  update(nowMs: number): void;
  /** Canvas backing store changed size (physical px). */
  resize(w: number, h: number): void;
  /** Screen px (physical) → world px (float). Honors camera.zoom, incl. Tactical View (zoom 0). */
  screenToWorld(sx: number, sy: number): { x: number; y: number };
  /** World px → screen px (physical). */
  worldToScreen(wx: number, wy: number): { x: number; y: number };
  /**
   * Native render target size (world px visible) and the integer upscale to physical px
   * (§19.1 rule 3). In Tactical View `scale` is the screen px per tile / 16 (may be < 1).
   */
  nativeSize(): { w: number; h: number; scale: number };
  destroy(): void;
}

export interface Hud {
  update(nowMs: number): void;
  resize(w: number, h: number): void;
  /** True if the HUD consumes the pointer at this screen point (physical px). */
  hitTest(sx: number, sy: number): boolean;
  destroy(): void;
}

export interface InputSystem {
  /** Poll held keys/gestures, emit continuous intents (pan, fly), update client.state.hover. */
  update(dtMs: number): void;
  destroy(): void;
}

export type CreateRenderer = (app: Application, client: GameClient) => Renderer;
export type CreateHud = (app: Application, client: GameClient) => Hud;
export type CreateInput = (canvas: HTMLCanvasElement, client: GameClient, renderer: Renderer, hud: Hud) => InputSystem;
