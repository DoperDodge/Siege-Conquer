// Ghosts of enemy structures (§12.4, C&C behavior): while an enemy (or neutral) structure is visible
// its ghost is refreshed; out of vision the ghost keeps the last-known state. A ghost whose structure
// is gone (or moved) is removed once any tile of the ghost's footprint is seen again, which also
// covers "died while visible" (removed on the next update). Plans never leave ghosts; structures
// with fx.noGhost (Fog Disciples) never do either, and nothing is remembered inside shroud masks.

import { emit } from '../world';
import type { Structure, TeamVision, World } from '../types';
import { isPlayerCore, structureHidden, teamSeesRect, teamSeesStructure } from './query';
import type { VisionState } from './state';

type Ghost = TeamVision['ghosts'] extends Map<number, infer G> ? G : never;

/** Handlers called when a team spots an enemy structure it has no ghost of (Cipher intel, §15.8). */
export type SpottedHandler = (world: World, team: number, s: Structure) => void;
const spottedHandlers: SpottedHandler[] = [];

export function onStructureSpotted(h: SpottedHandler): void {
  spottedHandlers.push(h);
}

function teamOfOwner(world: World, owner: number): number {
  return owner >= 0 ? world.players[owner].team : -1;
}

function writeGhost(g: Ghost, s: Structure, tick: number): void {
  g.def = s.def;
  g.owner = s.owner;
  g.tx = s.tx;
  g.ty = s.ty;
  g.w = s.w;
  g.h = s.h;
  g.rot = s.rot;
  g.hp = s.hp;
  g.maxHp = s.maxHp;
  g.state = s.state;
  g.tick = tick;
}

/** A structure's ghost is gone/moved: every team holding a ghost of it must re-check it. */
function orphanAll(world: World, st: VisionState, id: number): void {
  for (let t = 0; t < st.teams; t++) if (world.vision[t].ghosts.has(id)) st.orphans[t].add(id);
}

/** First sight of an enemy Core: alert the team (minimap marker / "base found" cue). */
function coreSpotted(world: World, st: VisionState, team: number, s: Structure): void {
  if (st.coreFound[team].has(s.id)) return;
  st.coreFound[team].add(s.id);
  for (const p of world.players) {
    if (p.team === team) emit(world, { t: 'alert', to: p.id, kind: 'enemy_core_spotted', x: s.x, y: s.y });
  }
}

function refreshStructure(world: World, st: VisionState, s: Structure): void {
  const ownerTeam = teamOfOwner(world, s.owner);
  const W = st.W;
  for (let t = 0; t < st.teams; t++) {
    const tv = world.vision[t];
    if (t === ownerTeam || s.state === 'plan') {
      if (tv.ghosts.size !== 0) tv.ghosts.delete(s.id);
      continue;
    }
    if (!teamSeesStructure(world, t, s)) {
      // Cloaked or airborne (§13.3, §13.8): looking at its footprint shows nothing there, so the ghost goes.
      if (tv.ghosts.size !== 0 && structureHidden(world, s) && tv.ghosts.has(s.id) && teamSeesRect(world, t, s.tx, s.ty, s.w, s.h)) tv.ghosts.delete(s.id);
      continue;
    }
    const sm = st.shroud[t];
    if (s.fx.noGhost || (sm !== null && sm[s.ty * W + s.tx] !== 0)) {
      if (tv.ghosts.size !== 0) tv.ghosts.delete(s.id);
      continue;
    }
    const g = tv.ghosts.get(s.id);
    if (g) {
      writeGhost(g, s, world.tick);
      continue;
    }
    tv.ghosts.set(s.id, { def: s.def, owner: s.owner, tx: s.tx, ty: s.ty, hp: s.hp, maxHp: s.maxHp, state: s.state, tick: world.tick, w: s.w, h: s.h, rot: s.rot });
    if (isPlayerCore(world, s)) coreSpotted(world, st, t, s);
    for (const h of spottedHandlers) h(world, t, s);
  }
}

/** Ghosts whose structure died or moved disappear once their footprint is seen again. */
function resolveOrphans(world: World, st: VisionState): void {
  for (let t = 0; t < st.teams; t++) {
    const orphans = st.orphans[t];
    if (orphans.size === 0) continue;
    const tv = world.vision[t];
    for (const id of orphans) {
      const g = tv.ghosts.get(id);
      if (!g) {
        orphans.delete(id);
        continue;
      }
      const s = world.structures.get(id);
      if (s && s.tx === g.tx && s.ty === g.ty) {
        orphans.delete(id); // back where the ghost says (e.g. re-deployed in place)
        continue;
      }
      if (teamSeesRect(world, t, g.tx, g.ty, g.w ?? 1, g.h ?? 1)) {
        tv.ghosts.delete(id);
        orphans.delete(id);
      }
    }
  }
}

export function updateGhosts(world: World, st: VisionState): void {
  const stamp = st.stamp;
  for (const s of world.structures.values()) {
    const kn = st.known.get(s.id);
    if (!kn) st.known.set(s.id, { tx: s.tx, ty: s.ty, stamp });
    else {
      if (kn.tx !== s.tx || kn.ty !== s.ty) {
        orphanAll(world, st, s.id);
        kn.tx = s.tx;
        kn.ty = s.ty;
      }
      kn.stamp = stamp;
    }
    refreshStructure(world, st, s);
  }
  for (const [id, kn] of st.known) {
    if (kn.stamp === stamp) continue;
    orphanAll(world, st, id);
    st.known.delete(id);
  }
  resolveOrphans(world, st);
}
