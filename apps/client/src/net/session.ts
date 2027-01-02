// Online identity and rejoin bookkeeping kept in localStorage (§22.4).
//
// - The guest session key (WELCOME.session) is sent in every HELLO, so a reload or a reconnect finds the
//   same nickname, lobby slot and match seat.
// - The match record {matchId, playerId, token, serverUrl, savedAt} is what §22.4 asks the client to keep.
//   `savedAt` is refreshed while connected, so `now − savedAt` approximates the time since the disconnect:
//   the Rejoin banner shows (and a reload auto-rejoins) while it is under NET.rejoinWindowMs.
import { NET } from '@fallpoint/shared/data/net';

/** localStorage, or a Map-backed fake in tests. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const SESSION_KEY = 'fallpoint.session.v1';
export const MATCH_KEY = 'fallpoint.match.v1';

export interface StoredMatch {
  matchId: string;
  playerId: number;
  token: string;
  serverUrl: string;
  savedAt: number;
  /** The player chose "Leave match": offer Rejoin on the banner, but don't auto-rejoin on reload. */
  left?: boolean;
}

/** localStorage when available (null in private modes that throw, and outside browsers). */
export function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSessionKey(store: StorageLike | null = browserStorage()): string | null {
  try {
    const k = store?.getItem(SESSION_KEY) ?? null;
    return k && /^[A-Za-z0-9_-]{8,64}$/.test(k) ? k : null;
  } catch {
    return null;
  }
}

export function saveSessionKey(key: string, store: StorageLike | null = browserStorage()): void {
  try {
    store?.setItem(SESSION_KEY, key);
  } catch {
    // Private mode / quota: the session simply won't survive a reload.
  }
}

export function loadStoredMatch(store: StorageLike | null = browserStorage()): StoredMatch | null {
  try {
    const raw = store?.getItem(MATCH_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredMatch>;
    if (typeof v.matchId !== 'string' || typeof v.playerId !== 'number' || typeof v.token !== 'string' || typeof v.savedAt !== 'number') return null;
    return { matchId: v.matchId, playerId: v.playerId, token: v.token, serverUrl: typeof v.serverUrl === 'string' ? v.serverUrl : '', savedAt: v.savedAt, left: v.left === true };
  } catch {
    return null;
  }
}

export function saveStoredMatch(m: StoredMatch, store: StorageLike | null = browserStorage()): void {
  try {
    store?.setItem(MATCH_KEY, JSON.stringify(m));
  } catch {
    // ignore (see saveSessionKey)
  }
}

export function clearStoredMatch(store: StorageLike | null = browserStorage()): void {
  try {
    store?.removeItem(MATCH_KEY);
  } catch {
    // ignore
  }
}

/** A stored seat is worth offering while the disconnect is younger than the rejoin window (§22.4). */
export function rejoinable(m: StoredMatch | null, now: number, serverUrl?: string): m is StoredMatch {
  if (!m) return false;
  if (serverUrl !== undefined && m.serverUrl && m.serverUrl !== serverUrl) return false;
  return now - m.savedAt < NET.rejoinWindowMs;
}

/**
 * WebSocket URL of the game server: same origin at /ws (the Express server serves the client, and Vite's dev
 * server proxies /ws). `?server=` overrides it (ws://host:port/ws, or host:port).
 */
export function serverWsUrl(loc: { protocol: string; host: string; search: string }): string {
  const o = new URLSearchParams(loc.search).get('server');
  if (o) {
    if (/^wss?:\/\//.test(o)) return o;
    return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${o.replace(/\/+$/, '')}/ws`;
  }
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;
}

/** HTTP origin matching a WebSocket URL (for /healthz probes). */
export function httpOrigin(wsUrl: string): string {
  return wsUrl.replace(/^ws/, 'http').replace(/\/ws$/, '');
}

/** `/join/ABC123` or `?join=ABC123` → the code (normalized), else null. */
export function joinCodeFromUrl(loc: { pathname: string; search: string }): string | null {
  const m = /^\/join\/([A-Za-z0-9-]{4,12})\/?$/.exec(loc.pathname);
  const raw = m ? m[1] : new URLSearchParams(loc.search).get('join');
  return raw ? normalizeCode(raw) : null;
}

/** `?handoff=ABC123` (the QR code on the old device) → the code, else null. */
export function handoffCodeFromUrl(loc: { search: string }): string | null {
  const raw = new URLSearchParams(loc.search).get('handoff');
  return raw ? normalizeCode(raw) : null;
}

/** Uppercase, without spaces or dashes; null unless it is a well-formed code (alphabet of NET.codeAlphabet). */
export function normalizeCode(raw: string): string | null {
  const c = raw.toUpperCase().replace(/[\s-]/g, '');
  if (c.length !== NET.codeLength) return null;
  for (const ch of c) if (!NET.codeAlphabet.includes(ch)) return null;
  return c;
}
