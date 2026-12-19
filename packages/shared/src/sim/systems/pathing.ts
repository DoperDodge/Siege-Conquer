import { servePaths } from '../nav/planner';
import type { World } from '../types';

/**
 * System 5 (§21.3): path requests, time-sliced (~4 ms/tick budget, measured in node expansions — no wall
 * clock). Nav grids per movement class (Foot, Wheeled, Tracked, Hover, Burrowed), HPA* clusters (16×16),
 * flow fields for group orders, connected components for instant unreachable checks (§21.6).
 * Implementation: sim/nav/* (planner.ts serves the FIFO).
 */
export function pathing(world: World): void {
  servePaths(world);
}
