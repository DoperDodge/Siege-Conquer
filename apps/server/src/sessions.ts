// Guest sessions (§22.7 "guest-first: nickname + device token"). The client keeps a random session key in
// localStorage and sends it in HELLO; the store holds only its SHA-256, with the nickname, the lobby the
// session sits in and the match seat it holds (WELCOME's rejoin offer, REJOIN without a token).
import { NET } from '@fallpoint/shared/data/net';
import { cleanChat } from '@fallpoint/shared/net/sanitize';
import { keys, type Store } from './persist/store';
import { hashToken, newToken } from './tokens';

export interface SessionRec {
  name: string;
  lobbyId: string | null;
  match: { matchId: string; pid: number } | null;
  createdAt: number;
}

export interface OpenedSession {
  /** The secret key (sent back in WELCOME only). */
  key: string;
  /** Its hash: the id everything else uses. */
  id: string;
  rec: SessionRec;
}

const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

export const cleanName = (v: unknown): string | null => cleanChat(v, NET.maxNameChars);

function parse(raw: string): SessionRec | null {
  try {
    const r = JSON.parse(raw) as SessionRec;
    return typeof r.name === 'string' ? { name: r.name, lobbyId: r.lobbyId ?? null, match: r.match ?? null, createdAt: r.createdAt ?? 0 } : null;
  } catch {
    return null;
  }
}

export class Sessions {
  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * The session for a HELLO: the stored one for a known key, a new record for an unknown but well-formed key
   * (expired, or an in-memory store after a restart), or a new key.
   */
  async open(key: unknown, name: unknown): Promise<OpenedSession> {
    const k = typeof key === 'string' && KEY_RE.test(key) ? key : newToken();
    const id = hashToken(k);
    const raw = await this.store.getString(keys.session(id));
    const rec = (raw && parse(raw)) || { name: '', lobbyId: null, match: null, createdAt: this.now() };
    rec.name = cleanName(name) ?? (rec.name || `Commander ${100 + Math.floor(Math.random() * 900)}`);
    await this.save(id, rec);
    return { key: k, id, rec };
  }

  async get(id: string): Promise<SessionRec | null> {
    const raw = await this.store.getString(keys.session(id));
    return raw ? parse(raw) : null;
  }

  async save(id: string, rec: SessionRec): Promise<void> {
    await this.store.set(keys.session(id), JSON.stringify(rec), NET.sessionTtlMs);
  }

  /** Read-modify-write another session's record (a lobby start, a handoff). */
  async update(id: string, fn: (rec: SessionRec) => void): Promise<SessionRec | null> {
    const rec = await this.get(id);
    if (!rec) return null;
    fn(rec);
    await this.save(id, rec);
    return rec;
  }
}
