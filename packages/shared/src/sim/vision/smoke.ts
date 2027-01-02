// Smoke clouds (§12.3 "Smoke ... blocks line of sight while it lasts"; e.g. Plunder Smoke Bomb, §15.1).
// The clouds themselves are match state (world.losSmoke); the per-tile coverage counts and the
// LOS_SMOKE class bit are derived here and only touch the regions they cover.

import type { World } from '../types';
import { circleSpans, LOS_SMOKE, MAX_RADIUS } from './los';
import { setLosClass, tileAt, type VisionState } from './state';

/** Apply new clouds and drop expired ones; mark the LOS of the covered regions dirty. */
export function syncSmoke(world: World, st: VisionState): void {
  const list = world.losSmoke;
  if (list && list.length) {
    for (let k = 0; k < list.length; k++) {
      const c = list[k];
      if (c.untilTick <= world.tick) {
        list.splice(k--, 1);
        continue;
      }
      if (!st.smokeApplied.has(c.id)) {
        const disc = { tile: tileAt(st, c.x, c.y), r: Math.min(MAX_RADIUS, Math.max(0, c.r)) };
        st.smokeApplied.set(c.id, disc);
        paintSmoke(st, disc.tile, disc.r, 1);
      }
    }
  }
  if (st.smokeApplied.size === 0) return;
  for (const [id, disc] of st.smokeApplied) {
    if (list && list.some((c) => c.id === id)) continue;
    st.smokeApplied.delete(id);
    paintSmoke(st, disc.tile, disc.r, -1);
  }
}

function paintSmoke(st: VisionState, tile: number, r: number, sign: number): void {
  const W = st.W;
  const ox = tile % W;
  const oy = (tile - ox) / W;
  const hw = circleSpans(r);
  let changed = false;
  for (let dy = -r; dy <= r; dy++) {
    const y = oy + dy;
    if (y < 0 || y >= st.H) continue;
    const h = hw[dy + r];
    for (let x = Math.max(0, ox - h); x <= Math.min(W - 1, ox + h); x++) {
      const i = y * W + x;
      const before = st.smoke[i];
      st.smoke[i] = before + sign;
      if ((before === 0) !== (st.smoke[i] === 0)) {
        const c = st.smoke[i] ? st.cls[i] | LOS_SMOKE : st.cls[i] & ~LOS_SMOKE;
        if (setLosClass(st, i, c)) changed = true;
      }
    }
  }
  if (changed) st.fpCache.clear();
}
