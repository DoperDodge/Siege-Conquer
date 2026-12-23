// Post-match stats (§3.3, §13.1): every 10 s each living player's [tick, cash, material value, army value]
// (milli-$) for the income and army graphs, and their map control (Build Area tiles, ‰ of the map) for the
// scoreboard; plus the conquest timelapse: who holds each cell of a coarse grid at the first tick after touchdown,
// every 30 s, and on every tick someone is eliminated (so the last frame shows the winner alone).
import { STATS } from '../../data/constants';
import type { MedalId } from '../../data/medals';
import { secToTicks } from '../../math/fixed';
import { buildAreaMask } from '../buildarea';
import type { World } from '../types';
import { worths } from './wanted';

/** Build Area size in ‰ of the map's tiles. */
export function territoryPermille(world: World, pid: number): number {
  const mask = world.players[pid].buildable;
  if (!mask) return 0;
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) n++;
  return Math.floor((n * 1000) / mask.length);
}

/**
 * Record one timelapse frame: each cell goes to the living player whose Build Area covers the cell's center tile
 * (overlaps: the lowest id), run-length encoded.
 */
export function timelapseFrame(world: World): void {
  const tl = world.timelapse;
  const W = world.map.width;
  const H = world.map.height;
  const masks = world.players.map((p) => (p.alive ? buildAreaMask(world, p.id) : null));
  const rle: number[] = [];
  let cur = -1;
  let run = 0;
  const half = tl.cell >> 1;
  for (let cy = 0; cy < tl.h; cy++) {
    const ty = Math.min(H - 1, cy * tl.cell + half);
    for (let cx = 0; cx < tl.w; cx++) {
      const i = ty * W + Math.min(W - 1, cx * tl.cell + half);
      let v = 0;
      for (let k = 0; k < masks.length; k++) {
        const m = masks[k];
        if (m !== null && m[i] !== 0) {
          v = k + 1;
          break;
        }
      }
      if (v === cur) run++;
      else {
        if (run) rle.push(cur, run);
        cur = v;
        run = 1;
      }
    }
  }
  if (run) rle.push(cur, run);
  tl.frames.push({ tick: world.tick, rle });
}

/** Decode a timelapse frame into one owner value (player id + 1, 0 = nobody) per cell. */
export function decodeTimelapse(rle: readonly number[], cells: number): Uint8Array {
  const out = new Uint8Array(cells);
  let i = 0;
  for (let k = 0; k + 1 < rle.length && i < cells; k += 2) {
    const end = Math.min(cells, i + rle[k + 1]);
    out.fill(rle[k], i, end);
    i = end;
  }
  return out;
}

export function statsTick(world: World): void {
  const since = world.tick - world.touchdownTick;
  const fell = world.players.some((p) => !p.alive && p.eliminatedTick === world.tick);
  if (!world.timelapse.frames.length || since % secToTicks(STATS.timelapseSec) === 0 || fell) timelapseFrame(world);
  if (since % secToTicks(STATS.sampleSec) !== 0) return;
  const w = worths(world);
  for (const p of world.players) {
    if (!p.alive) continue;
    p.stats.history.push([world.tick, p.cash, w[p.id].materials, w[p.id].army]);
    p.stats.territory.push(territoryPermille(world, p.id));
  }
}

// ------------------------------------------------------------------------------------------ post-match summary
/** One player's line on the post-match screen (§3.3). Money in milli-$. */
export interface SummaryPlayer {
  id: number;
  placement: number;
  kills: number;
  unitsLost: number;
  structuresKilled: number;
  structuresLost: number;
  damageDealt: number;
  damageTaken: number;
  cashEarned: number;
  materialsEarned: number;
  /** Actions per minute alive (passive commands excluded, D-BR-23). */
  apm: number;
  /** The unit with the most kills. */
  mvp: { def: string; kills: number } | null;
  /** Enemy Cores destroyed. */
  cores: number;
  /** In the order they were earned, with the match second. */
  medals: { id: MedalId; sec: number }[];
  /** Where the Core first landed (tile of its centre), −1 if it never did. */
  dropX: number;
  dropY: number;
  /** Seconds from touchdown to elimination (or to the end for the survivors). */
  survivedSec: number;
  /** Every 10 s while alive: [tick, cash, material value, army value] (milli-$). */
  history: number[][];
  /** Map control (‰) at the same samples. */
  territory: number[];
}

export interface MatchSummary {
  touchdownTick: number;
  endTick: number;
  winnerTeam: number;
  players: SummaryPlayer[];
  /** Conquest timelapse (§13.1): owner per cell (player id + 1), RLE frames. */
  timelapse: { cell: number; w: number; h: number; frames: { tick: number; rle: number[] }[] };
}

/** Everything the post-match screen shows, once the match is over (the same for every viewer). */
export function matchSummary(world: World): MatchSummary {
  const end = world.endedTick >= 0 ? world.endedTick : world.tick;
  const td = world.touchdownTick;
  const players = world.players.map((p): SummaryPlayer => {
    const until = p.eliminatedTick >= 0 ? p.eliminatedTick : end;
    const survivedSec = Math.max(0, Math.floor((until - td) / 20));
    const s = p.stats;
    return {
      id: p.id,
      placement: p.placement,
      kills: s.kills,
      unitsLost: s.unitsLost,
      structuresKilled: s.structuresKilled,
      structuresLost: s.structuresLost,
      damageDealt: s.damageDealt,
      damageTaken: s.damageTaken,
      cashEarned: s.cashEarned,
      materialsEarned: s.materialsEarned,
      apm: Math.round((s.commands * 60) / Math.max(60, survivedSec)),
      mvp: s.mvpUnit ? { def: s.mvpUnit.def, kills: s.mvpUnit.kills } : null,
      cores: s.coreKills.length,
      medals: s.medals.map((m) => ({ id: m.id, sec: Math.floor((m.tick - td) / 20) })),
      dropX: s.dropX ?? -1,
      dropY: s.dropY ?? -1,
      survivedSec,
      history: s.history.map((h) => h.slice()),
      territory: s.territory.slice(),
    };
  });
  const tl = world.timelapse;
  return {
    touchdownTick: td,
    endTick: end,
    winnerTeam: world.winnerTeam,
    players,
    timelapse: { cell: tl.cell, w: tl.w, h: tl.h, frames: tl.frames.map((f) => ({ tick: f.tick, rle: f.rle.slice() })) },
  };
}
