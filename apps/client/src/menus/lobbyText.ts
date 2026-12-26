// Labels and option lists for the online screens (§14.2, §18.8). Pure functions, so the lobby screens stay thin
// and this file is unit-tested. Option lists come from shared data/lobby.ts, the same lists the server accepts.
import { FACTIONS, FACTION_IDS, mapDef, type FactionDef, type FactionId, type MapDef } from '@fallpoint/shared';
import { GRACE_STEPS_SEC, LOBBY_OPTIONS, LOCATOR_RANGE, lobbyMaps, MAX_PLAYERS_RANGE, maxPlayersFor, PAUSES_RANGE } from '@fallpoint/shared/data/lobby';
import { paletteHex, PLAYER_RAMPS, rampById } from '@fallpoint/shared/data/palette';
import type { LobbyFaction, LobbyRow, LobbySlot, LobbyState } from '@fallpoint/shared/net/protocol';
import { cachesOn } from '@fallpoint/shared/sim/royale/caches';
import { brExtrasEnabled, type GameMode, type LobbySettings } from '@fallpoint/shared/sim/settings';

/** Production builds talk to a production server, which offers only the real maps (no sandbox). */
const PRODUCTION = import.meta.env?.PROD === true;

/** Modes a lobby offers (§14.2; Skirmish is the offline menu entry). */
export const LOBBY_MODES: readonly GameMode[] = ['royale', 'squads', 'classic', 'duel', 'custom'];

const MODE_NAMES: Record<GameMode, string> = {
  royale: 'Royale',
  squads: 'Squads Royale',
  classic: 'Classic Conquest',
  duel: 'Duel',
  skirmish: 'Skirmish',
  custom: 'Custom',
};

export const modeName = (m: GameMode): string => MODE_NAMES[m] ?? m;

/** How hard a faction is to play, and whether its own army is still to come. */
export const difficultyText = (f: Pick<FactionDef, 'difficulty' | 'roster'>): string => `Difficulty ${'*'.repeat(f.difficulty)}${f.roster.length ? '' : '  - common units only for now'}`;

export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The maps this client's server offers (Random first). */
export function lobbyMapIds(production = PRODUCTION): string[] {
  return ['random', ...lobbyMaps(production).map((m) => m.id)];
}

export function mapInfo(id: string): MapDef | null {
  if (id === 'random') return null;
  try {
    return mapDef(id);
  } catch {
    return null;
  }
}

export function mapName(id: string): string {
  return id === 'random' ? 'Random' : (mapInfo(id)?.name ?? id);
}

/** "Small 96x96, 2-4 players" (or the random pool). */
export function mapBlurb(id: string, production = PRODUCTION): string {
  const m = mapInfo(id);
  if (!m) return `Fits the players (up to ${maxPlayersFor('random', production)})`;
  const size = { S: 'Small', M: 'Medium', L: 'Large', XL: 'Huge' }[m.sizeClass] ?? m.sizeClass;
  return `${size} ${m.width}x${m.height}  ${m.players.recommended[0]}-${m.players.max} players`;
}

export function maxPlayersOptions(mapId: string, production = PRODUCTION): number[] {
  const max = maxPlayersFor(mapId, production);
  const out: number[] = [];
  for (let n = MAX_PLAYERS_RANGE[0]; n <= max; n++) out.push(n);
  return out;
}

// ------------------------------------------------------------------------------------------ settings rows
export interface SettingRow {
  key: keyof LobbySettings;
  label: string;
  options: readonly unknown[];
  format: (v: unknown) => string;
  /** Left out where it changes nothing: the mode fixes it, or has no use for it (§14.1). */
  unused?: (s: LobbySettings) => boolean;
}

const onOff = (v: unknown) => (v ? 'On' : 'Off');
const titled = (v: unknown) => {
  const s = String(v);
  return s.charAt(0).toUpperCase() + s.slice(1);
};
/** Classic Conquest and Duels have none of the battle-royale extras (§3.2). */
const classic = (s: LobbySettings) => !brExtrasEnabled(s);
const TEAMS: Record<string, string> = { ffa: 'Free for all', '2s': 'Teams of 2', '3s': 'Teams of 3', '4s': 'Teams of 4', custom: 'Custom teams' };
const INTEL: Record<string, string> = { hidden: 'Hidden', flares: 'Anonymous flares', full: 'Full' };
const FOG: Record<string, string> = { standard: 'Standard', explored: 'Explored map', off: 'Off' };

const range = (lo: number, hi: number, step = 1): number[] => {
  const out: number[] = [];
  for (let v = lo; v <= hi; v += step) out.push(v);
  return out;
};

/**
 * Every §14.2 setting, in the table's order, after Mode / Map / Max players (which the screens show on their own
 * rows because their options depend on each other).
 */
export function settingRows(): SettingRow[] {
  const O = LOBBY_OPTIONS;
  return [
    { key: 'teams', label: 'Teams', options: O.teams, format: (v) => TEAMS[v as string] ?? String(v), unused: (s) => s.mode === 'duel' },
    { key: 'startingResources', label: 'Starting resources', options: O.startingResources, format: titled },
    { key: 'graceSec', label: 'Grace period', options: GRACE_STEPS_SEC, format: (v) => clock(v as number) },
    { key: 'locatorIntervalSec', label: 'Locator interval', options: range(LOCATOR_RANGE[0], LOCATOR_RANGE[1], 30), format: (v) => clock(v as number) },
    { key: 'exposure', label: 'Exposure', options: [false, true], format: onOff },
    { key: 'orbitalCaches', label: 'Orbital Caches', options: O.orbitalCaches, format: titled, unused: classic },
    { key: 'surges', label: 'Power Surges', options: [false, true], format: onOff, unused: classic },
    { key: 'afterlifeVote', label: 'Afterlife Vote', options: [false, true], format: onOff, unused: (s) => !cachesOn(s) },
    { key: 'superweapons', label: 'Superweapons', options: [false, true], format: onOff },
    { key: 'exileProtocol', label: 'Exile Protocol', options: [false, true], format: onOff },
    { key: 'mostWanted', label: 'Most Wanted', options: [false, true], format: onOff, unused: classic },
    { key: 'battleSmoke', label: 'Battle Smoke', options: [false, true], format: onOff, unused: classic },
    { key: 'medals', label: 'Medals', options: [false, true], format: onOff },
    { key: 'dropIntel', label: 'Drop intel', options: O.dropIntel, format: (v) => INTEL[v as string] ?? String(v) },
    { key: 'uniqueFactions', label: 'Unique factions', options: [false, true], format: onOff },
    { key: 'fog', label: 'Fog of war', options: O.fog, format: (v) => FOG[v as string] ?? String(v) },
    { key: 'unitCapPct', label: 'Unit cap', options: O.unitCapPct, format: (v) => `${v as number}%` },
    { key: 'gameSpeed', label: 'Game speed', options: O.gameSpeed, format: (v) => `${(v as number).toFixed(2).replace(/0$/, '')}x` },
    { key: 'fillBots', label: 'Fill with bots', options: O.fillBots, format: titled },
    { key: 'spectators', label: 'Spectators', options: [false, true], format: onOff },
    { key: 'spectatorDelaySec', label: 'Spectator delay', options: O.spectatorDelaySec, format: (v) => `${v as number} s`, unused: (s) => !s.spectators },
    { key: 'pausesPerPlayer', label: 'Pauses per player', options: range(PAUSES_RANGE[0], PAUSES_RANGE[1]), format: String },
    { key: 'caretakerMin', label: 'Caretaker AI after', options: O.caretakerMin, format: (v) => `${v as number} min` },
    { key: 'abandonMin', label: 'Abandon after', options: O.abandonMin, format: (v) => ((v as number) === 0 ? 'Never' : `${v as number} min`) },
    { key: 'visibility', label: 'Visibility', options: O.visibility, format: (v) => (v === 'private' ? 'Private (code only)' : 'Public') },
  ];
}

/** The rows that change something in a match with these settings. */
export function rowsFor(s: LobbySettings): SettingRow[] {
  return settingRows().filter((r) => !r.unused?.(s));
}

// ------------------------------------------------------------------------------------------ slots
export const FACTION_CHOICES: readonly LobbyFaction[] = [...(FACTION_IDS as readonly FactionId[]), 'random'];

export function factionName(f: LobbyFaction): string {
  return f === 'random' ? 'Random' : (FACTIONS[f]?.name ?? f);
}

/** Display colour of a slot colour (the ramp's bright mid shade) and its name. */
export function colorHex(color: number): string {
  return paletteHex(rampById(color).indices[2]);
}

export function colorName(color: number): string {
  return rampById(color).name;
}

export const COLOR_COUNT = PLAYER_RAMPS.length;

/** The next colour after `from` (direction ±1) nobody else in the lobby uses, or null. */
export function nextFreeColor(l: LobbyState, from: number, dir: 1 | -1): number | null {
  const used = new Set(l.slots.filter((s) => s.index !== l.you && (s.kind === 'human' || s.kind === 'bot')).map((s) => s.color));
  for (let k = 1; k <= COLOR_COUNT; k++) {
    const c = (((from + dir * k) % COLOR_COUNT) + COLOR_COUNT) % COLOR_COUNT;
    if (!used.has(c)) return c;
  }
  return null;
}

/** Factions another player already holds (Unique factions on). */
export function takenFactions(l: LobbyState): Set<LobbyFaction> {
  const out = new Set<LobbyFaction>();
  if (!l.settings.uniqueFactions) return out;
  for (const s of l.slots) if (s.index !== l.you && (s.kind === 'human' || s.kind === 'bot') && s.faction !== 'random') out.add(s.faction);
  return out;
}

export function slotLabel(s: LobbySlot): string {
  switch (s.kind) {
    case 'open':
      return 'Open';
    case 'closed':
      return 'Locked';
    case 'bot':
      return `${s.name}${s.botLevel ? ` ${titled(s.botLevel)}` : ''}`;
    case 'human':
      return s.name;
  }
}

/** What else a row says about its player. */
export function slotTags(l: LobbyState, s: LobbySlot): string {
  if (s.kind !== 'human' && s.kind !== 'bot') return '';
  const link = s.held ? 'At the results' : s.connected ? '' : 'Link lost';
  return [s.host && !l.quick ? 'Host' : '', link, l.settings.teams === 'ffa' ? '' : `Team ${s.team + 1}`].filter(Boolean).join('  ');
}

/** The button at the results of an online match (§3.3): how many are back in the lobby already. */
export const rematchLabel = (names: readonly string[]): string => (names.length ? `Rematch (${names.length})` : 'Rematch');

export function rematchNews(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} wants a rematch`;
  return `${names.length === 2 ? names.join(' and ') : `${names.length} players`} want a rematch`;
}

export interface LobbyCounts {
  players: number;
  humans: number;
  ready: number;
  open: number;
}

export function lobbyCounts(l: LobbyState): LobbyCounts {
  let players = 0;
  let humans = 0;
  let ready = 0;
  let open = 0;
  for (const s of l.slots) {
    if (s.kind === 'human') {
      humans++;
      players++;
      if (s.ready) ready++;
    } else if (s.kind === 'bot') players++;
    else if (s.kind === 'open') open++;
  }
  return { players, humans, ready, open };
}

/** What the lobby waits for, in one line (the READY area). */
export function lobbyStatus(l: LobbyState): string {
  if (l.countdownMs !== null) return `Starting in ${Math.max(1, Math.ceil(l.countdownMs / 1000))}`;
  const c = lobbyCounts(l);
  const fill = l.settings.fillBots !== 'off';
  const total = fill ? c.players + c.open : c.players;
  if (total < 2) return fill ? 'Open a slot for a bot or a player' : 'Waiting for players (add a bot to play now)';
  const late = l.slots.filter((s) => s.held);
  if (late.length && c.ready + late.length === c.humans) return `Waiting for ${late.length === 1 ? late[0].name : `${late.length} players`}`;
  if (c.ready < c.humans) return `${c.ready} of ${c.humans} ready`;
  return 'Everyone is ready';
}

/** One row of the lobby browser, as text columns. */
export function lobbyRowColumns(r: LobbyRow): { name: string; mode: string; map: string; players: string } {
  return { name: r.name, mode: modeName(r.mode), map: mapName(r.mapId), players: `${r.players}/${r.maxPlayers}` };
}

/** Link that opens the lobby on another device (§22.3: /join/ABC123). */
export function joinLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/join/${code}`;
}

/** Link the handoff QR encodes: opening it claims the seat (§22.4). */
export function handoffLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/?handoff=${code}`;
}

