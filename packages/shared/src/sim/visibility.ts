// Vision API (owned by the vision agent; implemented with systems/vision.ts). Used by combat (target
// visibility), AI (bots only see their own fog), and networking (interest management, §21.5).
//
// Rules: §12 (fog states, radii, LOS, ghosts), §5.1 (Grace Veils), §11.8 (stealth & detection),
// §15.2 (shroud-mask hook), §21.5/§21.6. Implementation lives in sim/vision/*.
import { MAX_RADIUS } from './vision/los';
import { shroudedFor, veiledFor } from './vision/masks';
import { teamSeesStructure, teamSeesTile, teamSeesUnit } from './vision/query';
import { visionState } from './vision/state';
import { coreRadius } from './systems/matchflow';
import type { Entity, Structure, Unit, World } from './types';

export { isStealthed, structureStealthed } from './vision/query';
export { registerShroudProvider, unregisterShroudProvider, type ShroudMask, type ShroudProvider } from './vision/masks';
export { onStructureSpotted, type SpottedHandler } from './vision/ghosts';

/** Is tile visible (currently seen) by a team? (Fog 'off': everything outside enemy Grace Veils.) */
export function tileVisible(world: World, team: number, tile: number): boolean {
  return teamSeesTile(world, team, tile);
}

/** Has a team ever explored this tile? */
export function tileExplored(world: World, team: number, tile: number): boolean {
  if (team < 0) return true;
  const tv = world.vision[team];
  return tv !== undefined && tv.explored[tile] !== 0;
}

/**
 * Whole-map form of tileVisible / tileExplored, for passes that walk every tile (interest management builds one
 * view per client every 2 ticks): writes 2 (visible), 1 (explored) or 0 (shroud) per tile into `out`, reading the
 * team arrays directly. Same rules as the per-tile queries (a test keeps them in step).
 */
export function teamFogStates(world: World, team: number, out: Uint8Array): void {
  const n = Math.min(out.length, world.map.width * world.map.height);
  if (team < 0) {
    out.fill(2, 0, n);
    return;
  }
  const tv = world.vision[team];
  const explored = tv ? tv.explored : null;
  if (world.settings.fog === 'off') {
    const st = visionState(world);
    for (let i = 0; i < n; i++) out[i] = !veiledFor(st, team, i) ? 2 : explored !== null && explored[i] !== 0 ? 1 : 0;
    return;
  }
  if (!tv) {
    out.fill(0, 0, n);
    return;
  }
  const vc = tv.visCount;
  for (let i = 0; i < n; i++) out[i] = vc[i] > 0 ? 2 : explored![i] !== 0 ? 1 : 0;
}

/** Can the owner (player id) see this entity right now (fog + stealth/detection + veils)? Own/allied entities: true. */
export function canSee(world: World, viewer: number, e: Entity): boolean {
  if (viewer < 0) return true; // neutral guardians/sentinels have no fog (D-VIS-7)
  const vp = world.players[viewer];
  if (!vp) return false;
  if (e.owner >= 0 && world.players[e.owner].team === vp.team) return true;
  if (e.kind === 'unit') return teamSeesUnit(world, vp.team, e, vp.faction);
  return teamSeesStructure(world, vp.team, e);
}

/** Can a team (rather than a player) see this entity? Allied entities: true. */
export function teamCanSee(world: World, team: number, e: Entity): boolean {
  if (team < 0) return true;
  if (e.owner >= 0 && world.players[e.owner].team === team) return true;
  return e.kind === 'unit' ? teamSeesUnit(world, team, e) : teamSeesStructure(world, team, e);
}

/**
 * Temporary vision source (flare, sweep, cache column...). Reveals stealth too if `detect`.
 * A plain disc (no LOS: it lights the area from above) that dispels Disciple shroud while it lasts
 * (§15.2) but not Grace Veils. Applied on the next vision update (≤ 1 tick later); lasts `ticks`.
 */
export function addRevealer(world: World, team: number, x: number, y: number, radiusTiles: number, ticks: number, detect: boolean): void {
  const tv = world.vision[team];
  if (!tv || ticks <= 0) return;
  const list = (tv.revealers ??= []);
  let id = 1;
  for (const rv of list) if (rv.id >= id) id = rv.id + 1;
  const r = Math.max(1, Math.min(MAX_RADIUS, Math.round(radiusTiles)));
  list.push({ id, x, y, r, detect, untilTick: world.tick + ticks });
}

/** A LOS-blocking smoke cloud (§12.3: Smoke Bomb, dust trails...) for `ticks`. Blocks ground LOS, not air. */
export function addSmoke(world: World, x: number, y: number, radiusTiles: number, ticks: number): void {
  if (ticks <= 0) return;
  const list = (world.losSmoke ??= []);
  let id = 1;
  for (const c of list) if (c.id >= id) id = c.id + 1;
  const r = Math.max(1, Math.min(MAX_RADIUS, Math.round(radiusTiles)));
  list.push({ id, x, y, r, untilTick: world.tick + ticks });
}

/** Everything a player may receive (§21.5): own + allied entities, plus enemy/neutral ones it can see. */
export function visibleEntities(world: World, pid: number): { units: Unit[]; structures: Structure[] } {
  const units: Unit[] = [];
  const structures: Structure[] = [];
  for (const u of world.units.values()) if (canSee(world, pid, u)) units.push(u);
  for (const s of world.structures.values()) if (canSee(world, pid, s)) structures.push(s);
  return { units, structures };
}

/** Number of tiles a team currently sees (tests, telemetry, minimap stats). */
export function visibleTeamCount(world: World, team: number): number {
  const n = world.map.width * world.map.height;
  let c = 0;
  if (world.settings.fog === 'off') {
    const st = visionState(world);
    for (let i = 0; i < n; i++) if (!veiledFor(st, team, i)) c++;
    return c;
  }
  const vc = world.vision[team].visCount;
  for (let i = 0; i < n; i++) if (vc[i] > 0) c++;
  return c;
}

/**
 * Fog deltas for networking (§21.5): tiles whose visible state flipped for `team` during the last
 * vision update (may contain repeats; read the current state). `full` = the team was rebuilt from
 * scratch (veil/shroud change), so diff every tile. Valid until the next vision() call.
 */
export function fogChanges(world: World, team: number): { full: boolean; tiles: readonly number[] } {
  const st = visionState(world);
  if (!st || !st.changed[team]) return { full: true, tiles: [] };
  return { full: st.full[team], tiles: st.changed[team] };
}

/** Core ids whose Grace Veil edge this team's vision has touched (minimap, §5.1). */
export function veilsSeen(world: World, team: number): ReadonlySet<number> {
  const seen = world.cache.veilSeen as Set<number>[] | undefined;
  return seen?.[team] ?? EMPTY_SET;
}
const EMPTY_SET: ReadonlySet<number> = new Set();

/**
 * Active Grace Veils this team has seen the edge of (§5.1: the shimmering edge is drawn on the map
 * and minimap). Positions in sub-units, radius in tiles. Allocates; meant for snapshots/UI.
 */
export function seenVeils(world: World, team: number): { coreId: number; owner: number; x: number; y: number; radius: number }[] {
  const st = visionState(world);
  const seen = veilsSeen(world, team);
  const out: { coreId: number; owner: number; x: number; y: number; radius: number }[] = [];
  if (!st) return out;
  const radius = coreRadius(world);
  for (const v of st.veils) if (v.team !== team && seen.has(v.coreId)) out.push({ coreId: v.coreId, owner: v.owner, x: v.x, y: v.y, radius });
  return out;
}

/** Every Grace Veil a team is shown (§5.1): its own, and the ones it has seen the edge of. Centres in sub-units. */
export function shownVeils(world: World, team: number): { owner: number; x: number; y: number }[] {
  const st = visionState(world);
  if (!st) return [];
  const seen = veilsSeen(world, team);
  return st.veils.filter((v) => v.team === team || seen.has(v.coreId)).map((v) => ({ owner: v.owner, x: v.x, y: v.y }));
}

/** Is the tile hidden from the team by another team's Grace Veil right now (§5.1)? */
export function tileVeiled(world: World, team: number, tile: number): boolean {
  return veiledFor(visionState(world), team, tile);
}

/** Is the tile shrouded for the team by a registered shroud provider (§15.2)? */
export function tileShrouded(world: World, team: number, tile: number): boolean {
  return shroudedFor(visionState(world), team, tile);
}

/**
 * Erase a team's map memory (The Great Shroud, §15.2): explored tiles and ghosts are forgotten;
 * what the team sees right now stays explored. No-op for explored with fog 'explored'/'off'.
 */
export function forgetMemory(world: World, team: number): void {
  const tv = world.vision[team];
  if (!tv) return;
  tv.ghosts.clear();
  if (world.settings.fog !== 'standard') return;
  const vc = tv.visCount;
  const ex = tv.explored;
  for (let i = 0; i < ex.length; i++) ex[i] = vc[i] > 0 ? 1 : 0;
}
