// Skirmish setup (§14 lobby settings → offline match vs AI, §18.8 "Skirmish") and the URL test hooks
// (?skirmish=1&map=sandbox&bots=1&seed=123, ?bench=1000).
import { FACTION_IDS, allMapDefs, defaultSettings, mapDef, type FactionId, type MatchInit, type PlayerInit, type StartingResources } from '@fallpoint/shared';
import { randomFaction } from '@fallpoint/shared/data/lobby';
import type { LocalMatchConfig } from '../net/protocol';
import type { KeyValueStore } from './settings';

export type BotLevel = 'easy' | 'normal' | 'hard' | 'brutal';

export interface SkirmishSetup {
  mapId: string;
  /** Number of AI opponents (1–7, capped by the map's max players). */
  bots: number;
  faction: FactionId | 'random';
  botLevel: BotLevel;
  /** Rule set: Royale (BR extras) or Classic Conquest (§14.1). */
  mode: 'royale' | 'classic';
  fog: 'standard' | 'explored' | 'off';
  /** Skip the drop phase (cores auto-placed, §4.3 rule 5). Off by default since M3 (the Orbital View, §4.1). */
  skipDrop: boolean;
  /** Grace period seconds (§14.2: 3:00–10:00; 0 allowed for sandbox testing via URL). */
  graceSec: number;
  startingResources: StartingResources;
  playerName: string;
}

export const DEFAULT_SKIRMISH: SkirmishSetup = {
  mapId: 'scrapyard_bowl',
  bots: 1,
  faction: 'plunder',
  botLevel: 'normal',
  mode: 'royale',
  fog: 'standard',
  skipDrop: false,
  graceSec: 300,
  startingResources: 'normal',
  playerName: 'Commander',
};

export const GRACE_OPTIONS = [180, 240, 300, 360, 420, 480, 540, 600];
export const BOT_LEVELS: BotLevel[] = ['easy', 'normal', 'hard', 'brutal'];
const SKIRMISH_KEY = 'fallpoint.skirmish.v2';
/** v1 was saved while the drop phase had no UI (skipped by default): everything carries over except skipDrop. */
const LEGACY_SKIRMISH_KEY = 'fallpoint.skirmish.v1';

/** Maps offered in the picker: every registered map (the sandbox included for M1). */
export function skirmishMaps(): { id: string; name: string; maxPlayers: number; size: string }[] {
  return allMapDefs().map((m) => ({ id: m.id, name: m.name, maxPlayers: m.players.max, size: `${m.width}×${m.height}` }));
}

export function maxBotsFor(mapId: string): number {
  try {
    return Math.max(1, Math.min(7, mapDef(mapId).players.max - 1));
  } catch {
    return 1;
  }
}

/** Small deterministic PRNG for setup choices (bot factions) so a seed reproduces the lobby. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomSeed(): number {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) return crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
  return Math.floor(Math.random() * 0x7fffffff);
}

const BOT_NAMES = ['Vex', 'Halcyon', 'Rook', 'Marrow', 'Ostrava', 'Kestrel', 'Tarn', 'Brine', 'Quill', 'Sable', 'Juno'];

/** Build the offline match config: player 0 is you, players 1..n are bots (FFA, one team each). */
export function skirmishToConfig(setup: SkirmishSetup, seed: number): LocalMatchConfig {
  const rnd = mulberry32(seed ^ 0x5eed);
  let mapId = setup.mapId;
  try {
    mapDef(mapId);
  } catch {
    mapId = DEFAULT_SKIRMISH.mapId;
  }
  const md = mapDef(mapId);
  const bots = Math.max(1, Math.min(setup.bots, maxBotsFor(mapId)));
  const taken = new Set<FactionId>();
  const pick = (f: FactionId | 'random' = 'random'): FactionId => {
    const p = f === 'random' ? randomFaction(taken, rnd) : f;
    taken.add(p);
    return p;
  };
  const players: PlayerInit[] = [{ id: 0, name: setup.playerName || 'Commander', faction: pick(setup.faction), team: 0, color: 0 }];
  for (let i = 1; i <= bots; i++) {
    players.push({ id: i, name: `${BOT_NAMES[(i - 1 + Math.floor(rnd() * BOT_NAMES.length)) % BOT_NAMES.length]} (AI)`, faction: pick(), team: i, color: i, isBot: true, botLevel: setup.botLevel });
  }
  const settings = defaultSettings({
    mode: setup.mode,
    mapId,
    maxPlayers: players.length,
    teams: 'ffa',
    startingResources: setup.startingResources,
    graceSec: Math.max(0, Math.min(600, Math.round(setup.graceSec))),
    fog: setup.fog,
    skipDrop: setup.skipDrop,
    superweapons: md.sizeClass !== 'S',
    pausesPerPlayer: 3,
    visibility: 'private',
  });
  const init: MatchInit = { seed, mapId, settings, players };
  return { init, you: 0, bots: true };
}

/** The same players and rules on the same map once more (§3.3 Rematch): only the seed changes. */
export function rematchConfig(config: LocalMatchConfig, seed = randomSeed()): LocalMatchConfig {
  return { ...config, init: { ...config.init, seed } };
}

/** URL hooks for testing (§ task: ?skirmish=1&map=sandbox&bots=1&seed=123; ?bench=1000). */
export interface UrlLaunch {
  skirmish: boolean;
  bench: number;
  seed: number | null;
  setup: Partial<SkirmishSetup>;
  /** Force the main-thread runner (debugging, environments without module workers). */
  noWorker: boolean;
  speed: 1 | 2 | 4;
}

export function parseUrlLaunch(search: string): UrlLaunch {
  const q = new URLSearchParams(search);
  const num = (k: string) => {
    const v = q.get(k);
    if (v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const setup: Partial<SkirmishSetup> = {};
  const map = q.get('map');
  if (map) setup.mapId = map;
  const bots = num('bots');
  if (bots !== null) setup.bots = Math.max(1, Math.min(7, Math.floor(bots)));
  const faction = q.get('faction');
  if (faction && (FACTION_IDS as readonly string[]).includes(faction)) setup.faction = faction as FactionId;
  const level = q.get('level');
  if (level && (BOT_LEVELS as string[]).includes(level)) setup.botLevel = level as BotLevel;
  const mode = q.get('mode');
  if (mode === 'royale' || mode === 'classic') setup.mode = mode;
  const fog = q.get('fog');
  if (fog === 'standard' || fog === 'explored' || fog === 'off') setup.fog = fog;
  const grace = num('grace');
  if (grace !== null) setup.graceSec = grace;
  const drop = q.get('drop');
  if (drop === '1') setup.skipDrop = false;
  else if (drop === '0') setup.skipDrop = true;
  const speed = num('speed');
  return {
    skirmish: q.get('skirmish') === '1',
    bench: Math.max(0, Math.floor(num('bench') ?? 0)),
    seed: num('seed'),
    setup,
    noWorker: q.get('worker') === '0',
    speed: speed === 2 || speed === 4 ? speed : 1,
  };
}

export function loadSkirmishSetup(store: KeyValueStore | null = safeLocalStorage()): SkirmishSetup {
  try {
    const raw = store?.getItem(SKIRMISH_KEY);
    let s: Partial<SkirmishSetup> = raw ? (JSON.parse(raw) as Partial<SkirmishSetup>) : {};
    if (!raw) {
      const old = store?.getItem(LEGACY_SKIRMISH_KEY);
      if (old) {
        s = JSON.parse(old) as Partial<SkirmishSetup>;
        delete s.skipDrop;
      }
    }
    const out = { ...DEFAULT_SKIRMISH };
    for (const k of Object.keys(DEFAULT_SKIRMISH) as (keyof SkirmishSetup)[]) {
      if (s[k] !== undefined && typeof s[k] === typeof DEFAULT_SKIRMISH[k]) (out as Record<string, unknown>)[k] = s[k];
    }
    return out;
  } catch {
    return { ...DEFAULT_SKIRMISH };
  }
}

export function saveSkirmishSetup(s: SkirmishSetup, store: KeyValueStore | null = safeLocalStorage()): void {
  try {
    store?.setItem(SKIRMISH_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

function safeLocalStorage(): KeyValueStore | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}
