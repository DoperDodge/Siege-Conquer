// Pathfinding engine tunables (§21.6). These are implementation details of the nav engine (cluster size,
// search budgets, cost scale), not balance numbers; gameplay numbers live in data/constants.ts (MOVEMENT).

/** HPA* cluster edge in tiles (§21.6: 16×16-tile clusters). */
export const CLUSTER = 16;
export const CLUSTER_SHIFT = 4;
/** Max abstract (entrance) nodes per cluster: ≤ 8 transitions per border × 4 borders. */
export const MAX_NODES = 32;
/** Abstract node id = cluster << NODE_SHIFT | k (MAX_NODES = 2^NODE_SHIFT). */
export const NODE_SHIFT = 5;
export const NODE_MASK = MAX_NODES - 1;
/** Border runs at least this long get two transitions (at both ends), shorter runs one in the middle. */
export const ENTRANCE_SPLIT = 6;

/** Step cost of an orthogonal move = COST_BASE / speedPct (grass 100% → 100). */
export const COST_BASE = 10000;
/** The same for one tile of open ground (grass). */
export const COST_PER_TILE = 100;
/** Diagonal multiplier √2 ≈ 181/128. */
export const DIAG_NUM = 181;
export const DIAG_DEN = 128;
/** Heuristic weight per tile (grass cost; slightly inadmissible on roads, much faster everywhere else). */
export const H_SCALE = 100;
export const INF = 0x3fffffff;

/** Goals within this Chebyshev distance (tiles) use one bounded A* instead of HPA*. */
export const NEAR_DIRECT = 24;
/** Margin (tiles) around the start/goal bounding box for direct A*. */
export const DIRECT_MARGIN = 12;
/** Node-expansion cap for one direct A*. */
export const DIRECT_CAP = 8000;
/** Expansion cap for each of the two searches for what to break where there is no way (about 1.5 ms). */
export const THROUGH_CAP = 8000;
/** The way round (tiles) each closed tile is worth at most in the second one. */
export const THROUGH_MAX_TOLL = 8;
/** Expansion cap for a full-map A* (wall-crusher paths, partial fallbacks). */
export const FULL_CAP = 60000;

/**
 * Node expansions served per tick (time slicing without a wall clock, §21.4 "pathfinding 4 ms"):
 * measured ≈ 5,500 expansions/ms on the dev container → 20,000 ≈ 3.6 ms.
 */
export const PATH_BUDGET = 20000;
/** Pending requests sharing (goal cluster, move class, team) that switch to a shared flow field. */
export const FLOW_MIN_GROUP = 6;
/** Flow-field LRU capacity per world. */
export const FLOW_CACHE = 24;
/** A flow field built on an older graph is rebuilt once it is at least this old (ticks). */
export const FLOW_REFRESH_TICKS = 40;
/** Closed goals remembered per world. */
export const ENDS_CACHE = 64;
/**
 * How long (ticks) one stays in use at least, even if something on the map has changed: a tick per so many expansions
 * it took to find out, but no less than the first number.
 */
export const ENDS_MIN_TICKS = 10;
export const ENDS_WORK_PER_TICK = 1000;
/** Keep at least this many refined tiles ahead of a unit following an HPA* path. */
export const REFINE_AHEAD = 24;
/** Path waypoints checked for straight-line skipping each time a unit advances. */
export const SKIP_LOOKAHEAD = 8;
/** Ground classes whose nav graphs are pre-built in the background from the first tick (others on demand). */
export const WARM_MOVES = ['foot', 'wheeled', 'tracked'] as const;
/** Max spiral radius (tiles) for nearest-passable searches. */
export const NEAREST_MAX_R = 48;
/** Abstract-node expansion cap for one HPA* search. */
export const ABS_CAP = 40000;
/** Budget units charged per abstract-node expansion (≈ its edge count relative to a tile expansion). */
export const ABS_EXPANSION_COST = 2;
/** Path-budget debt carried into the next tick is capped at this many budgets. */
export const MAX_DEBT_BUDGETS = 2;
/** Expansion cap for refining one abstract segment (one or two clusters). */
export const REFINE_CAP = 3000;
/** Flow-field steering looks this many descent steps ahead (then smooths with a line test). */
export const FLOW_LOOKAHEAD = 6;
/** Progress checkpoint period (ticks): no 1/2-tile progress toward the goal in this window = stuck. */
export const PROGRESS_TICKS = 40;
/** Distance (tiles) under which a stuck unit blocked by friendly units counts as arrived (crowd at goal). */
export const CROWD_ARRIVE_TILES = 6;
