// Staying in the match when the base is lost (§24 "Royale": Relaunch decisions, Exile).
//   Exile  — without a Core the commander flies to a Derelict Core that may still be there, around the anti-air it knows
//            of, and sits on it until the new Core is up (§13.5).
//   Escape — with raiders at the gates that nobody there can stop, the Core itself leaves while it still stands (§13.8).
// Nothing here looks past the fog: sites are the public ones of the map until the team has seen that one is gone.
import { AI } from '../data/ai';
import { EXILE } from '../data/constants';
import { structureDef, unitDef } from '../data/registry';
import { isqrt, SUB_PER_TILE, TICK_RATE } from '../math/fixed';
import type { Unit, World } from '../sim/types';
import type { Sight } from './army';
import type { Pt, Site } from './errands';
import type { Circle } from './intel';

const S = SUB_PER_TILE;
const T = TICK_RATE;

const dist2 = (a: Pt, b: Pt): number => (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y);

// ------------------------------------------------------------------------------------------ Exile (§13.5)
/** The ground covered by everything the bot knows of that could shoot its commander down. */
export function antiAir(structs: readonly (Pt & { def: string })[], units: Iterable<Sight>): Circle[] {
  const out: Circle[] = [];
  for (const s of structs) {
    const w = structureDef(s.def).turret;
    if (w?.targetsAir) out.push({ x: s.x, y: s.y, r: (w.range + AI.exile.clearTiles) * S });
  }
  for (const u of units) {
    let range = 0;
    for (const w of unitDef(u.def).weapons) if (w.targetsAir) range = Math.max(range, w.range);
    if (range) out.push({ x: u.x, y: u.y, r: (range + AI.exile.clearTiles) * S });
  }
  return out;
}

/** The Derelict Core to go for, with `ticks` left: the nearest without guns around it, one it can't reach in time last. */
export function refuge(u: Pt & { speed: number }, sites: readonly Site[], danger: readonly Circle[], ticks: number): Site | null {
  let best: Site | null = null;
  let bs = Infinity;
  for (const s of sites) {
    if (s.type !== 'derelict_core') continue;
    const flight = Math.floor(isqrt(dist2(u, s)) / Math.max(1, u.speed));
    let score = flight;
    if (danger.some((c) => dist2(c, s) < c.r * c.r)) score += AI.exile.guardedSec * T;
    if (flight + EXILE.channelSec * T > ticks) score += EXILE.durationSec * 10 * T;
    if (score < bs) {
      bs = score;
      best = s;
    }
  }
  return best;
}

/**
 * Where to steer to get to a point without flying over the guns on the way: past the first ones, on the side that is
 * the shorter way around. Guns around the commander itself or around the goal can't be avoided.
 */
export function wayAround(world: World, at: Pt, to: Pt, danger: readonly Circle[]): Pt {
  const dx = to.x - at.x;
  const dy = to.y - at.y;
  const len = isqrt(dx * dx + dy * dy);
  if (!len) return to;
  let first: Circle | null = null;
  let near = len;
  let side = 0;
  for (const c of danger) {
    if (dist2(c, at) <= c.r * c.r || dist2(c, to) <= c.r * c.r) continue;
    const along = Math.trunc(((c.x - at.x) * dx + (c.y - at.y) * dy) / len);
    const off = Math.trunc(((c.x - at.x) * dy - (c.y - at.y) * dx) / len);
    if (along <= 0 || along >= near || Math.abs(off) >= c.r) continue;
    near = along;
    first = c;
    side = off > 0 ? -1 : 1;
  }
  if (!first) return to;
  const past = (k: number): Pt => ({ x: first!.x + Math.trunc((dy * k) / len), y: first!.y - Math.trunc((dx * k) / len) });
  const on = (p: Pt): boolean => p.x >= 0 && p.y >= 0 && p.x < world.map.width * S && p.y < world.map.height * S;
  const wide = first.r + S;
  const a = past(side * wide);
  return on(a) ? a : past(-side * wide);
}

/** Everybody who can walk goes along with an Exile's commander: fighters to keep others off it, the rest for the new base. */
export function followers(world: World, pid: number): Unit[] {
  const out: Unit[] = [];
  for (const u of world.units.values()) if (u.owner === pid && u.hp > 0 && !u.inside && !u.isCommander && !unitDef(u.def).flags?.includes('guardian')) out.push(u);
  return out;
}
