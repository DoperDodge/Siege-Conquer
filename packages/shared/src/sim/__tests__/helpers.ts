// Shared test fixtures for sim system tests: a flat, fully explored sandbox with landed cores.
import '../../index';
import { FACTIONS } from '../../data/factions';
import { T } from '../../data/terrain';
import type { FactionDef, FactionId } from '../../data/types';
import { SUB_PER_TILE } from '../../math/fixed';
import { Sim } from '../sim';
import { defaultSettings, type LobbySettings } from '../settings';
import type { Player, SimEvent, Structure, Unit, World } from '../types';
import { link } from '../systems/construction';
import { vision } from '../systems/vision';
import { markStructuresChanged, occupy, removeStructure, removeUnit } from '../world';

/** A faction without traits, units or buildings of its own: what the common rules are tested with. */
export const PLAIN = 'plain' as FactionId;
FACTIONS[PLAIN] = {
  ...FACTIONS.starfall,
  id: PLAIN,
  name: 'Plain',
  commander: { ...FACTIONS.starfall.commander, statMods: {} },
  traits: [],
  drawbacks: [],
  uniqueStructures: [],
  roster: [],
  reskins: {},
};

/** A made-up faction: PLAIN with these traits, units... of its own. */
export function madeUp(id: string, patch: Partial<FactionDef>): FactionId {
  FACTIONS[id as FactionId] = { ...FACTIONS[PLAIN], id: id as FactionId, ...patch };
  return id as FactionId;
}

export interface TestSimOptions {
  /** Default: two players without faction traits (PLAIN). */
  factions?: FactionId[];
  mapId?: string;
  seed?: number;
  settings?: Partial<LobbySettings>;
  /** Keep neutral sites (default: removed for a clean slate). */
  keepNeutrals?: boolean;
  /** Flatten terrain to grass and remove ore (default true). */
  flat?: boolean;
  /** Move cores to these top-left tiles (default: P0 (60,60), P1 (190,190), P2 (190,60), P3 (60,190)). */
  cores?: [number, number][];
}

const DEFAULT_CORES: [number, number][] = [
  [60, 60],
  [190, 190],
  [190, 60],
  [60, 190],
];

/** Relocate a player's Core (and commander) to a top-left tile. */
export function moveCore(w: World, pid: number, tx: number, ty: number): void {
  const p = w.players[pid];
  const c = w.structures.get(p.coreId);
  if (!c) return;
  occupy(w, c, false);
  c.tx = tx;
  c.ty = ty;
  c.x = (tx + 2) * SUB_PER_TILE;
  c.y = (ty + 2) * SUB_PER_TILE;
  c.rallyX = c.x;
  c.rallyY = (ty + 5) * SUB_PER_TILE;
  occupy(w, c, true);
  markStructuresChanged(w, pid);
  const u = w.units.get(p.commanderId);
  if (u) {
    u.x = c.x;
    u.y = c.y + 3 * SUB_PER_TILE;
  }
}

export function testSim(opts: TestSimOptions = {}): Sim {
  const factions = opts.factions ?? [PLAIN, PLAIN];
  const mapId = opts.mapId ?? 'sandbox';
  const sim = new Sim({
    seed: opts.seed ?? 42,
    mapId,
    settings: defaultSettings({ skipDrop: true, mapId, ...opts.settings }),
    players: factions.map((faction, i) => ({ id: i, name: `P${i}`, faction, team: i, color: i })),
  });
  const w = sim.world;
  if (opts.flat ?? true) {
    w.map.terrain.fill(T.Grass);
    w.map.ore.fill(0);
    w.map.oreAmount.fill(-1);
    w.map.version++;
  }
  if (!opts.keepNeutrals) for (const s of [...w.structures.values()]) if (s.owner < 0) removeStructure(w, s);
  if (mapId === 'sandbox') {
    const at = opts.cores ?? DEFAULT_CORES;
    for (const p of w.players) if (at[p.id]) moveCore(w, p.id, at[p.id][0], at[p.id][1]);
  }
  for (const tv of w.vision) tv.explored.fill(1);
  return sim;
}

export function player(sim: Sim, pid = 0): Player {
  return sim.world.players[pid];
}

export function core(sim: Sim, pid = 0): Structure {
  return sim.world.structures.get(sim.world.players[pid].coreId)!;
}

export function commander(sim: Sim, pid = 0): Unit {
  return sim.world.units.get(sim.world.players[pid].commanderId)!;
}

/** Step n ticks, collecting VOX lines sent to `pid`. */
export function run(sim: Sim, n: number, pid = 0): string[] {
  const lines: string[] = [];
  for (let i = 0; i < n; i++) {
    for (const ev of sim.step()) if (ev.t === 'vox' && (ev.to === pid || ev.to === -1)) lines.push(ev.line);
  }
  return lines;
}

/** Tile coordinates of a structure's top-left offset from the player's core top-left. */
export function nearCore(sim: Sim, dx: number, dy: number, pid = 0): { tx: number; ty: number } {
  const c = core(sim, pid);
  return { tx: c.tx + dx, ty: c.ty + dy };
}

/** Put a unit at a tile center. */
export function placeUnit(u: Unit, tx: number, ty: number): void {
  u.x = tx * SUB_PER_TILE + SUB_PER_TILE / 2;
  u.y = ty * SUB_PER_TILE + SUB_PER_TILE / 2;
}

/**
 * Test shortcut: link a structure straight to its owner's Core, as if a Power Node chain joined them, so it
 * sits on the Main Grid (power + Bank).
 */
export function wire(w: World, s: Structure): Structure {
  const c = w.structures.get(w.players[s.owner].coreId)!;
  link(w, s, c);
  return s;
}

/** Give a player plenty of everything. */
export function rich(w: World, pid = 0): void {
  const p = w.players[pid];
  p.cash = 1_000_000_000;
  p.storageCap = 1_000_000_000;
  for (const k of Object.keys(p.materials)) p.materials[k as keyof typeof p.materials] = 100_000_000;
}

/** End grace: PvP damage allowed from now on. */
export function weaponsFree(w: World): void {
  w.phase = 'live';
  w.graceEndTick = w.tick;
}

/** Recompute vision now (units placed by a test are otherwise unseen until the next even tick). */
export function see(w: World): void {
  vision(w);
}

/** Events matching `pred` emitted over n steps. */
export function collect(sim: Sim, n: number, pred: (ev: SimEvent) => boolean): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) for (const ev of sim.step()) if (pred(ev)) out.push(ev);
  return out;
}

/** Take a player's commander off the field (no respawn) so its auto-repair / auto-shoot stay out of a test. */
export function benchCommander(w: World, pid = 0): void {
  const p = w.players[pid];
  const u = w.units.get(p.commanderId);
  if (u) removeUnit(w, u);
  p.commanderId = 0;
  p.commanderRespawnTick = -1;
}
