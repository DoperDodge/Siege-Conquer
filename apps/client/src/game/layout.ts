// Layout detection (§17.0) and integer UI scales (§18.1). Pure functions: tests pass explicit inputs.
import type { Layout, Settings } from './settings';

/** Reference HUD canvas (§18.1): hudScale = max(1, floor(min(w / 640, h / 360))). */
export const HUD_REF_W = 640;
export const HUD_REF_H = 360;
/** World zoom: integer native→physical pixel scale 1..6; 0 = Tactical View (§18.1, §18.6). */
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 6;
export const ZOOM_TACTICAL = 0;
/** Phone vs tablet split (§17.0): short side < 600 CSS px. */
export const PHONE_SHORT_SIDE = 600;

/** Strips along the four edges of a screen. */
export interface Insets {
  l: number;
  t: number;
  r: number;
  b: number;
}
export const NO_INSETS: Readonly<Insets> = { l: 0, t: 0, r: 0, b: 0 };

export interface DeviceInfo {
  /** Primary pointer is coarse (touch-primary device). */
  touchPrimary: boolean;
  /** Short side in CSS px (orientation-independent): the screen's, or the width of a narrower window (deviceInfo). */
  shortSide: number;
}

/**
 * A tablet that shares its screen with another app can leave the game a window as narrow as a phone: then that counts
 * (D-CLIENT-50). The window's height doesn't: an on-screen keyboard takes some of it.
 */
export function deviceInfo(touchPrimary: boolean, screenW: number, screenH: number, windowW: number): DeviceInfo {
  return { touchPrimary, shortSide: Math.min(screenW, screenH, windowW) };
}

export function readDeviceInfo(): DeviceInfo {
  if (typeof window === 'undefined') return { touchPrimary: false, shortSide: 1080 };
  const mm = (q: string) => (typeof window.matchMedia === 'function' ? window.matchMedia(q).matches : false);
  const touchPrimary = mm('(pointer: coarse)') || (!mm('(pointer: fine)') && (navigator.maxTouchPoints ?? 0) > 0);
  const sw = window.screen?.width || window.innerWidth;
  const sh = window.screen?.height || window.innerHeight;
  return deviceInfo(touchPrimary, sw, sh, document.documentElement?.clientWidth || window.innerWidth);
}

/** §17.0: phone = touch-primary with short side < 600 CSS px; tablet = touch-primary otherwise; else desktop. */
export function detectLayout(d: DeviceInfo): Layout {
  if (!d.touchPrimary) return 'desktop';
  return d.shortSide < PHONE_SHORT_SIDE ? 'phone' : 'tablet';
}

export function resolveLayout(settings: Settings, d: DeviceInfo = readDeviceInfo()): Layout {
  return settings.layout === 'auto' ? detectLayout(d) : settings.layout;
}

/** §18.1 formula on physical pixels, plus the Settings step (never below 1). */
export function computeHudScale(physW: number, physH: number, step = 0): number {
  const base = Math.max(1, Math.floor(Math.min(physW / HUD_REF_W, physH / HUD_REF_H)));
  return Math.max(1, base + step);
}

/**
 * Phones (D-CLIENT-25): about 1.7 CSS px per HUD px, i.e. 5 on a 3× screen and 3 on a 2× one. §18.1's formula on
 * physical pixels gives 1 on a portrait phone (a 5×7 glyph 2 CSS px tall) and 1 CSS px per HUD px in landscape, far too
 * small to read or tap. The canvas keeps a short side of at least PHONE_MIN_SHORT HUD px so the phone layout fits: what
 * an iPhone lying down in Safari has above its home indicator.
 */
export const PHONE_CSS_PER_HUD_PX = 1.7;
export const PHONE_MIN_SHORT = 197;

export function phoneHudScale(physW: number, physH: number, dpr: number, step = 0): number {
  const short = Math.min(physW, physH);
  let s = Math.max(1, Math.round((dpr > 0 ? dpr : 1) * PHONE_CSS_PER_HUD_PX) + step);
  while (s > 1 && short / s < PHONE_MIN_SHORT) s--;
  return s;
}

/**
 * Tablets (D-CLIENT-50): §18.1's scale, which is about 1.5 CSS px per HUD px on an iPad lying down, but upright not less
 * than that. There the formula asks for 640 HUD px across and gives a third less (text 7 CSS px high). The HUD of a
 * tablet fits on a short side of TABLET_MIN_SHORT, so it gets as big as that allows.
 */
export const TABLET_CSS_PER_HUD_PX = 1.5;
export const TABLET_MIN_SHORT = 490;

export function tabletHudScale(physW: number, physH: number, dpr: number, step = 0): number {
  const fits = Math.floor(Math.min(physW, physH) / TABLET_MIN_SHORT);
  const base = Math.max(computeHudScale(physW, physH), Math.min(fits, Math.round((dpr > 0 ? dpr : 1) * TABLET_CSS_PER_HUD_PX)));
  // A step up stops where the HUD no longer fits (or where §18.1's own would).
  return Math.max(1, Math.min(base + step, Math.max(base, fits, computeHudScale(physW, physH, step))));
}

/** The HUD scale for a layout: phones and tablets go by the device pixel ratio too, desktops by §18.1 alone. */
export function hudScaleFor(layout: Layout, physW: number, physH: number, dpr: number, step = 0): number {
  if (layout === 'phone') return phoneHudScale(physW, physH, dpr, step);
  return layout === 'tablet' ? tabletHudScale(physW, physH, dpr, step) : computeHudScale(physW, physH, step);
}

/** The part of a screen between the strips the HUD keeps clear: the HUD scale and the default zoom go by it. */
export function usableSize(s: { w: number; h: number; safe: Insets }): { w: number; h: number } {
  return { w: Math.max(1, s.w - s.safe.l - s.safe.r), h: Math.max(1, s.h - s.safe.t - s.safe.b) };
}

/** The HUD scale of a screen, with the Settings step. */
export function screenHudScale(layout: Layout, s: { w: number; h: number; dpr: number; safe: Insets }, step = 0): number {
  const u = usableSize(s);
  return hudScaleFor(layout, u.w, u.h, s.dpr, step);
}

/**
 * Default world zoom for a screen: the HUD scale, clamped to 1..6; on phones one step below their HUD scale (4 on a 3×
 * screen: a tile is 21 CSS px, about 18 tiles across a portrait phone).
 */
export function defaultZoom(physW: number, physH: number, layout: Layout = 'desktop', dpr = 1): number {
  const s = hudScaleFor(layout, physW, physH, dpr) - (layout === 'phone' ? 1 : 0);
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, s));
}

/** Integer scale for DOM menus in CSS px (§18.1 "out-of-match menus ... same pixel font"). */
export function menuScale(cssW: number, cssH: number): number {
  return Math.max(2, Math.floor(Math.min(cssW / 480, cssH / 300)));
}

/** Screen px per tile (§18.6: 2–4) in the Tactical View of a map that is too big to show whole (hud/layout.ts mapView). */
export function tacticalTilePx(hudScale: number): number {
  return Math.min(4, Math.max(2, Math.round(hudScale)));
}

/**
 * Screen px per px of a Tactical View blip (render/tactical.ts BLIP_ART) at `k` screen px per tile: as many as the device
 * has per CSS px (1..3), and more where a map that fits the screen is drawn bigger (D-CLIENT-46).
 */
export function blipScale(dpr: number, k: number): number {
  return Math.max(1, Math.min(3, Math.round(dpr || 1)), Math.round(k / 3));
}

/** Physical px per world px for a camera zoom (integer 1..6, or Tactical View; `tacticalPx` > 0 = its tile size). */
export function effectiveScale(zoom: number, hudScale: number, tacticalPx = 0): number {
  return zoom > 0 ? zoom : (tacticalPx > 0 ? tacticalPx : tacticalTilePx(hudScale)) / 16;
}
