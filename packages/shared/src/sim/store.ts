// Where a Grid keeps its materials (§8.5): the Bank for the Main Grid; Depots, Water Tanks and the buildings' own buffers
// for an isolated one.
import { ECON } from '../data/constants';
import { structureDef } from '../data/registry';
import type { MaterialId } from '../data/types';
import { MILLI } from '../math/fixed';
import { ensureGrids, type GridInfo } from './grid';
import { addMaterial } from './resources';
import { modifyIncome } from './traits';
import type { Player, Structure, World } from './types';

/** Internal buffer of an extractor/crafter on an isolated Grid with no Depot (milli, §8.5). */
export const BUFFER_MILLI = ECON.isolatedBuffer * MILLI;

/** A Grid's material store: the Bank for the Main Grid; Depots / Water Tanks / buffers for an isolated Grid. */
export interface Store {
  main: boolean;
  /** Milli available. */
  has(mat: MaterialId): number;
  /** Take exactly `milli` (false and nothing taken if short). */
  take(mat: MaterialId, milli: number): boolean;
  /** Room for `mat` (milli), counting `src`'s own buffer when the Grid has no Depot. */
  room(mat: MaterialId, src: Structure): number;
  /** Store up to `milli` made or brought in at `src` (income modifiers apply to 'extractor'); returns milli stored. */
  put(mat: MaterialId, milli: number, src: Structure, source: 'extractor' | 'craft' | 'transfer'): number;
}

const capOf = (p: Player, mat: MaterialId) => (mat === 'water' ? p.waterCap : p.storageCap);

function bankStore(world: World, p: Player): Store {
  return {
    main: true,
    has: (m) => p.materials[m],
    take: (m, v) => {
      if (p.materials[m] < v) return false;
      p.materials[m] -= v;
      return true;
    },
    room: (m) => Math.max(0, capOf(p, m) - p.materials[m]),
    put: (m, v, _src, source) => addMaterial(world, p, m, v, source),
  };
}

function holderCap(s: Structure, mat: MaterialId): number {
  const d = structureDef(s.def);
  if (mat === 'water') return d.waterStorage ? d.waterStorage * MILLI : 0;
  return d.storage ? ECON.depotStorage * MILLI : 0;
}

function localStore(world: World, g: GridInfo): Store {
  const p = world.players[g.owner];
  const holders = (mat: MaterialId) => (mat === 'water' ? g.tanks : g.depots);
  const total = (m: MaterialId) => {
    let t = 0;
    for (const s of g.members) t += s.buffer[m] ?? 0;
    return t;
  };
  const room = (m: MaterialId, src: Structure) => {
    const hs = holders(m);
    if (!hs.length) return Math.max(0, BUFFER_MILLI - (src.buffer[m] ?? 0));
    let r = 0;
    for (const s of hs) r += Math.max(0, holderCap(s, m) - (s.buffer[m] ?? 0));
    return r;
  };
  return {
    main: false,
    has: total,
    take: (m, v) => {
      if (total(m) < v) return false;
      // Depots / tanks first, then other members' buffers, in id order.
      let left = v;
      for (const pass of [holders(m), g.members]) {
        for (const s of pass) {
          const have = s.buffer[m] ?? 0;
          if (!have) continue;
          const k = Math.min(have, left);
          if (have - k > 0) s.buffer[m] = have - k;
          else delete s.buffer[m];
          left -= k;
          if (!left) return true;
        }
      }
      return true;
    },
    room,
    put: (m, v, src, source) => {
      // Income modifiers apply when produced, not when flushed (D-ECON-7).
      const amount = source === 'extractor' ? modifyIncome(world, p, v, 'extractor') : v;
      let left = Math.min(amount, room(m, src));
      const stored = left;
      const hs = holders(m);
      if (!hs.length) {
        if (left > 0) src.buffer[m] = (src.buffer[m] ?? 0) + left;
      } else {
        for (const s of hs) {
          const k = Math.min(Math.max(0, holderCap(s, m) - (s.buffer[m] ?? 0)), left);
          if (k > 0) s.buffer[m] = (s.buffer[m] ?? 0) + k;
          left -= k;
          if (!left) break;
        }
      }
      if (source === 'extractor') p.stats.materialsEarned += stored;
      return stored;
    },
  };
}

export function storeFor(world: World, g: GridInfo): Store {
  return g.main ? bankStore(world, world.players[g.owner]) : localStore(world, g);
}

/** The store of a structure's Grid (the Bank if it is the Main Grid). */
export function storeOf(world: World, s: Structure): Store | null {
  if (!s.gridId || s.owner < 0) return null;
  const g = ensureGrids(world).grids.get(s.gridId);
  return g ? storeFor(world, g) : null;
}
