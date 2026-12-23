// Made-up match results for the post-match tests: a MatchInfo and the MatchSummary that would come with it.
import { defaultSettings } from '@fallpoint/shared';
import type { MatchInfo, MatchSummary, SummaryPlayer } from '@fallpoint/shared/net/index';

export interface MadePlayer {
  name?: string;
  team?: number;
  bot?: boolean;
  /** Seconds after touchdown; missing = stands at the end. */
  fell?: number;
  placement: number;
  /** Value of each history column at a second: cash, materials, army (dollars). */
  at?: (sec: number) => [number, number, number];
  /** Map share (%) at a second. */
  land?: (sec: number) => number;
  stats?: Partial<SummaryPlayer>;
}

export interface MadeMatch {
  sec: number;
  /** Tick of touchdown. */
  td?: number;
  winnerTeam?: number;
  you?: number;
  players: MadePlayer[];
  timelapse?: MatchSummary['timelapse'];
  map?: { w: number; h: number };
}

/** Run-length encode one frame of owners. */
export function rleOf(cells: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < cells.length; ) {
    let n = 1;
    while (i + n < cells.length && cells[i + n] === cells[i]) n++;
    out.push(cells[i], n);
    i += n;
  }
  return out;
}

/** Frame rows as text: '.' nobody, 'a' player 0, 'b' player 1… */
export function framesOf(...frames: { sec: number; rows: string[] }[]): MatchSummary['timelapse'] {
  const h = frames[0].rows.length;
  const w = frames[0].rows[0].length;
  const own = (ch: string) => (ch === '.' ? 0 : ch.charCodeAt(0) - 96);
  return { cell: 1, w, h, frames: frames.map((f) => ({ tick: f.sec * 20, rle: rleOf([...f.rows.join('')].map(own)) })) };
}

export function makeResults(m: MadeMatch): { info: MatchInfo; sum: MatchSummary } {
  const td = m.td ?? 0;
  const map = m.map ?? { w: 8, h: 8 };
  const players = m.players.map((p, id): SummaryPlayer => {
    const lived = p.fell ?? m.sec;
    const history: number[][] = [];
    const territory: number[] = [];
    for (let t = 0; t <= lived; t += 10) {
      const [cash, materials, army] = p.at?.(t) ?? [1000, 500, 100 * id];
      history.push([td + t * 20, cash * 1000, materials * 1000, army * 1000]);
      territory.push(Math.round((p.land?.(t) ?? 10) * 10));
    }
    return {
      id,
      placement: p.placement,
      kills: 0,
      unitsLost: 0,
      structuresKilled: 0,
      structuresLost: 0,
      damageDealt: 0,
      damageTaken: 0,
      cashEarned: 0,
      materialsEarned: 0,
      apm: 0,
      mvp: null,
      cores: 0,
      medals: [],
      dropX: -1,
      dropY: -1,
      survivedSec: lived,
      history,
      territory,
      ...p.stats,
    };
  });
  const you = m.you ?? 0;
  const pub = m.players.map((p, id) => ({ id, name: p.name ?? `P${id + 1}`, faction: 'plunder' as const, team: p.team ?? id, color: id, isBot: p.bot ?? false }));
  const n = map.w * map.h;
  const teams = m.players.some((p, id) => (p.team ?? id) !== id);
  const info: MatchInfo = {
    version: 1,
    mapId: 'scrapyard_bowl',
    mapName: 'Scrapyard Bowl',
    seed: 1,
    settings: { ...defaultSettings(), teams: teams ? '2s' : 'ffa' },
    players: pub,
    you,
    team: pub[you].team,
    mapW: map.w,
    mapH: map.h,
    terrain: new Uint8Array(n),
    elevation: new Uint8Array(n),
    ore: new Uint8Array(n),
    oreAmount: new Uint8Array(n),
    coreRadius: 18,
    sites: [],
    tick: 0,
  };
  const winnerTeam = m.winnerTeam ?? pub.find((p) => m.players[p.id].placement === 1)?.team ?? -1;
  const tl = m.timelapse ?? { cell: 1, w: map.w, h: map.h, frames: [] };
  const sum: MatchSummary = {
    touchdownTick: td,
    endTick: td + m.sec * 20,
    winnerTeam,
    players,
    timelapse: { ...tl, frames: tl.frames.map((f) => ({ tick: f.tick + td, rle: f.rle })) },
  };
  return { info, sum };
}
