// View geometry: camera → native render target → screen (§19.1 rule 3, §21.7 step 8, §18.6). Pure math, no Pixi.
//
// Pixel zoom (camera.zoom 1..6 = s): the world is drawn into a native-resolution target whose texel (0, 0) is
// world px (viewX, viewY); the target is shown on screen scaled by the integer s with its top-left at screen
// (offX, offY) (integers, −s < off ≤ 0). The camera is rounded to whole native pixels, so every native pixel is an
// exact s×s block of physical pixels and the block grid never moves by a fraction.
//
// Tactical View (zoom 0): 1 tile = k screen px (k = 2..4, layout.tacticalScale); drawn straight at screen
// resolution with the camera rounded to whole screen px, so every tile is an exact k×k block.
//
// The camera's point lands on the screen's centre unless the caller names another whole screen px (the HUD's focus:
// the middle of the map no panel covers, D-CLIENT-34).
//
// screenToWorld / worldToScreen are exact inverses of what is drawn: world px wx lands on screen px
// originX + wx × scale, where originX is an integer and scale = s (pixel zoom) or k / 16 (Tactical View).
import { tacticalScale } from '../game/layout';

/** World px per tile (§19.1 rule 1). */
export const TILE_PX = 16;

export interface ViewGeom {
  /** True in Tactical View (zoom 0). */
  tactical: boolean;
  /** Pixel zoom: physical px per native px (1..6). Tactical: screen px per tile (2..4). Always an integer. */
  scale: number;
  /** Physical screen px per world px (= scale, or scale / 16 in Tactical View); the contract's nativeSize().scale. */
  pxPerWorld: number;
  screenW: number;
  screenH: number;
  /** Screen px (integer) where world px 0 would be drawn. */
  originX: number;
  originY: number;
  /** Pixel zoom: world px of the render target's top-left texel. Tactical: first visible tile. */
  viewX: number;
  viewY: number;
  /** Pixel zoom: render target size in native px (constant for a screen size + zoom). Tactical: tiles spanned. */
  rtW: number;
  rtH: number;
  /** Screen px of the render target's top-left (pixel zoom; integers, −scale < off ≤ 0). */
  offX: number;
  offY: number;
}

export function createViewGeom(): ViewGeom {
  return { tactical: false, scale: 1, pxPerWorld: 1, screenW: 1, screenH: 1, originX: 0, originY: 0, viewX: 0, viewY: 0, rtW: 3, rtH: 3, offX: 0, offY: 0 };
}

/** Screen px per tile in Tactical View for a HUD scale (2..4, an integer; matches layout.tacticalScale). */
export function tacticalTilePx(hudScale: number): number {
  return Math.round(tacticalScale(hudScale) * TILE_PX);
}

/** Native target size for a screen and pixel zoom: ceil(screen / s) + 2 (one spare texel on each side). */
export function targetSize(screenW: number, screenH: number, s: number): { w: number; h: number } {
  return { w: Math.ceil(screenW / s) + 2, h: Math.ceil(screenH / s) + 2 };
}

/**
 * Fill `g` for a screen size (physical px), camera (world px) and zoom (1..6, 0 = Tactical View). `tacticalPx` > 0
 * sets the Tactical View tile size instead of the HUD scale (the Orbital View's fit-to-screen, §4.1). `at` = the whole
 * screen px the camera's point shows at (null: the screen's centre).
 */
export function computeView(g: ViewGeom, screenW: number, screenH: number, camX: number, camY: number, zoom: number, hudScale: number, tacticalPx = 0, at: { x: number; y: number } | null = null): ViewGeom {
  const W = Math.max(1, Math.floor(screenW));
  const H = Math.max(1, Math.floor(screenH));
  const atX = at ? Math.round(at.x) : Math.floor(W / 2);
  const atY = at ? Math.round(at.y) : Math.floor(H / 2);
  g.screenW = W;
  g.screenH = H;
  if (zoom > 0) {
    const s = Math.max(1, Math.min(6, Math.round(zoom)));
    g.tactical = false;
    g.scale = s;
    g.pxPerWorld = s;
    // Camera rounded to whole native pixels (§19.1 rule 3).
    g.originX = atX - Math.round(camX) * s;
    g.originY = atY - Math.round(camY) * s;
    g.viewX = Math.floor(-g.originX / s);
    g.viewY = Math.floor(-g.originY / s);
    g.offX = g.originX + g.viewX * s;
    g.offY = g.originY + g.viewY * s;
    const t = targetSize(W, H, s);
    g.rtW = t.w;
    g.rtH = t.h;
  } else {
    const k = tacticalPx > 0 ? Math.round(tacticalPx) : tacticalTilePx(hudScale);
    g.tactical = true;
    g.scale = k;
    g.pxPerWorld = k / TILE_PX;
    // Camera rounded to whole screen pixels: tile tx starts at originX + tx·k (an integer for any k).
    g.originX = atX - Math.round((camX * k) / TILE_PX);
    g.originY = atY - Math.round((camY * k) / TILE_PX);
    g.viewX = Math.floor(-g.originX / k);
    g.viewY = Math.floor(-g.originY / k);
    g.offX = g.originX + g.viewX * k;
    g.offY = g.originY + g.viewY * k;
    g.rtW = Math.ceil(W / k) + 2;
    g.rtH = Math.ceil(H / k) + 2;
  }
  return g;
}

/** Screen px (physical, may be fractional) → world px (float). */
export function screenToWorld(g: ViewGeom, sx: number, sy: number, out: { x: number; y: number } = { x: 0, y: 0 }): { x: number; y: number } {
  out.x = (sx - g.originX) / g.pxPerWorld;
  out.y = (sy - g.originY) / g.pxPerWorld;
  return out;
}

/** World px → screen px (physical). Whole world px map to whole screen px in pixel zoom. */
export function worldToScreen(g: ViewGeom, wx: number, wy: number, out: { x: number; y: number } = { x: 0, y: 0 }): { x: number; y: number } {
  out.x = g.originX + wx * g.pxPerWorld;
  out.y = g.originY + wy * g.pxPerWorld;
  return out;
}

/**
 * The contract's nativeSize(): world px visible on screen and physical px per world px. Pixel zoom: ceil(screen / s)
 * native px at the integer scale s (the render target adds a spare texel on each side). Tactical View: the world px
 * spanned by the screen at k / 16 px per world px.
 */
export function nativeSizeOf(g: ViewGeom, out: { w: number; h: number; scale: number } = { w: 0, h: 0, scale: 1 }): { w: number; h: number; scale: number } {
  out.w = Math.ceil(g.screenW / g.pxPerWorld);
  out.h = Math.ceil(g.screenH / g.pxPerWorld);
  out.scale = g.pxPerWorld;
  return out;
}

/** Visible world rectangle (world px, inclusive-exclusive) for culling, grown by `margin` world px. */
export function visibleWorldRect(g: ViewGeom, margin: number, out: { x0: number; y0: number; x1: number; y1: number }): { x0: number; y0: number; x1: number; y1: number } {
  if (g.tactical) {
    out.x0 = (-g.originX) / g.pxPerWorld - margin;
    out.y0 = (-g.originY) / g.pxPerWorld - margin;
    out.x1 = (g.screenW - g.originX) / g.pxPerWorld + margin;
    out.y1 = (g.screenH - g.originY) / g.pxPerWorld + margin;
  } else {
    out.x0 = g.viewX - margin;
    out.y0 = g.viewY - margin;
    out.x1 = g.viewX + g.rtW + margin;
    out.y1 = g.viewY + g.rtH + margin;
  }
  return out;
}
