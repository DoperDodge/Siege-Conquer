// Lobby settings a host may pick (§14.2). The server accepts only these (server/lobby/settings.ts) and the lobby
// screen offers exactly them, so the two can't drift apart.
import { MAPS } from './maps/index';
import { FACTION_IDS } from './factions';
import { allMapDefs, mapDef } from './registry';
import type { FactionId, MapDef } from './types';

export const LOBBY_OPTIONS = {
  mode: ['royale', 'squads', 'classic', 'duel', 'skirmish', 'custom'],
  teams: ['ffa', '2s', '3s', '4s', 'custom'],
  startingResources: ['low', 'normal', 'high', 'rich'],
  orbitalCaches: ['off', 'low', 'normal', 'high'],
  dropIntel: ['hidden', 'flares', 'full'],
  fog: ['standard', 'explored', 'off'],
  unitCapPct: [50, 75, 100, 150],
  gameSpeed: [0.75, 1, 1.25],
  fillBots: ['off', 'easy', 'normal', 'hard'],
  spectatorDelaySec: [0, 30, 120],
  caretakerMin: [1, 3, 5],
  /** 0 = never. */
  abandonMin: [5, 10, 20, 0],
  visibility: ['public', 'private'],
  mutator: ['none', 'gold_rush', 'blackout', 'tiny_titans', 'fog_party'],
} as const;

/** Grace period 3:00–10:00 and Locator interval 1:30–4:00, in seconds (§14.2). */
export const GRACE_RANGE: readonly [number, number] = [180, 600];
export const LOCATOR_RANGE: readonly [number, number] = [90, 240];
export const MAX_PLAYERS_RANGE: readonly [number, number] = [2, 12];
export const PAUSES_RANGE: readonly [number, number] = [0, 3];
/** The lobby screen's grace steps (any whole second in GRACE_RANGE is valid). */
export const GRACE_STEPS_SEC = [180, 240, 300, 360, 420, 480, 600] as const;

/** Maps a lobby may pick: the real maps, plus the sandbox outside production (tests, dev). */
export function lobbyMaps(production: boolean): MapDef[] {
  return production ? [...MAPS] : allMapDefs();
}

/** The faction behind a Random pick: one that nobody in `taken` has, while there are any. */
export function randomFaction(taken: ReadonlySet<FactionId>, rnd: () => number): FactionId {
  const free = FACTION_IDS.filter((f) => !taken.has(f));
  const pool = free.length ? free : FACTION_IDS;
  return pool[Math.floor(rnd() * pool.length)];
}

/** Most players the map takes (for "random": the largest pickable map), within MAX_PLAYERS_RANGE. */
export function maxPlayersFor(mapId: string, production: boolean): number {
  const maps = mapId === 'random' ? lobbyMaps(production) : [mapDef(mapId)];
  return Math.max(MAX_PLAYERS_RANGE[0], Math.min(MAX_PLAYERS_RANGE[1], ...maps.map((m) => m.players.max)));
}
