// What part of the world the camera shows (docs/DECISIONS.md D-CLIENT-34), and what a pixel zoom would show while the
// Tactical View is open: the frame on it (D-CLIENT-46).
import { mapViewWidth } from '../hud/layout';
import { ZOOM_MIN, effectiveScale } from './layout';
import { cameraAnchor, lookOnly, screenCentre, type ClientState } from './state';

/** World px. */
export interface WorldRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Right end of the game view in screen px: the sidebar has the rest, while there is one. */
export function viewRight(st: ClientState): number {
  return lookOnly(st) ? st.screen.w : mapViewWidth(st.screen.w, st.hudScale, st.layout, st.screen.safe);
}

/** On screen now. */
export function screenFrame(st: ClientState): WorldRect {
  return around(st, cameraAnchor(st), effectiveScale(st.camera.zoom, st.hudScale, st.camera.tacticalPx));
}

/** On screen at the pixel zoom the Tactical View goes back to. */
export function pixelFrame(st: ClientState): WorldRect {
  return around(st, st.focus ?? screenCentre(st.screen), Math.max(ZOOM_MIN, st.camera.lastZoom));
}

/** At `s` screen px per world px, with the camera's point at screen px `at`. */
function around(st: ClientState, at: { x: number; y: number }, s: number): WorldRect {
  const { x, y } = st.camera;
  return { x0: x - at.x / s, y0: y - at.y / s, x1: x + (viewRight(st) - at.x) / s, y1: y + (st.screen.h - at.y) / s };
}
