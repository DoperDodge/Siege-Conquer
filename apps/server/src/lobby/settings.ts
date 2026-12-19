// Lobby settings from clients (§14.2): every field checked against its allowed options; anything else keeps
// the current value. Also the map list for "Random" and each map's player limits.
import { allMapDefs, MAPS, mapDef, type MapDef } from '@fallpoint/shared';
import { NET } from '@fallpoint/shared/data/net';
import { cleanChat } from '@fallpoint/shared/net/sanitize';
import { defaultSettings, type LobbySettings } from '@fallpoint/shared/sim/settings';

const MODES = ['royale', 'squads', 'classic', 'duel', 'skirmish', 'custom'] as const;
const TEAMS = ['ffa', '2s', '3s', '4s', 'custom'] as const;
const RESOURCES = ['low', 'normal', 'high', 'rich'] as const;
const CACHES = ['off', 'low', 'normal', 'high'] as const;
const DROP_INTEL = ['hidden', 'flares', 'full'] as const;
const FOG = ['standard', 'explored', 'off'] as const;
const UNIT_CAP = [50, 75, 100, 150] as const;
const SPEED = [0.75, 1, 1.25] as const;
const FILL = ['off', 'easy', 'normal', 'hard'] as const;
const SPEC_DELAY = [0, 30, 120] as const;
const CARETAKER = [1, 3, 5] as const;
const ABANDON = [5, 10, 20, 0] as const;
const VISIBILITY = ['public', 'private'] as const;
const MUTATORS = ['none', 'gold_rush', 'blackout', 'tiny_titans', 'fog_party'] as const;

/** Grace period 3:00–10:00 and Locator interval 1:30–4:00 (§14.2). */
export const GRACE_RANGE: [number, number] = [180, 600];
export const LOCATOR_RANGE: [number, number] = [90, 240];
export const MAX_PLAYERS_RANGE: [number, number] = [2, 12];

const pick = <T>(options: readonly T[], v: unknown, cur: T): T => (options.includes(v as T) ? (v as T) : cur);
const bool = (v: unknown, cur: boolean): boolean => (typeof v === 'boolean' ? v : cur);
function intIn(v: unknown, [min, max]: [number, number], cur: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : cur;
}

/** Maps a lobby may pick: the real maps, plus the sandbox outside production (tests, dev). */
export function lobbyMaps(production: boolean): MapDef[] {
  return production ? [...MAPS] : allMapDefs();
}

/** Most players any pickable map takes (the cap for "Random"). */
export function maxPlayersFor(mapId: string, production: boolean): number {
  const maps = mapId === 'random' ? lobbyMaps(production) : [mapDef(mapId)];
  return Math.max(MAX_PLAYERS_RANGE[0], Math.min(MAX_PLAYERS_RANGE[1], ...maps.map((m) => m.players.max)));
}

/**
 * Apply a client's settings change to `cur`. Mode presets (§14.1): Duel is 2 players FFA; Squads needs teams.
 * The drop phase stays skipped until its UI lands (M3, D-NET-14).
 */
export function sanitizeSettings(raw: unknown, cur: LobbySettings, production: boolean): LobbySettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const maps = lobbyMaps(production);
  const s: LobbySettings = { ...cur };
  s.mode = pick(MODES, o.mode, cur.mode);
  if (typeof o.mapId === 'string' && (o.mapId === 'random' || maps.some((m) => m.id === o.mapId))) s.mapId = o.mapId;
  s.teams = pick(TEAMS, o.teams, cur.teams);
  s.startingResources = pick(RESOURCES, o.startingResources, cur.startingResources);
  s.graceSec = intIn(o.graceSec, GRACE_RANGE, cur.graceSec);
  s.locatorIntervalSec = intIn(o.locatorIntervalSec, LOCATOR_RANGE, cur.locatorIntervalSec);
  s.exposure = bool(o.exposure, cur.exposure);
  s.orbitalCaches = pick(CACHES, o.orbitalCaches, cur.orbitalCaches);
  s.superweapons = bool(o.superweapons, cur.superweapons);
  s.exileProtocol = bool(o.exileProtocol, cur.exileProtocol);
  s.mostWanted = bool(o.mostWanted, cur.mostWanted);
  s.battleSmoke = bool(o.battleSmoke, cur.battleSmoke);
  s.dropIntel = pick(DROP_INTEL, o.dropIntel, cur.dropIntel);
  s.uniqueFactions = bool(o.uniqueFactions, cur.uniqueFactions);
  s.fog = pick(FOG, o.fog, cur.fog);
  s.unitCapPct = pick(UNIT_CAP, o.unitCapPct, cur.unitCapPct);
  s.gameSpeed = pick(SPEED, o.gameSpeed, cur.gameSpeed);
  s.fillBots = pick(FILL, o.fillBots, cur.fillBots);
  s.spectators = bool(o.spectators, cur.spectators);
  s.spectatorDelaySec = pick(SPEC_DELAY, o.spectatorDelaySec, cur.spectatorDelaySec);
  s.pausesPerPlayer = intIn(o.pausesPerPlayer, [0, 3], cur.pausesPerPlayer);
  s.caretakerMin = pick(CARETAKER, o.caretakerMin, cur.caretakerMin);
  s.abandonMin = pick(ABANDON, o.abandonMin, cur.abandonMin);
  s.visibility = pick(VISIBILITY, o.visibility, cur.visibility);
  s.mutator = pick(MUTATORS, o.mutator, cur.mutator ?? 'none');
  s.skipDrop = true;
  delete s.password;
  if (s.mode === 'duel') {
    s.maxPlayers = 2;
    s.teams = 'ffa';
  } else s.maxPlayers = intIn(o.maxPlayers, MAX_PLAYERS_RANGE, cur.maxPlayers);
  if (s.mode === 'squads' && s.teams === 'ffa') s.teams = '2s';
  s.maxPlayers = Math.min(s.maxPlayers, maxPlayersFor(s.mapId, production));
  return s;
}

/** The settings a new lobby starts from (§14.2 defaults; private lobbies get 2 pauses each). */
export function initialSettings(raw: unknown, production: boolean): LobbySettings {
  const base = defaultSettings({ skipDrop: true });
  const s = sanitizeSettings(raw, base, production);
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (o.pausesPerPlayer === undefined && s.visibility === 'private') s.pausesPerPlayer = 2;
  return s;
}

export const cleanLobbyName = (v: unknown): string | null => cleanChat(v, NET.maxLobbyNameChars);
