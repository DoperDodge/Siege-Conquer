// The end of the match (§3.3): "slow-motion final explosion, confetti of pixel gold coins", then the post-match
// screen. Pure logic shared by the controller (camera, stages), the renderer (slow motion, the last blast), the HUD
// (letterbox, title, coins) and the menus (results). Three stages (D-CLIENT-35):
//
//   cut      the camera is on the last Core as it blows up in slow motion; the title drops in; a press skips it
//   results  the post-match screen covers the match
//   look     the results are put away: pan and zoom around the whole map (nothing is hidden any more, D-BR-27)
import { PX_PER_TILE, SUB_PER_PX } from '@fallpoint/shared';
import { SF, UF, type MatchInfo, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';

export type FinaleStage = 'cut' | 'results' | 'look';

export interface FinaleState {
  /** When the end was first shown (ms, the frame loop's clock). */
  t0: number;
  stage: FinaleStage;
  /** Your team won. */
  won: boolean;
  /** Whose name and colour the title carries: a player of the winning team (−1 = nobody). */
  winner: number;
  /** The final explosion (world px), or null when nothing blew up (an Exile ran out of time, a rejoin after the end). */
  blast: { x: number; y: number } | null;
}

/** The last explosion or the results have the screen: keys, clicks and the camera are theirs, not the map's. */
export function finaleCovers(f: FinaleState | null): boolean {
  return f !== null && f.stage !== 'look';
}

/** Timings in ms after the end. */
export const FINALE = {
  /** Slow motion: the effects' clock runs at `slowRate` from `slowAt` to `easeAt`, then speeds up until `fullAt`. */
  slowRate: 0.3,
  slowAt: 120,
  easeAt: 2200,
  fullAt: 3000,
  /** The title drops in. */
  titleAt: 800,
  /** Presses before this are left over from the fight and skip nothing. */
  skipAt: 1000,
  /** The results open on their own: after the explosion, or sooner when there was none. */
  resultsAt: 5400,
  resultsAtQuiet: 3800,
  /** A camera already near the spot glides there instead of cutting. */
  glideMs: 450,
} as const;

/** The camera glides to the last explosion from up to this far away (world px); from farther it cuts. */
export const FINALE_GLIDE_PX = 24 * PX_PER_TILE;
/** The explosion sits this share of the screen's height under its middle, clear of the title. */
export const FINALE_LOWER = 0.1;

/** Speed of the effects' clock at `ageMs` into the finale (1 = real time). */
export function slowRate(ageMs: number): number {
  const { slowRate: r, slowAt, easeAt, fullAt } = FINALE;
  if (ageMs < slowAt || ageMs >= fullAt) return 1;
  if (ageMs < easeAt) return r;
  return r + ((1 - r) * (ageMs - easeAt)) / (fullAt - easeAt);
}

/** When the results open on their own. */
export function resultsAt(f: Pick<FinaleState, 'blast'>): number {
  return f.blast ? FINALE.resultsAt : FINALE.resultsAtQuiet;
}

/**
 * What the camera shows: the last Core to blow up, or the commander of an Exile shot down at the very end; with
 * neither, the Core still standing (`blast` false), else its owner's ship. World px.
 */
export function finaleShot(events: readonly ViewEvent[], view: Pick<ViewSnapshot, 'structures' | 'units' | 'winnerTeam'>, info: Pick<MatchInfo, 'players'>): { x: number; y: number; blast: boolean } | null {
  let fallen = -1;
  for (const e of events) if (e.t === 'eliminated') fallen = e.player;
  let core: ViewEvent | null = null;
  let ship: ViewEvent | null = null;
  for (const e of events) {
    if (e.t !== 'fx') continue;
    if (e.id === 'core_explosion') core = e;
    else if (e.id === 'death' && fallen >= 0 && e.owner === fallen) ship = e;
  }
  const hit = core ?? ship;
  if (hit && hit.t === 'fx') return { x: Math.round(hit.x / SUB_PER_PX), y: Math.round(hit.y / SUB_PER_PX), blast: true };
  const wins = (owner: number) => owner >= 0 && info.players[owner]?.team === view.winnerTeam;
  const s = view.structures.find((q) => q.def === 'core' && wins(q.owner) && q.state !== 'plan' && (q.flags & SF.FLYING) === 0);
  if (s) return { x: (s.tx + s.w / 2) * PX_PER_TILE, y: (s.ty + s.h / 2) * PX_PER_TILE, blast: false };
  const u = view.units.find((q) => (q.flags & UF.COMMANDER) !== 0 && wins(q.owner));
  return u ? { x: Math.round(u.x / SUB_PER_PX), y: Math.round(u.y / SUB_PER_PX), blast: false } : null;
}

/** Whose name the title carries: you if your team won, else the winning team's best-placed player. */
export function finaleWinner(view: Pick<ViewSnapshot, 'winnerTeam' | 'players'>, info: Pick<MatchInfo, 'players' | 'you' | 'team'>): number {
  if (view.winnerTeam < 0) return -1;
  if (view.winnerTeam === info.team) return info.you;
  let best = -1;
  let rank = Infinity;
  for (const p of info.players) {
    if (p.team !== view.winnerTeam) continue;
    const r = view.players.find((q) => q.id === p.id)?.placement || Infinity;
    if (best < 0 || r < rank) {
      best = p.id;
      rank = r;
    }
  }
  return best;
}

/** The finale's two lines, in capitals: VICTORY, or who won and where you came. */
export function finaleTitle(f: Pick<FinaleState, 'won' | 'winner'>, info: Pick<MatchInfo, 'players' | 'settings'>, placement: number): { title: string; sub: string } {
  const teams = info.settings.teams !== 'ffa';
  if (f.won) return { title: 'VICTORY', sub: teams ? 'LAST TEAM STANDING' : 'LAST CORE STANDING' };
  const w = info.players[f.winner];
  const sub = placement > 0 ? `YOU PLACED #${placement} OF ${info.players.length}` : '';
  if (!w) return { title: 'MATCH OVER', sub };
  const mates = teams ? info.players.filter((p) => p.team === w.team) : [w];
  const title = mates.length === 1 ? `${w.name} WINS` : mates.length === 2 ? `${mates[0].name} & ${mates[1].name} WIN` : `TEAM ${w.team + 1} WINS`;
  return { title: title.toUpperCase(), sub };
}
