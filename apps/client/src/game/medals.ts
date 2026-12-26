// Medals on screen (docs/IDEAS.md #3, D-CLIENT-44): one after the other in the banners' place, and never over a banner.
// hud/feed.ts draws the one whose turn it is.
import type { ClientState, MedalEntry } from './state';

export const MEDAL_MS = 2600;
/** While more are waiting. */
export const MEDAL_QUICK_MS = 1500;

/** Once a frame: whose turn is it? A medal that a banner interrupts starts over afterwards. */
export function medalTurn(st: Pick<ClientState, 'medals' | 'banners'>, now: number): void {
  const q = st.medals;
  if (!q.length) return;
  if (st.banners.length) {
    q[0].since = -1;
    return;
  }
  if (q[0].since >= 0 && now - q[0].since >= (q.length > 1 ? MEDAL_QUICK_MS : MEDAL_MS)) q.shift();
  if (q.length && q[0].since < 0) q[0].since = now;
}

/** The one on screen now. */
export function medalShown(st: Pick<ClientState, 'medals'>): MedalEntry | null {
  return st.medals.length && st.medals[0].since >= 0 ? st.medals[0] : null;
}
