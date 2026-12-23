// Lobby settings from clients (§14.2): every field checked against its allowed options; anything else keeps
// the current value. The option lists, the map list for "Random" and each map's player limits live in shared
// data/lobby.ts, which the lobby screen uses too.
import { NET } from '@fallpoint/shared/data/net';
import { cleanChat } from '@fallpoint/shared/net/sanitize';
import { GRACE_RANGE, LOBBY_OPTIONS, LOCATOR_RANGE, lobbyMaps, MAX_PLAYERS_RANGE, maxPlayersFor, PAUSES_RANGE } from '@fallpoint/shared/data/lobby';
import type { QuickMode } from '@fallpoint/shared/net/protocol';
import { defaultSettings, type LobbySettings } from '@fallpoint/shared/sim/settings';

const O = LOBBY_OPTIONS;
/** Quick Play fills at most this many seats (more is a long wait for the last ones). */
const QUICK_MAX_PLAYERS = 8;
export { GRACE_RANGE, LOCATOR_RANGE, lobbyMaps, MAX_PLAYERS_RANGE, maxPlayersFor };

const pick = <T>(options: readonly T[], v: unknown, cur: T): T => (options.includes(v as T) ? (v as T) : cur);
const bool = (v: unknown, cur: boolean): boolean => (typeof v === 'boolean' ? v : cur);
function intIn(v: unknown, [min, max]: readonly [number, number], cur: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : cur;
}

/**
 * Apply a client's settings change to `cur`. Mode presets (§14.1): Duel is 2 players FFA; Squads needs teams.
 * Every match begins with the drop phase; only a dev or test server skips it when asked to.
 */
export function sanitizeSettings(raw: unknown, cur: LobbySettings, production: boolean): LobbySettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const maps = lobbyMaps(production);
  const s: LobbySettings = { ...cur };
  s.mode = pick(O.mode, o.mode, cur.mode);
  if (typeof o.mapId === 'string' && (o.mapId === 'random' || maps.some((m) => m.id === o.mapId))) s.mapId = o.mapId;
  s.teams = pick(O.teams, o.teams, cur.teams);
  s.startingResources = pick(O.startingResources, o.startingResources, cur.startingResources);
  s.graceSec = intIn(o.graceSec, GRACE_RANGE, cur.graceSec);
  s.locatorIntervalSec = intIn(o.locatorIntervalSec, LOCATOR_RANGE, cur.locatorIntervalSec);
  s.exposure = bool(o.exposure, cur.exposure);
  s.orbitalCaches = pick(O.orbitalCaches, o.orbitalCaches, cur.orbitalCaches);
  s.surges = bool(o.surges, cur.surges);
  s.afterlifeVote = bool(o.afterlifeVote, cur.afterlifeVote);
  s.superweapons = bool(o.superweapons, cur.superweapons);
  s.exileProtocol = bool(o.exileProtocol, cur.exileProtocol);
  s.mostWanted = bool(o.mostWanted, cur.mostWanted);
  s.battleSmoke = bool(o.battleSmoke, cur.battleSmoke);
  s.medals = bool(o.medals, cur.medals);
  s.dropIntel = pick(O.dropIntel, o.dropIntel, cur.dropIntel);
  s.uniqueFactions = bool(o.uniqueFactions, cur.uniqueFactions);
  s.fog = pick(O.fog, o.fog, cur.fog);
  s.unitCapPct = pick(O.unitCapPct, o.unitCapPct, cur.unitCapPct);
  s.gameSpeed = pick(O.gameSpeed, o.gameSpeed, cur.gameSpeed);
  s.fillBots = pick(O.fillBots, o.fillBots, cur.fillBots);
  s.spectators = bool(o.spectators, cur.spectators);
  s.spectatorDelaySec = pick(O.spectatorDelaySec, o.spectatorDelaySec, cur.spectatorDelaySec);
  s.pausesPerPlayer = intIn(o.pausesPerPlayer, PAUSES_RANGE, cur.pausesPerPlayer);
  s.caretakerMin = pick(O.caretakerMin, o.caretakerMin, cur.caretakerMin);
  s.abandonMin = pick(O.abandonMin, o.abandonMin, cur.abandonMin);
  s.visibility = pick(O.visibility, o.visibility, cur.visibility);
  s.mutator = pick(O.mutator, o.mutator, cur.mutator ?? 'none');
  s.skipDrop = !production && bool(o.skipDrop, !!cur.skipDrop);
  delete s.password;
  if (s.mode === 'duel') {
    s.maxPlayers = 2;
    s.teams = 'ffa';
  } else s.maxPlayers = intIn(o.maxPlayers, MAX_PLAYERS_RANGE, cur.maxPlayers);
  if (s.mode === 'squads' && s.teams === 'ffa') s.teams = '2s';
  s.maxPlayers = Math.min(s.maxPlayers, maxPlayersFor(s.mapId, production));
  return s;
}

/** Quick Play lobbies (§22.3): public, Random map, as many players as the map pool takes (Duel: 2), Normal bots fill. */
export function quickSettings(mode: QuickMode, production: boolean): LobbySettings {
  const base = defaultSettings({ mode, fillBots: 'normal', visibility: 'public', mapId: 'random' });
  const s = sanitizeSettings({}, base, production);
  if (mode !== 'duel') s.maxPlayers = Math.min(QUICK_MAX_PLAYERS, maxPlayersFor('random', production));
  return s;
}

/** The settings a new lobby starts from (§14.2 defaults; private lobbies get 2 pauses each). */
export function initialSettings(raw: unknown, production: boolean): LobbySettings {
  const s = sanitizeSettings(raw, defaultSettings(), production);
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (o.pausesPerPlayer === undefined && s.visibility === 'private') s.pausesPerPlayer = 2;
  return s;
}

export const cleanLobbyName = (v: unknown): string | null => cleanChat(v, NET.maxLobbyNameChars);
