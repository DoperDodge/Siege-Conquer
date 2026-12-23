// Battle-royale display rules shared by the world view, the Tactical View and the radar (§6.2, §13.1, §13.2, §13.6,
// §13.7). Pure functions of the view: how bright a Locator ping is and its sonar echo, Deep Scan army pips, which
// Cores are revealed and why, a cache's mini drop, the stage of a surge, Battle Smoke fading, and the colorblind
// pattern markers (§18.9) that stand in for a faction emblem at a ping's centre (D-CLIENT-27).
import { LOCATOR, TICK_MS, TICK_RATE } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import type { PickupView, PrivateState, ViewSnapshot, VoteView } from '@fallpoint/shared/net/index';

export type PingView = PrivateState['pings'][number];

// ------------------------------------------------------------------------------------------ Locator pings (§6.2)
/** Bright for 30 s, then a faint "last ping" outline until that player's next ping. */
export function pingBright(p: PingView, tick: number): boolean {
  return tick - p.tick < LOCATOR.pingBrightSec * TICK_RATE;
}

/** A bright ping's sonar echo: a dotted ring running out to the edge over ECHO_MS, every ECHO_PERIOD_MS. */
export const ECHO_PERIOD_MS = 2400;
export const ECHO_MS = 1200;

/** Echo radius (px) `ageMs` after the ping, out to `r`; −1 between echoes. */
export function echoRadius(ageMs: number, r: number): number {
  if (ageMs < 0 || r <= 2) return -1;
  const t = ageMs % ECHO_PERIOD_MS;
  if (t >= ECHO_MS) return -1;
  return Math.max(2, Math.round((r * t) / ECHO_MS));
}

/** Milliseconds since a ping at render tick `rt`. */
export function pingAgeMs(p: PingView, rt: number): number {
  return (rt - p.tick) * TICK_MS;
}

/** Deep Scan army size (§6.4) as 1–4 pips; 0 without a scan. */
export function armyPips(label: string | undefined): number {
  switch (label) {
    case 'Small':
      return 1;
    case 'Medium':
      return 2;
    case 'Large':
      return 3;
    case 'Huge':
      return 4;
    default:
      return 0;
  }
}

/** Superweapon launch detections are red whoever fired; everything else wears the target's colours. */
export function pingIsThreat(p: PingView): boolean {
  return p.kind === 'superweapon';
}

// ------------------------------------------------------------------------------------------ revealed Cores (§13.1, §13.6)
export type CoreReveal = 'wanted' | 'exposed' | null;

/**
 * Why a player's Core is marked: 'wanted' (a Most Wanted bounty is on them, everyone's target, §13.6) or 'exposed'
 * (Exposure has revealed every Core, §13.1; marked on enemies only), else null.
 */
export function coreReveal(v: ViewSnapshot, owner: number, enemy: boolean): CoreReveal {
  if (owner < 0) return null;
  for (const p of v.players) if (p.id === owner && p.wanted) return 'wanted';
  return v.exposure && enemy ? 'exposed' : null;
}

// ------------------------------------------------------------------------------------------ Orbital Caches (§13.2)
/** The mini drop: a cache pod falls the last MINI_DROP_TICKS before landing, from MINI_DROP_H px up. */
export const MINI_DROP_TICKS = 24;
export const MINI_DROP_H = 96;

/** Still in the sky at render tick `rt` (announced, not landed): the world draws its beacon, not the pod. */
export function cacheInbound(pk: PickupView, rt: number): boolean {
  return pk.kind === 'cache' && pk.landTick > rt;
}

/** Height (px) of a falling cache pod above its spot at render tick `rt`, accelerating; −1 when not falling. */
export function cacheDropHeight(landTick: number, rt: number): number {
  const left = landTick - rt;
  if (left <= 0 || left > MINI_DROP_TICKS) return -1;
  const p = 1 - left / MINI_DROP_TICKS; // 0 when it appears → 1 at touchdown
  return Math.round(MINI_DROP_H * (1 - p * p));
}

// ------------------------------------------------------------------------------------------ Overcharge Surges (docs/IDEAS.md #1)
/** Is the Derrick of a surge about to pay more ('soon') or doing so ('on') at this tick? Null without one. */
export function surgeStage(g: PrivateState['surge'], tick: number): 'soon' | 'on' | null {
  if (!g || tick >= g.until) return null;
  return tick < g.from ? 'soon' : 'on';
}

// ------------------------------------------------------------------------------------------ the Afterlife Vote (docs/IDEAS.md #2)
/** What a vote's landing zones are called, in order. Each name is the key that votes for it, too. */
export const ZONE_NAMES = 'XYZ';

/** Their letters on the radar (3×5). */
export const ZONE_GLYPHS: readonly (readonly string[])[] = [
  ['#.#', '#.#', '.#.', '#.#', '#.#'],
  ['#.#', '#.#', '.#.', '.#.', '.#.'],
  ['###', '..#', '.#.', '#..', '###'],
];

/** The colour of a zone: amber, or yellow while it leads, alone or together with others. */
export function zoneColor(vote: VoteView, zone: number): number {
  const { votes } = vote.zones[zone];
  return votes > 0 && vote.zones.every((z) => z.votes <= votes) ? P.yellow : P.amber;
}

// ------------------------------------------------------------------------------------------ Battle Smoke (§13.7)
/** Smoke markers thin out over their last SMOKE_FADE_TICKS. */
export const SMOKE_FADE_TICKS = 5 * TICK_RATE;

/** 0 = thick, 1 = thinning, 2 = gone. */
export function smokeStage(untilTick: number, tick: number): 0 | 1 | 2 {
  if (tick >= untilTick) return 2;
  return untilTick - tick <= SMOKE_FADE_TICKS ? 1 : 0;
}

// ------------------------------------------------------------------------------------------ pattern markers (§18.9)
/**
 * 5×5 glyphs for the 12 player ramps' pattern markers ('#' = ink in the player's colour). Colour is never the only
 * signal: a ping, a blip key or a scoreboard row can carry the same shape.
 */
export const MARKER_GLYPHS: readonly (readonly string[])[] = [
  ['..#..', '.###.', '#####', '.###.', '..#..'], // 0 diamond
  ['#####', '.....', '#####', '.....', '#####'], // 1 stripes
  ['..#..', '.###.', '##.##', '#...#', '.....'], // 2 chevron
  ['#...#', '.....', '..#..', '.....', '#...#'], // 3 dots
  ['..#..', '..#..', '#####', '..#..', '..#..'], // 4 cross
  ['..#..', '.#.#.', '#...#', '.#.#.', '..#..'], // 5 diamond outline
  ['#####', '#...#', '#...#', '#...#', '#####'], // 6 square outline
  ['..#..', '..#..', '.###.', '.###.', '#####'], // 7 triangle
  ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'], // 8 X
  ['.###.', '#...#', '#...#', '#...#', '.###.'], // 9 ring
  ['#####', '#####', '#####', '#####', '#####'], // 10 block
  ['#.#.#', '.#.#.', '#.#.#', '.#.#.', '#.#.#'], // 11 checker
];

/** "!" for superweapon detections. */
export const THREAT_GLYPH: readonly string[] = ['..#..', '..#..', '..#..', '.....', '..#..'];

/** Lightning for an Overcharge Surge (5×7). */
export const BOLT_GLYPH: readonly string[] = ['...#.', '..##.', '.##..', '#####', '..##.', '.##..', '.#...'];

/** "$" for a Most Wanted bounty (5×7). */
export const BOUNTY_GLYPH: readonly string[] = ['..#..', '.####', '#.#..', '.###.', '..#.#', '####.', '..#..'];

/** Glyph of a ramp's pattern marker (wraps past 12). */
export function markerGlyph(marker: number): readonly string[] {
  const n = MARKER_GLYPHS.length;
  return MARKER_GLYPHS[((marker % n) + n) % n];
}
