// Wire protocol (§22.2, docs/PROTOCOL.md): message ids, JSON control messages and the CMD frame.
//
// One WebSocket per client. Text frames carry JSON control messages (handshake, lobby, chat, rare
// messages); binary frames start with a one-byte type (MSG) and carry the hot path.

import type { BotLevel } from '../data/ai';
import type { FactionId } from '../data/types';
import type { Command } from '../sim/commands';
import type { LobbySettings } from '../sim/settings';
import { readValue, writeValue, type ValueLimits } from './values';
import { Reader, WireError, Writer } from './wire';

/** Bumped on any incompatible change to frames or messages (VIEW_VERSION covers the view shapes). */
export const PROTOCOL_VERSION = 2;

/** Binary frame types (first byte). */
export const MSG = {
  CMD: 1,
  MATCH_INIT: 16,
  FULL_SYNC: 17,
  SNAPSHOT: 18,
} as const;

/** WebSocket close codes (4000–4999 are ours). */
export const CLOSE = {
  /** Service restart: reconnect to the same URL (§22.5). */
  RESTART: 1012,
  VERSION: 4000,
  /** Another device claimed this seat (handoff) or the session connected again. */
  REPLACED: 4001,
  KICKED: 4002,
  PROTOCOL: 4003,
  /** The server is full or draining. */
  UNAVAILABLE: 4004,
  /** The match is over or unknown. */
  MATCH_GONE: 4005,
} as const;

// ------------------------------------------------------------------------------------------ JSON messages
export type DeviceKind = 'desktop' | 'tablet' | 'phone';

export type LobbyFaction = FactionId | 'random';

/** Quick Play queues (§22.3, §18.8). */
export const QUICK_MODES = ['royale', 'classic', 'duel'] as const;
export type QuickMode = (typeof QUICK_MODES)[number];

export type HostAction =
  | { action: 'kick'; slot: number }
  | { action: 'add_bot'; slot: number; level: BotLevel }
  | { action: 'remove_bot'; slot: number }
  | { action: 'lock'; slot: number }
  | { action: 'unlock'; slot: number }
  | { action: 'transfer'; slot: number }
  | { action: 'settings'; settings: Partial<LobbySettings> }
  | { action: 'force_start' };

export type ClientMsg =
  /**
   * `v` must equal PROTOCOL_VERSION and `data` (dataHash(), net/version.ts) the server's: then an older build
   * keeps playing across a redeploy that changed neither (D-NET-9). `build` is informational.
   */
  | { t: 'HELLO'; v: number; build: string; data?: string; device: DeviceKind; session?: string; name?: string }
  | { t: 'PONG'; n: number }
  | { t: 'SET_NAME'; name: string }
  | { t: 'LOBBY_LIST' }
  | { t: 'LOBBY_CREATE'; name: string; settings?: Partial<LobbySettings>; password?: string }
  | { t: 'LOBBY_JOIN'; code: string; password?: string }
  /** Join the fullest Quick Play lobby of that mode, or open one (§22.3). */
  | { t: 'QUICK_PLAY'; mode: QuickMode }
  | { t: 'LOBBY_LEAVE' }
  | { t: 'LOBBY_SLOT'; faction?: LobbyFaction; color?: number; team?: number }
  | { t: 'LOBBY_READY'; ready: boolean }
  | { t: 'LOBBY_CHAT'; text: string }
  | ({ t: 'LOBBY_HOST' } & HostAction)
  | { t: 'REJOIN'; matchId: string; playerId: number; token: string }
  /** LOADING (§3): this client has built its view of the match it is seated in. */
  | { t: 'LOADED' }
  | { t: 'HANDOFF_CREATE' }
  | { t: 'HANDOFF_CLAIM'; code: string }
  | { t: 'LEAVE_MATCH' }
  /** §3.3: from the results of a finished match back to its lobby, which opens again for the first who asks (LOBBY_STATE follows). */
  | { t: 'REMATCH'; matchId: string };

export interface LobbySlot {
  index: number;
  kind: 'open' | 'closed' | 'human' | 'bot';
  name: string;
  faction: LobbyFaction;
  color: number;
  team: number;
  ready: boolean;
  host: boolean;
  botLevel?: BotLevel;
  connected: boolean;
  /** Kept for a player of the last match who is still at its results (§3.3 Rematch). */
  held?: true;
}

export interface LobbyChatLine {
  from: string;
  text: string;
  /** Server time (ms since the lobby opened). */
  at: number;
  system?: boolean;
}

export interface LobbyState {
  id: string;
  code: string;
  name: string;
  /** Settings with the password removed. */
  settings: LobbySettings;
  hasPassword: boolean;
  slots: LobbySlot[];
  /** Your slot index. */
  you: number;
  /** Ms left in the start countdown, or null. */
  countdownMs: number | null;
  /** Ms until the host may force-start (0 = now), or null when not possible. */
  forceStartInMs: number | null;
  chat: LobbyChatLine[];
  /** Quick Play lobbies (no host tools): ms until the lobby starts with bots in the empty slots. */
  quick?: { startsInMs: number };
}

export interface LobbyRow {
  id: string;
  code: string;
  name: string;
  mode: LobbySettings['mode'];
  mapId: string;
  players: number;
  maxPlayers: number;
  locked: boolean;
  inProgress: boolean;
  host: string;
  /** A Quick Play lobby. */
  quick?: boolean;
}

export interface RejoinInfo {
  matchId: string;
  playerId: number;
}

export type ErrorCode =
  | 'bad_message'
  | 'rate_limited'
  | 'not_found'
  | 'full'
  | 'wrong_password'
  | 'not_host'
  | 'in_match'
  | 'not_in_lobby'
  | 'bad_token'
  | 'expired'
  | 'unavailable'
  | 'invalid';

export type ServerMsg =
  | { t: 'WELCOME'; session: string; name: string; rejoin: RejoinInfo | null }
  | { t: 'VERSION_MISMATCH'; v: number; build: string; data: string }
  | { t: 'PING'; n: number; rtt: number }
  | { t: 'ERROR'; code: ErrorCode; msg: string }
  | { t: 'WARNING'; msg: string }
  | { t: 'LOBBY_LIST'; lobbies: LobbyRow[] }
  | { t: 'LOBBY_STATE'; lobby: LobbyState }
  | { t: 'LOBBY_CHAT'; line: LobbyChatLine }
  | { t: 'LOBBY_LEFT'; reason: 'left' | 'kicked' | 'closed' | 'started' }
  | { t: 'MATCH_START'; matchId: string; playerId: number; token: string }
  /** LOADING (§3): the clock waits for these players' clients. An empty list: it starts now. */
  | { t: 'MATCH_LOADING'; matchId: string; waiting: number[] }
  | { t: 'HANDOFF_CODE'; code: string; expiresInMs: number }
  | { t: 'SERVER_MOVING' }
  | { t: 'MATCH_GONE'; matchId: string }
  /** For those still at the results: who waits in the lobby for a rematch. An empty list: nobody any more. */
  | { t: 'REMATCH'; matchId: string; names: string[] };

// ------------------------------------------------------------------------------------------ CMD frame
/** Limits for decoding commands from clients (the sanitizer then enforces each command's shape). */
export const COMMAND_LIMITS: ValueLimits = { maxDepth: 6, maxStringBytes: 1024, maxItems: 1024 };

export interface CommandBatch {
  /** Sequence number of the first command; the others follow consecutively. */
  seq: number;
  cmds: Command[];
}

/** CMD frame: [u8 CMD][varuint firstSeq][varuint count][value]×count. No string table: each frame stands alone. */
export function encodeCommands(seq: number, cmds: readonly Command[]): Uint8Array {
  const w = new Writer(64 + cmds.length * 32);
  w.u8(MSG.CMD);
  w.varuint(seq);
  w.varuint(cmds.length);
  for (const c of cmds) writeValue(w, c, null);
  return w.finish();
}

/** Decode a CMD frame into raw values (sanitize each before use). Throws WireError. */
export function decodeCommands(frame: Uint8Array, maxCommands: number): { seq: number; cmds: unknown[] } {
  const r = new Reader(frame);
  if (r.u8() !== MSG.CMD) throw new WireError('Not a CMD frame');
  const seq = r.varuint();
  const n = r.varuint();
  if (n > maxCommands) throw new WireError(`Too many commands in one frame: ${n}`);
  const cmds: unknown[] = [];
  for (let i = 0; i < n; i++) cmds.push(readValue(r, null, COMMAND_LIMITS));
  if (!r.done) throw new WireError('Trailing bytes in CMD frame');
  return { seq, cmds };
}

/** First byte of a binary frame (−1 when empty). */
export function frameType(frame: Uint8Array): number {
  return frame.length ? frame[0] : -1;
}
