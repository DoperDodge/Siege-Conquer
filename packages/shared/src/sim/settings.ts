// Lobby settings (§14.2).
import type { StartingResources } from '../data/constants';
import { GRACE_DEFAULT_SEC, LOCATOR_INTERVAL_DEFAULT_SEC } from '../data/constants';

export type GameMode = 'royale' | 'squads' | 'classic' | 'duel' | 'skirmish' | 'custom';

export interface LobbySettings {
  mode: GameMode;
  mapId: string; // map id or 'random'
  maxPlayers: number;
  teams: 'ffa' | '2s' | '3s' | '4s' | 'custom';
  startingResources: StartingResources;
  graceSec: number;
  locatorIntervalSec: number;
  exposure: boolean;
  orbitalCaches: 'off' | 'low' | 'normal' | 'high';
  superweapons: boolean;
  exileProtocol: boolean;
  mostWanted: boolean;
  battleSmoke: boolean;
  /** Medals for special deeds (docs/IDEAS.md #3). */
  medals: boolean;
  /** Overcharge Surges at Derricks (docs/IDEAS.md #1). */
  surges: boolean;
  /** Those who are out vote on where the next Orbital Cache lands (docs/IDEAS.md #2). */
  afterlifeVote: boolean;
  dropIntel: 'hidden' | 'flares' | 'full';
  uniqueFactions: boolean;
  fog: 'standard' | 'explored' | 'off';
  unitCapPct: 50 | 75 | 100 | 150;
  gameSpeed: 0.75 | 1 | 1.25;
  fillBots: 'off' | 'easy' | 'normal' | 'hard';
  spectators: boolean;
  spectatorDelaySec: 0 | 30 | 120;
  pausesPerPlayer: number;
  caretakerMin: 1 | 3 | 5;
  abandonMin: 5 | 10 | 20 | 0; // 0 = never
  visibility: 'public' | 'private';
  password?: string;
  /** EXT (§27 mutators): optional playlist mutator. */
  mutator?: 'none' | 'gold_rush' | 'blackout' | 'tiny_titans' | 'fog_party';
  /** EXT: skip drop phase (sandbox/tests): cores are auto-placed. */
  skipDrop?: boolean;
}

export function defaultSettings(overrides: Partial<LobbySettings> = {}): LobbySettings {
  return {
    mode: 'royale',
    mapId: 'random',
    maxPlayers: 4,
    teams: 'ffa',
    startingResources: 'normal',
    graceSec: GRACE_DEFAULT_SEC,
    locatorIntervalSec: LOCATOR_INTERVAL_DEFAULT_SEC,
    exposure: false,
    orbitalCaches: 'normal',
    superweapons: true,
    exileProtocol: true,
    mostWanted: true,
    battleSmoke: true,
    medals: true,
    surges: true,
    afterlifeVote: true,
    dropIntel: 'hidden',
    uniqueFactions: false,
    fog: 'standard',
    unitCapPct: 100,
    gameSpeed: 1,
    fillBots: 'off',
    spectators: true,
    spectatorDelaySec: 120,
    pausesPerPlayer: 0,
    caretakerMin: 3,
    abandonMin: 10,
    visibility: 'public',
    mutator: 'none',
    ...overrides,
  };
}

/** Modes that enable the battle-royale extras (§14.1). */
export function brExtrasEnabled(s: LobbySettings): boolean {
  return s.mode === 'royale' || s.mode === 'squads' || s.mode === 'skirmish' || s.mode === 'custom';
}
