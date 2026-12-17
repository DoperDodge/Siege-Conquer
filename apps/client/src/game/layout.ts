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

export interface DeviceInfo {
  /** Primary pointer is coarse (touch-primary device). */
  touchPrimary: boolean;
  /** Short side of the screen in CSS px (orientation-independent). */
  shortSide: number;
}

export function readDeviceInfo(): DeviceInfo {
  if (typeof window === 'undefined') return { touchPrimary: false, shortSide: 1080 };
  const mm = (q: string) => (typeof window.matchMedia === 'function' ? window.matchMedia(q).matches : false);
  const touchPrimary = mm('(pointer: coarse)') || (!mm('(pointer: fine)') && (navigator.maxTouchPoints ?? 0) > 0);
  const sw = window.screen?.width || window.innerWidth;
  const sh = window.screen?.height || window.innerHeight;
  return { touchPrimary, shortSide: Math.min(sw, sh) };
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

/** Default world zoom for a screen: same as the HUD scale, clamped to 1..6. */
export function defaultZoom(physW: number, physH: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, computeHudScale(physW, physH)));
}

/** Integer scale for DOM menus in CSS px (§18.1 "out-of-match menus ... same pixel font"). */
export function menuScale(cssW: number, cssH: number): number {
  return Math.max(2, Math.floor(Math.min(cssW / 480, cssH / 300)));
}

/**
 * Tactical View scale (§18.6: 1 tile = 2–4 screen px): physical px per world px when camera.zoom = 0.
 * Renderer and controller must agree on this.
 */
export function tacticalScale(hudScale: number): number {
  return Math.min(4, Math.max(2, hudScale)) / 16;
}

/** Physical px per world px for a camera zoom (integer 1..6, or Tactical View). */
export function effectiveScale(zoom: number, hudScale: number): number {
  return zoom > 0 ? zoom : tacticalScale(hudScale);
}
