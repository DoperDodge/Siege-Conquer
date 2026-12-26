// Most Wanted (§13.6) and net worth (also the placement tie-break, §3.3, and the post-match graphs).
import { MATERIALS, MATERIAL_VALUE, MOST_WANTED } from '../../data/constants';
import { structureDef } from '../../data/registry';
import { MILLI, secToTicks } from '../../math/fixed';
import { brExtrasEnabled } from '../settings';
import type { Player, World } from '../types';
import { costValueMilli, unitValueMilli } from '../veterancy';
import { emit } from '../world';

export interface Worth {
  cash: number;
  materials: number;
  army: number;
  structures: number;
}

/** Material stock value in milli-$ at base value (water has none). */
export function materialValueMilli(p: Player): number {
  let v = 0;
  for (const m of MATERIALS) {
    const unit = MATERIAL_VALUE[m];
    if (unit) v += Math.floor(p.materials[m] * unit);
  }
  return v;
}

/** Every player's worth in milli-$: cash, materials, army (unit cost value) and finished structures. */
export function worths(world: World): Worth[] {
  const out: Worth[] = world.players.map((p) => ({ cash: p.cash, materials: materialValueMilli(p), army: 0, structures: 0 }));
  for (const u of world.units.values()) {
    if (u.owner < 0 || u.hp <= 0 || u.isCommander) continue;
    out[u.owner].army += unitValueMilli(u.def);
  }
  for (const s of world.structures.values()) {
    if (s.owner < 0 || s.derelict || s.state !== 'active') continue;
    out[s.owner].structures += costValueMilli(structureDef(s.def).cost);
  }
  return out;
}

export function netWorthMilli(w: Worth): number {
  return w.cash + w.materials + w.army + w.structures;
}

export function mostWantedEnabled(world: World): boolean {
  return world.settings.mostWanted && brExtrasEnabled(world.settings);
}

/**
 * From 12:00, every 8:00, with at least 4 players alive: the richest living player (net worth; ties go to the lower
 * id) is revealed to everyone for 15 s and their units and structures pay +50% bounty for 3 min.
 */
export function mostWantedTick(world: World): void {
  if (!mostWantedEnabled(world)) return;
  const since = world.tick - world.touchdownTick - secToTicks(MOST_WANTED.startSec);
  if (since < 0 || since % secToTicks(MOST_WANTED.intervalSec) !== 0) return;
  const alive = world.players.filter((p) => p.alive);
  if (alive.length < MOST_WANTED.minAlive) return;
  const w = worths(world);
  let best = alive[0];
  for (const p of alive) if (netWorthMilli(w[p.id]) > netWorthMilli(w[best.id])) best = p;
  best.mostWantedUntil = world.tick + secToTicks(MOST_WANTED.bountyDurationSec);
  best.coreRevealUntil = world.tick + secToTicks(MOST_WANTED.revealSec);
  emit(world, { t: 'vox', to: -1, line: 'A bounty has been placed on [name].', args: [best.name] });
  emit(world, { t: 'banner', to: -1, text: 'MOST WANTED', sub: best.name });
  emit(world, { t: 'kill', killer: -1, victim: best.id, what: 'most_wanted', big: true });
}

/** Bounty multiplier (percent) for killing something of `owner` (Most Wanted: +50%). */
export function bountyPct(world: World, owner: number): number {
  const p = owner >= 0 ? world.players[owner] : undefined;
  return p && p.mostWantedUntil > world.tick ? Math.round(MOST_WANTED.bountyMult * 100) : 100;
}

/** Net worth of one player in whole dollars (HUD/scoreboard). */
export function netWorthDollars(world: World, pid: number): number {
  return Math.floor(netWorthMilli(worths(world)[pid]) / MILLI);
}
