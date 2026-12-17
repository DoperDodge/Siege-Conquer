import type { World } from '../types';

/**
 * System 5 (§21.3): path requests, time-sliced (~4 ms/tick budget). Nav grids per movement class
 * (Foot, Wheeled, Tracked, Hover, Burrowed), HPA* clusters (16×16), flow fields for group orders,
 * connected components for instant unreachable checks (§21.6).
 */
export function pathing(_world: World): void {
  // TODO(implement)
}
