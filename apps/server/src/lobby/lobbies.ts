// Lobbies (§22.3, §18.8): create, browse, join by code or link, slots (faction, color, team), ready check
// with a 5 s countdown, host tools (kick, bots, lock, transfer, settings, force start after 30 s with ≥ 2
// ready), chat, host migration, the start, and opening again for a rematch. A lobby lives in its owning instance's
// memory, mirrored to the store under a lease so the browser sees every instance's lobbies and a redeploy keeps them.
// Members are sessions; the gateway maps them to connections.
import { FACTION_IDS, mapDef, type FactionId, type MatchInit, type PlayerInit } from '@fallpoint/shared';
import { BOT_LEVELS, type BotLevel } from '@fallpoint/shared/data/ai';
import { randomFaction } from '@fallpoint/shared/data/lobby';
import { NET } from '@fallpoint/shared/data/net';
import { QUICK_MODES, type ErrorCode, type HostAction, type LobbyChatLine, type LobbyFaction, type LobbyRow, type LobbySlot, type LobbyState, type QuickMode, type ServerMsg } from '@fallpoint/shared/net/protocol';
import { cleanChat } from '@fallpoint/shared/net/sanitize';
import type { LobbySettings } from '@fallpoint/shared/sim/settings';
import type { LogFn } from '../log';
import { keys, type Store } from '../persist/store';
import { hashToken, newCode, newId, newSeed, normalizeCode } from '../tokens';
import { cleanLobbyName, initialSettings, lobbyMaps, quickSettings, sanitizeSettings } from './settings';

export interface SlotRec {
  kind: 'open' | 'closed' | 'human' | 'bot';
  /** A human's session id. */
  session: string | null;
  name: string;
  faction: LobbyFaction;
  color: number;
  /** Chosen team (custom teams only; other modes derive teams from the slot). */
  team: number;
  ready: boolean;
  botLevel: BotLevel | null;
  /** A human whose connection dropped is removed at this time unless back first. */
  dropAt: number | null;
  /** Kept until `dropAt` for a player who is still at the results of the last match: not a member yet (§3.3 Rematch). */
  held?: true;
}

/** What the store mirrors (JSON). */
export interface LobbyRec {
  v: 1;
  id: string;
  code: string;
  name: string;
  createdAt: number;
  settings: LobbySettings;
  passwordHash: string | null;
  /** Host's slot index. */
  host: number;
  slots: SlotRec[];
  chat: LobbyChatLine[];
  /** Sessions the host kicked (they can't come back). */
  kicked: string[];
  /** No humans since this time (the lobby closes after NET.emptyLobbyTtlMs). */
  emptySince: number | null;
  /** Quick Play lobby (§22.3): no host tools; starts when full, or at `startAt` with bots in the empty slots. */
  quick?: { startAt: number };
}

interface Live {
  rec: LobbyRec;
  countdownEndsAt: number | null;
  starting: boolean;
  /** After a rematch opened it: who is still at the results of which match (session → match id). They hear who waits. */
  watching: Map<string, string>;
}

export interface LobbyTiming {
  countdownMs: number;
  forceStartAfterMs: number;
  memberGraceMs: number;
  emptyTtlMs: number;
  quickFillMs: number;
}

export interface StartRequest {
  lobby: LobbyRec;
  init: MatchInit;
  /** Human seats: player id, slot in the lobby, session, name. */
  humans: ({ pid: number } & RematchSeat)[];
}

/** A player of a match and the slot they had in its lobby. */
export interface RematchSeat {
  slot: number;
  session: string;
  name: string;
}

export interface LobbyDeps {
  store: Store;
  instanceId: string;
  production: boolean;
  log: LogFn;
  now?: () => number;
  timing?: Partial<LobbyTiming>;
  send(session: string, msg: ServerMsg): void;
  /** The session's lobby pointer (kept in its session record for reconnects). */
  setLobby(session: string, lobbyId: string | null): void;
  /** Another instance took the session's lobby over: the member should reconnect (and find it there). */
  moved?(session: string): void;
  /** Start the match (throws when this instance can't: full or draining). */
  start(req: StartRequest): Promise<void>;
}

type Refusal = { ok: false; code: ErrorCode; msg: string };
export type LobbyResult = { ok: true } | Refusal;

const OK: LobbyResult = { ok: true };
const fail = (code: ErrorCode, msg: string): Refusal => ({ ok: false, code, msg });

const BOT_NAMES = ['Vex', 'Halcyon', 'Rook', 'Marrow', 'Ostrava', 'Kestrel', 'Tarn', 'Brine', 'Quill', 'Sable', 'Juno', 'Cinder'];
const LOBBY_TTL_MS = 60_000;
const REFRESH_MS = 20_000;
const MAX_COLORS = 12;

export const hashPassword = (lobbyId: string, pw: string): string => hashToken(`${lobbyId}:${pw}`);

export class LobbyManager {
  private readonly live = new Map<string, Live>();
  private readonly byCode = new Map<string, string>();
  private readonly memberOf = new Map<string, string>();
  private readonly t: LobbyTiming;
  private readonly now: () => number;
  private timers: ReturnType<typeof setInterval>[] = [];
  /** SIGTERM: no new lobbies, joins or starts. */
  private draining = false;
  /** SIGTERM, later: the lobbies were handed to the store for the next instance; nothing changes here. */
  private released = false;
  /** Match starts under way (the drain lets them settle before it hands lobbies over). */
  private readonly starts = new Set<Promise<void>>();
  /** Lobbies being opened again for a rematch, by id: whoever asks meanwhile waits for it. */
  private readonly reopening = new Map<string, Promise<LobbyResult>>();
  private listCache: { at: number; rows: LobbyRow[] } | null = null;

  constructor(private readonly d: LobbyDeps) {
    this.now = d.now ?? Date.now;
    this.t = {
      countdownMs: NET.readyCountdownMs,
      forceStartAfterMs: NET.forceStartAfterMs,
      memberGraceMs: NET.lobbyMemberGraceMs,
      emptyTtlMs: NET.emptyLobbyTtlMs,
      quickFillMs: NET.quickPlayFillMs,
      ...d.timing,
    };
  }

  get count(): number {
    return this.live.size;
  }

  startBackground(): void {
    this.timers.push(setInterval(() => this.tick(), 250));
    this.timers.push(setInterval(() => void this.refresh(), REFRESH_MS));
    this.timers.push(setInterval(() => void this.adopt(), 5_000));
    for (const t of this.timers) t.unref?.();
  }

  stopBackground(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  /** The lobby a session sits in (here), if any. */
  lobbyOf(session: string): LobbyRec | null {
    const id = this.memberOf.get(session);
    return id ? (this.live.get(id)?.rec ?? null) : null;
  }

  // ------------------------------------------------------------------------------------------ members
  async create(session: string, name: string, rawName: unknown, rawSettings: unknown, password: unknown): Promise<LobbyResult> {
    if (this.draining) return fail('unavailable', 'This server is restarting');
    const settings = initialSettings(rawSettings, this.d.production);
    const pw = typeof password === 'string' && password.length > 0 ? password.slice(0, 64) : null;
    return this.open(session, name, cleanLobbyName(rawName) ?? `${name}'s lobby`, settings, pw, false);
  }

  /**
   * Quick Play (§22.3): join the fullest open Quick Play lobby of the mode on this instance, or open one. It starts
   * when full (5 s countdown), when every human is ready, or NET.quickPlayFillMs after it opened, with bots in
   * the empty slots.
   */
  async quickPlay(session: string, name: string, rawMode: unknown): Promise<LobbyResult> {
    if (this.draining) return fail('unavailable', 'This server is restarting');
    const mode: QuickMode = (QUICK_MODES as readonly unknown[]).includes(rawMode) ? (rawMode as QuickMode) : 'royale';
    const mine = this.member(session);
    if (mine && mine[0].rec.quick && mine[0].rec.settings.mode === mode) {
      this.sendState(mine[0], session);
      return OK;
    }
    let best: Live | null = null;
    for (const l of this.live.values()) {
      const r = l.rec;
      if (!r.quick || l.starting || r.settings.mode !== mode || r.kicked.includes(session) || r.id === mine?.[0].rec.id) continue;
      if (!r.slots.some((x) => x.kind === 'open')) continue;
      if (!best || r.slots.filter(isTaken).length > best.rec.slots.filter(isTaken).length) best = l;
    }
    if (best) return this.join(session, name, best.rec.code, undefined);
    const settings = quickSettings(mode, this.d.production);
    const label = mode === 'royale' ? 'Royale' : mode === 'classic' ? 'Classic' : 'Duel';
    return this.open(session, name, `Quick Play ${label}`, settings, null, true);
  }

  private async open(session: string, name: string, lobbyName: string, settings: LobbySettings, pw: string | null, quick: boolean): Promise<LobbyResult> {
    const left = this.leave(session, 'left');
    if (!left.ok) return left;
    const now = this.now();
    const id = newId('l');
    const claimed = await this.claim(id);
    if (!claimed.ok) return claimed;
    const { code } = claimed;
    const rec: LobbyRec = {
      v: 1,
      id,
      code,
      name: lobbyName,
      createdAt: now,
      settings,
      passwordHash: pw ? hashPassword(id, pw) : null,
      host: 0,
      slots: Array.from({ length: settings.maxPlayers }, (_, i) => openSlot(i)),
      chat: [],
      kicked: [],
      emptySince: null,
      ...(quick ? { quick: { startAt: now + this.t.quickFillMs } } : {}),
    };
    rec.slots[0] = { ...openSlot(0), kind: 'human', session, name };
    const l = this.add(rec);
    this.memberOf.set(session, id);
    this.d.setLobby(session, id);
    this.d.log('lobby_create', { lobbyId: id, code, mode: settings.mode, map: settings.mapId, quick });
    this.changed(l);
    return OK;
  }

  /** Lobby `id` becomes this instance's: a code (`old` if nobody else has it by now) and the lease. */
  private async claim(id: string, old?: string): Promise<{ ok: true; code: string } | Refusal> {
    const { store, instanceId } = this.d;
    let code = '';
    for (let i = 0; i < 8 && !code; i++) {
      const c = i === 0 && old ? old : newCode();
      if (!this.byCode.has(c) && (await store.setIfAbsent(keys.code(c), id, LOBBY_TTL_MS))) code = c;
    }
    if (!code) return fail('unavailable', 'Could not allocate a lobby code');
    if (!(await store.acquire(keys.lobbyLease(id), instanceId, NET.leaseTtlMs))) return fail('unavailable', 'That lobby is moving between servers: try again');
    if (this.draining) {
      await store.release(keys.lobbyLease(id), instanceId).catch(() => {});
      return fail('unavailable', 'This server is restarting');
    }
    return { ok: true, code };
  }

  private add(rec: LobbyRec): Live {
    const l: Live = { rec, countdownEndsAt: null, starting: false, watching: new Map() };
    this.live.set(rec.id, l);
    this.byCode.set(rec.code, rec.id);
    return l;
  }

  async join(session: string, name: string, rawCode: unknown, password: unknown): Promise<LobbyResult> {
    if (this.draining) return fail('unavailable', 'This server is restarting');
    const code = normalizeCode(rawCode);
    if (!code) return fail('not_found', 'No lobby with that code');
    let id = this.byCode.get(code) ?? null;
    if (!id) {
      id = await this.d.store.getString(keys.code(code));
      if (id && !(await this.ensure(id, NET.leaseWaitMs))) id = null;
    }
    const l = id ? this.live.get(id) : undefined;
    if (!l) return fail('not_found', 'No lobby with that code');
    const r = l.rec;
    if (this.memberOf.get(session) === r.id) {
      this.sendState(l, session);
      return OK;
    }
    if (l.starting) return fail('in_match', 'That match is starting');
    if (r.kicked.includes(session)) return fail('not_found', 'You were removed from that lobby');
    if (r.passwordHash && (typeof password !== 'string' || hashPassword(r.id, password.slice(0, 64)) !== r.passwordHash)) {
      return fail('wrong_password', 'Wrong password');
    }
    return this.enter(l, r.slots.findIndex((s) => s.kind === 'open'), session, name);
  }

  /**
   * Rematch (§3.3): a player of a finished match goes back to the lobby it came from, `was` as it stood at the start. The
   * first who asks opens it again; it keeps the slots of those still at the results (`here`) for NET.rematchHoldMs.
   */
  async rematch(session: string, name: string, matchId: string, was: LobbyRec, here: readonly RematchSeat[]): Promise<LobbyResult> {
    if (this.draining) return fail('unavailable', 'This server is restarting');
    const { id } = was;
    if (!this.live.has(id)) {
      let p = this.reopening.get(id);
      if (!p) {
        p = this.ensure(id, 0)
          .then((there) => (there ? OK : this.reopen(was, matchId, here)))
          .finally(() => this.reopening.delete(id));
        this.reopening.set(id, p);
      }
      const opened = await p;
      if (!opened.ok) return opened;
    }
    const l = this.live.get(id);
    if (!l) return fail('not_found', 'That lobby is gone');
    if (this.memberOf.get(session) === id) {
      this.sendState(l, session);
      return OK;
    }
    if (l.starting) return fail('in_match', 'The rematch is starting without you');
    const { slots, kicked } = l.rec;
    if (kicked.includes(session)) return fail('not_found', 'You were removed from that lobby');
    const kept = slots.findIndex((s) => s.held && s.session === session);
    return this.enter(l, kept >= 0 ? kept : slots.findIndex((s) => s.kind === 'open'), session, name);
  }

  private async reopen(was: LobbyRec, matchId: string, here: readonly RematchSeat[]): Promise<LobbyResult> {
    const claimed = await this.claim(was.id, was.code);
    if (!claimed.ok) return claimed;
    const now = this.now();
    const slots = was.slots.map((s, i): SlotRec => {
      if (s.kind !== 'human') return { ...s };
      const p = here.find((x) => x.slot === i);
      return p ? { ...s, session: p.session, name: p.name, ready: false, dropAt: now + NET.rematchHoldMs, held: true } : openSlot(i);
    });
    const l = this.add({
      ...was,
      code: claimed.code,
      createdAt: now,
      host: slots[was.host]?.kind === 'human' ? was.host : -1,
      slots,
      chat: [],
      kicked: [...was.kicked],
      emptySince: here.length ? null : now,
      ...(was.quick ? { quick: { startAt: now + this.t.quickFillMs } } : {}),
    });
    for (const p of here) l.watching.set(p.session, matchId);
    this.d.log('lobby_reopened', { lobbyId: was.id, code: claimed.code, matchId, kept: here.length });
    return OK;
  }

  /** Into slot `i`: an open one, or the one kept for this player. */
  private enter(l: Live, i: number, session: string, name: string): LobbyResult {
    if (i < 0) return fail('full', 'The lobby is full');
    const left = this.leave(session, 'left');
    if (!left.ok) return left;
    const r = l.rec;
    const kept = r.slots[i];
    r.slots[i] = kept.held ? { ...kept, name, dropAt: null, held: undefined } : { ...openSlot(i), kind: 'human', session, name, color: this.freeColor(r, i) };
    r.emptySince = null;
    if (r.host < 0 || r.slots[r.host]?.kind !== 'human') r.host = i;
    l.watching.delete(session);
    this.memberOf.set(session, r.id);
    this.d.setLobby(session, r.id);
    this.system(l, `${name} joined`);
    this.updateCountdown(l);
    this.changed(l);
    return OK;
  }

  /**
   * The session leaves its lobby (LOBBY_LEAVE, kicked, its grace ran out). Refused while its match starts
   * (the match is being made with this member) and once a SIGTERM handed the lobby over.
   */
  leave(session: string, reason: 'left' | 'kicked', notify = true): LobbyResult {
    const id = this.memberOf.get(session);
    if (!id) return OK;
    const l = this.live.get(id);
    if (l?.starting) return fail('in_match', 'The match is starting');
    if (this.released) return fail('unavailable', 'This server is restarting');
    this.memberOf.delete(session);
    this.d.setLobby(session, null);
    if (!l) return OK;
    const i = l.rec.slots.findIndex((s) => s.kind === 'human' && s.session === session);
    if (notify) this.d.send(session, { t: 'LOBBY_LEFT', reason });
    if (i < 0) return OK;
    const name = l.rec.slots[i].name;
    this.vacate(l, i);
    this.system(l, reason === 'kicked' ? `${name} was removed` : `${name} left`);
    this.changed(l);
    return OK;
  }

  /** A player is back at the results of a match (their link had broken): they hear again who waits in its lobby. */
  watch(session: string, matchId: string, lobbyId: string): void {
    const l = this.live.get(lobbyId);
    if (!l || l.starting || this.memberOf.get(session) === lobbyId) return;
    l.watching.set(session, matchId);
    this.tell(l, session, this.waiting(l));
  }

  /** A player left the results of a match: they hear no more of its lobby, and the slot kept there for them is free. */
  release(session: string): void {
    for (const l of this.live.values()) {
      l.watching.delete(session);
      const i = l.rec.slots.findIndex((s) => s.held && s.session === session);
      if (i < 0 || l.starting) continue;
      this.vacate(l, i);
      this.changed(l);
    }
  }

  /** A human's slot opens. Whoever is still there and ready gets a fresh countdown. */
  private vacate(l: Live, i: number): void {
    const r = l.rec;
    r.slots[i] = openSlot(i);
    if (r.host === i) {
      // Host migration (§22.3): the next human by slot order, somebody who is there if possible.
      r.host = r.slots.findIndex((s) => s.kind === 'human' && !s.held);
      if (r.host < 0) r.host = r.slots.findIndex((s) => s.kind === 'human');
      if (r.host >= 0) this.system(l, `${r.slots[r.host].name} is now the host`);
    }
    if (!r.slots.some((s) => s.kind === 'human')) r.emptySince = this.now();
    l.countdownEndsAt = null;
    this.updateCountdown(l);
  }

  slot(session: string, o: { faction?: unknown; color?: unknown; team?: unknown }): LobbyResult {
    if (this.released) return fail('unavailable', 'This server is restarting');
    const found = this.member(session);
    if (!found) return fail('not_in_lobby', 'You are not in a lobby');
    const [l, i] = found;
    const r = l.rec;
    const s = r.slots[i];
    if (l.starting) return fail('in_match', 'The match is starting');
    if (o.faction !== undefined) {
      if (o.faction !== 'random' && !(FACTION_IDS as readonly unknown[]).includes(o.faction)) return fail('invalid', 'Unknown faction');
      const f = o.faction as LobbyFaction;
      if (f !== 'random' && r.settings.uniqueFactions && r.slots.some((x, j) => j !== i && x.faction === f && isTaken(x))) return fail('invalid', 'Another player has that faction');
      s.faction = f;
    }
    if (o.color !== undefined) {
      if (typeof o.color !== 'number' || !Number.isInteger(o.color) || o.color < 0 || o.color >= MAX_COLORS) return fail('invalid', 'Unknown color');
      if (r.slots.some((x, j) => j !== i && isTaken(x) && x.color === o.color)) return fail('invalid', 'Another player has that color');
      s.color = o.color;
    }
    if (o.team !== undefined) {
      if (r.settings.teams !== 'custom') return fail('invalid', 'Teams are set by the mode');
      if (typeof o.team !== 'number' || !Number.isInteger(o.team) || o.team < 0 || o.team >= NET_MAX_TEAMS) return fail('invalid', 'Unknown team');
      s.team = o.team;
    }
    this.changed(l);
    return OK;
  }

  ready(session: string, ready: unknown): LobbyResult {
    if (this.released) return fail('unavailable', 'This server is restarting');
    const found = this.member(session);
    if (!found) return fail('not_in_lobby', 'You are not in a lobby');
    const [l, i] = found;
    if (typeof ready !== 'boolean') return fail('bad_message', 'ready must be true or false');
    if (l.starting) return fail('in_match', 'The match is starting');
    l.rec.slots[i].ready = ready;
    this.updateCountdown(l);
    this.changed(l);
    return OK;
  }

  chat(session: string, text: unknown): LobbyResult {
    if (this.released) return fail('unavailable', 'This server is restarting');
    const found = this.member(session);
    if (!found) return fail('not_in_lobby', 'You are not in a lobby');
    const [l, i] = found;
    const clean = cleanChat(text);
    if (!clean) return fail('invalid', 'Empty message');
    this.line(l, { from: l.rec.slots[i].name, text: clean, at: this.now() - l.rec.createdAt });
    this.mirror(l);
    return OK;
  }

  /** The member's name changed (SET_NAME). */
  rename(session: string, name: string): void {
    const found = this.member(session);
    if (!found) return;
    found[0].rec.slots[found[1]].name = name;
    this.changed(found[0]);
  }

  async hostAction(session: string, a: HostAction): Promise<LobbyResult> {
    if (this.released) return fail('unavailable', 'This server is restarting');
    const found = this.member(session);
    if (!found) return fail('not_in_lobby', 'You are not in a lobby');
    const [l, me] = found;
    const r = l.rec;
    if (r.quick) return fail('not_host', 'Quick Play lobbies start on their own');
    if (r.host !== me) return fail('not_host', 'Only the host can do that');
    if (l.starting) return fail('in_match', 'The match is starting');
    const at = (slot: unknown): SlotRec | null => (typeof slot === 'number' && Number.isInteger(slot) && slot >= 0 && slot < r.slots.length ? r.slots[slot] : null);
    switch (a.action) {
      case 'kick': {
        const s = at(a.slot);
        if (!s || s.kind !== 'human' || a.slot === me || !s.session) return fail('invalid', 'Nobody to kick there');
        r.kicked.push(s.session);
        if (r.kicked.length > 64) r.kicked.splice(0, r.kicked.length - 64);
        if (s.held) {
          this.tell(l, s.session, []);
          l.watching.delete(s.session);
          this.vacate(l, a.slot);
          break;
        }
        this.leave(s.session, 'kicked');
        return OK;
      }
      case 'add_bot': {
        const s = at(a.slot);
        if (!s || s.kind !== 'open') return fail('invalid', 'That slot is not open');
        if (!Object.prototype.hasOwnProperty.call(BOT_LEVELS, a.level)) return fail('invalid', 'Unknown bot level');
        r.slots[a.slot] = { ...openSlot(a.slot), kind: 'bot', name: this.botName(r), botLevel: a.level, ready: true, color: this.freeColor(r, a.slot) };
        break;
      }
      case 'remove_bot': {
        const s = at(a.slot);
        if (!s || s.kind !== 'bot') return fail('invalid', 'No bot there');
        r.slots[a.slot] = openSlot(a.slot);
        break;
      }
      case 'lock':
      case 'unlock': {
        const s = at(a.slot);
        if (!s || s.kind !== (a.action === 'lock' ? 'open' : 'closed')) return fail('invalid', a.action === 'lock' ? 'That slot is not open' : 'That slot is not locked');
        s.kind = a.action === 'lock' ? 'closed' : 'open';
        break;
      }
      case 'transfer': {
        const s = at(a.slot);
        if (!s || s.kind !== 'human' || s.held || a.slot === me) return fail('invalid', 'Nobody to hand the lobby to there');
        r.host = a.slot;
        this.system(l, `${s.name} is now the host`);
        break;
      }
      case 'settings': {
        const next = sanitizeSettings(a.settings, r.settings, this.d.production);
        this.resize(r, next);
        r.settings = next;
        // Everyone confirms the new rules again.
        r.slots.forEach((s, i) => {
          if (s.kind === 'human' && i !== r.host) s.ready = false;
        });
        break;
      }
      case 'force_start': {
        if (this.draining) return fail('unavailable', 'This server is restarting');
        const wait = this.forceStartIn(l);
        if (wait === null) return fail('invalid', `Force start needs ${NET.forceStartMinReady} ready players`);
        if (wait > 0) return fail('invalid', `Force start is possible in ${Math.ceil(wait / 1000)} s`);
        void this.startLobby(l);
        return OK;
      }
      default:
        return fail('bad_message', 'Unknown host action');
    }
    this.updateCountdown(l);
    this.changed(l);
    return OK;
  }

  /** The session's connection is up again: it keeps its slot and gets the lobby state. */
  connected(session: string): void {
    const found = this.member(session);
    if (!found) return;
    const [l, i] = found;
    if (l.rec.slots[i].dropAt !== null) {
      l.rec.slots[i].dropAt = null;
      this.updateCountdown(l);
      this.changed(l);
    } else this.sendState(l, session);
  }

  /** The session's connection dropped: its slot is kept for the member grace (one kept for a rematch goes at once). */
  disconnected(session: string): void {
    const found = this.member(session);
    if (!found) return this.release(session);
    const [l, i] = found;
    l.rec.slots[i].dropAt = this.now() + this.t.memberGraceMs;
    l.rec.slots[i].ready = false;
    l.countdownEndsAt = null;
    this.changed(l);
  }

  /** Public lobbies for the browser: this instance's and the others' (from the mirror). */
  async list(): Promise<LobbyRow[]> {
    const now = this.now();
    if (this.listCache && now - this.listCache.at < 1000) return this.listCache.rows;
    const rows: LobbyRow[] = [];
    for (const l of this.live.values()) if (!l.starting) pushRow(rows, l.rec);
    try {
      for (const id of await this.d.store.smembers(keys.lobbies)) {
        if (this.live.has(id) || rows.length >= 100) continue;
        const raw = await this.d.store.getString(keys.lobby(id));
        if (raw) pushRow(rows, JSON.parse(raw) as LobbyRec);
      }
    } catch {
      // the store is down: this instance's lobbies only
    }
    rows.sort((a, b) => b.players - a.players || a.name.localeCompare(b.name));
    this.listCache = { at: now, rows };
    return rows;
  }

  // ------------------------------------------------------------------------------------------ timers
  /** Countdowns, member grace and empty lobbies (every 250 ms). */
  tick(): void {
    const now = this.now();
    for (const l of [...this.live.values()]) {
      const r = l.rec;
      if (l.starting) continue;
      for (const [i, s] of [...r.slots].entries()) {
        if (s.kind !== 'human' || s.dropAt === null || now < s.dropAt || !s.session) continue;
        if (s.held) {
          this.vacate(l, i);
          this.changed(l);
        } else this.leave(s.session, 'left', false);
      }
      if (r.emptySince !== null && now - r.emptySince >= this.t.emptyTtlMs) {
        void this.close(l, 'closed');
        continue;
      }
      if (l.countdownEndsAt !== null && now >= l.countdownEndsAt) void this.startLobby(l);
      else if (r.quick && now >= r.quick.startAt && r.slots.some((s) => s.kind === 'human' && s.dropAt === null)) void this.startLobby(l);
    }
  }

  /** Keep the mirror and the code alive and renew leases. */
  async refresh(): Promise<void> {
    const { store, instanceId } = this.d;
    for (const l of [...this.live.values()]) {
      const id = l.rec.id;
      const lease = keys.lobbyLease(id);
      // A store error keeps the lobby: the next refresh tries again.
      let ok = await store.renew(lease, instanceId, NET.leaseTtlMs).catch(() => true);
      // The lease ran out (the store was out of reach for a while) and nobody took it: take it again.
      if (!ok) ok = await store.acquire(lease, instanceId, NET.leaseTtlMs).catch(() => true);
      if (this.live.get(id) !== l) continue; // closed or started during the awaits: don't mirror it back
      if (!ok) {
        // Another instance runs it now: forget it here, and send its members over there.
        this.d.log('lobby_lease_lost', { lobbyId: id });
        const members = l.rec.slots.flatMap((s) => (s.kind === 'human' && s.session && this.memberOf.get(s.session) === id ? [s.session] : []));
        this.forget(l);
        for (const m of members) this.d.moved?.(m);
        continue;
      }
      this.mirror(l);
    }
  }

  /** Take over lobbies whose instance went away (redeploy, crash); their members get the grace to come back. */
  async adopt(): Promise<void> {
    if (this.draining) return;
    let ids: string[];
    try {
      ids = await this.d.store.smembers(keys.lobbies);
    } catch {
      return;
    }
    for (const id of ids) if (!this.live.has(id)) await this.ensure(id, 0).catch(() => false);
  }

  /** Make the lobby live here (adopting it if no instance holds it), waiting up to `waitMs` for its lease. */
  async ensure(id: string, waitMs: number): Promise<boolean> {
    if (this.live.has(id)) return true;
    if (this.draining) return false;
    const { store, instanceId } = this.d;
    const raw = await store.getString(keys.lobby(id));
    if (!raw) {
      if (!(await store.getString(keys.lobbyLease(id)))) await store.srem(keys.lobbies, id);
      return false;
    }
    const lease = keys.lobbyLease(id);
    const until = this.now() + waitMs;
    while (!(await store.acquire(lease, instanceId, NET.leaseTtlMs))) {
      if (this.now() >= until) return false;
      await new Promise((res) => setTimeout(res, 200));
      if (this.live.has(id)) return true;
    }
    if (this.live.has(id)) return true;
    // Read it again under the lease: its owner may have closed it (a start, the last member left) while this
    // instance waited, and the copy read before is stale.
    const fresh = this.draining ? null : await store.getString(keys.lobby(id)).catch(() => null);
    let rec: LobbyRec | null = null;
    try {
      rec = fresh ? (JSON.parse(fresh) as LobbyRec) : null;
    } catch {
      rec = null;
    }
    if (!rec || this.live.has(id)) {
      await store.release(lease, instanceId).catch(() => false);
      return this.live.has(id);
    }
    const now = this.now();
    rec.slots.forEach((s, i) => {
      if (s.kind !== 'human' || !s.session) return;
      const other = this.memberOf.get(s.session);
      if (s.held || (other !== undefined && other !== id)) {
        // The results they were at went away with their server, or they moved on to another lobby while this one had
        // no instance: they aren't coming back to it.
        rec.slots[i] = openSlot(i);
        return;
      }
      s.dropAt ??= now + this.t.memberGraceMs; // until their connection comes back here
      s.ready = false;
    });
    if (rec.host < 0 || rec.slots[rec.host]?.kind !== 'human') rec.host = rec.slots.findIndex((s) => s.kind === 'human');
    if (!rec.slots.some((s) => s.kind === 'human')) rec.emptySince ??= now;
    const l = this.add(rec);
    for (const s of rec.slots) if (s.kind === 'human' && s.session) this.memberOf.set(s.session, id);
    this.d.log('lobby_adopted', { lobbyId: id });
    this.mirror(l);
    return true;
  }

  /**
   * SIGTERM, first step: no new lobbies, joins or match starts here (no countdowns, adoption or renewals
   * either). Members can still change their slot, chat or leave until drain() hands the lobbies over.
   */
  freeze(): void {
    this.draining = true;
    this.stopBackground();
  }

  /** SIGTERM: let starts under way settle, then mirror every lobby and release it for the next instance. */
  async drain(): Promise<void> {
    this.freeze();
    await Promise.allSettled([...this.starts]);
    const { store, instanceId } = this.d;
    this.released = true;
    for (const l of this.live.values()) {
      try {
        await store.set(keys.lobby(l.rec.id), JSON.stringify(l.rec), LOBBY_TTL_MS);
        await store.release(keys.lobbyLease(l.rec.id), instanceId);
      } catch (e) {
        this.d.log('store_error', { lobbyId: l.rec.id, error: (e as Error).message });
      }
    }
  }

  // ------------------------------------------------------------------------------------------ start
  private startLobby(l: Live): Promise<void> {
    if (l.starting || this.draining) return Promise.resolve();
    const p = this.runStart(l);
    this.starts.add(p);
    const done = () => void this.starts.delete(p);
    p.then(done, done);
    return p;
  }

  private async runStart(l: Live): Promise<void> {
    const r = l.rec;
    // Nobody is taken from the results of the last match into the next one without asking.
    r.slots.forEach((s, i) => s.held && this.vacate(l, i));
    let built: Omit<StartRequest, 'lobby'>;
    try {
      built = buildMatch(r, this.d.production);
    } catch (e) {
      l.countdownEndsAt = null;
      this.system(l, (e as Error).message);
      this.changed(l);
      return;
    }
    l.starting = true;
    l.countdownEndsAt = null;
    try {
      await this.d.start({ lobby: r, ...built });
    } catch (e) {
      l.starting = false;
      for (const s of r.slots) if (s.kind === 'human') s.ready = false;
      this.system(l, `The match couldn't start: ${(e as Error).message}`);
      this.changed(l);
      return;
    }
    this.d.log('lobby_started', { lobbyId: r.id, players: built.init.players.length, map: built.init.mapId });
    // Members are in the match now. (Only memberships of this lobby: nobody can leave during a start, but a
    // lease loss may have let a member move elsewhere.)
    for (const h of built.humans) if (this.memberOf.get(h.session) === r.id) this.memberOf.delete(h.session);
    await this.close(l, null);
  }

  private async close(l: Live, reason: 'closed' | null): Promise<void> {
    const r = l.rec;
    for (const s of r.slots) {
      if (s.kind !== 'human' || !s.session || this.memberOf.get(s.session) !== r.id) continue;
      this.memberOf.delete(s.session);
      this.d.setLobby(s.session, null);
      if (reason) this.d.send(s.session, { t: 'LOBBY_LEFT', reason });
    }
    this.forget(l);
    const { store, instanceId } = this.d;
    try {
      await store.del(keys.lobby(r.id));
      if ((await store.getString(keys.code(r.code))) === r.id) await store.del(keys.code(r.code));
      await store.srem(keys.lobbies, r.id);
      await store.release(keys.lobbyLease(r.id), instanceId);
    } catch (e) {
      this.d.log('store_error', { lobbyId: r.id, error: (e as Error).message });
    }
  }

  private forget(l: Live): void {
    for (const s of l.watching.keys()) this.tell(l, s, []);
    this.live.delete(l.rec.id);
    if (this.byCode.get(l.rec.code) === l.rec.id) this.byCode.delete(l.rec.code);
    for (const [s, id] of this.memberOf) if (id === l.rec.id) this.memberOf.delete(s);
  }

  // ------------------------------------------------------------------------------------------ helpers
  private member(session: string): [Live, number] | null {
    const id = this.memberOf.get(session);
    const l = id ? this.live.get(id) : undefined;
    if (!l) return null;
    const i = l.rec.slots.findIndex((s) => s.kind === 'human' && s.session === session);
    return i < 0 ? null : [l, i];
  }

  /**
   * All humans ready and at least two players: the countdown runs; anything else stops it. A Quick Play lobby
   * also counts down as soon as every slot holds a connected player.
   */
  private updateCountdown(l: Live): void {
    const r = l.rec;
    const humans = r.slots.filter((s) => s.kind === 'human');
    const allReady = humans.length > 0 && humans.every((s) => s.ready && s.dropAt === null);
    const full = !!r.quick && humans.length > 0 && r.slots.every((s) => s.kind === 'bot' || (s.kind === 'human' && s.dropAt === null));
    if ((allReady && playerCount(r) >= 2) || full) l.countdownEndsAt ??= this.now() + this.t.countdownMs;
    else l.countdownEndsAt = null;
  }

  /** Ms until the host may force-start, or null while fewer than two humans are ready. */
  private forceStartIn(l: Live): number | null {
    const r = l.rec;
    const ready = r.slots.filter((s) => s.kind === 'human' && s.ready && s.dropAt === null).length;
    if (ready < NET.forceStartMinReady) return null;
    return Math.max(0, r.createdAt + this.t.forceStartAfterMs - this.now());
  }

  private freeColor(r: LobbyRec, i: number): number {
    const used = new Set(r.slots.filter((s, j) => j !== i && isTaken(s)).map((s) => s.color));
    if (!used.has(i % MAX_COLORS)) return i % MAX_COLORS;
    for (let c = 0; c < MAX_COLORS; c++) if (!used.has(c)) return c;
    return i % MAX_COLORS;
  }

  private botName(r: LobbyRec): string {
    const used = new Set(r.slots.map((s) => s.name));
    const start = Math.floor(Math.random() * BOT_NAMES.length);
    for (let k = 0; k < BOT_NAMES.length; k++) {
      const n = `${BOT_NAMES[(start + k) % BOT_NAMES.length]} (AI)`;
      if (!used.has(n)) return n;
    }
    return `Bot ${r.slots.length} (AI)`;
  }

  /** Grow or shrink the slot list to the new max players; humans are never dropped. */
  private resize(r: LobbyRec, next: LobbySettings): void {
    while (r.slots.length < next.maxPlayers) r.slots.push(openSlot(r.slots.length));
    while (r.slots.length > next.maxPlayers) {
      let k = -1;
      for (let i = r.slots.length - 1; i >= 0 && k < 0; i--) if (r.slots[i].kind !== 'human') k = i;
      if (k < 0) break;
      r.slots.splice(k, 1);
      if (r.host > k) r.host--;
    }
    next.maxPlayers = r.slots.length;
  }

  private system(l: Live, text: string): void {
    this.line(l, { from: '', text, at: this.now() - l.rec.createdAt, system: true });
  }

  private line(l: Live, line: LobbyChatLine): void {
    const chat = l.rec.chat;
    chat.push(line);
    if (chat.length > NET.chatHistory) chat.splice(0, chat.length - NET.chatHistory);
    for (const s of l.rec.slots) if (s.kind === 'human' && s.session && s.dropAt === null) this.d.send(s.session, { t: 'LOBBY_CHAT', line });
  }

  private changed(l: Live): void {
    this.listCache = null;
    for (const s of l.rec.slots) if (s.kind === 'human' && s.session && s.dropAt === null) this.sendState(l, s.session);
    for (const s of l.watching.keys()) this.tell(l, s, this.waiting(l));
    this.mirror(l);
  }

  private waiting(l: Live): string[] {
    return l.rec.slots.filter((s) => s.kind === 'human' && s.dropAt === null).map((s) => s.name);
  }

  /** Who waits for a rematch, for somebody still at the results. */
  private tell(l: Live, session: string, names: string[]): void {
    this.d.send(session, { t: 'REMATCH', matchId: l.watching.get(session)!, names });
  }

  private sendState(l: Live, session: string): void {
    const state = this.state(l, session);
    if (state) this.d.send(session, { t: 'LOBBY_STATE', lobby: state });
  }

  /** The lobby as one member sees it. */
  state(l: Live, session: string): LobbyState | null {
    const r = l.rec;
    const you = r.slots.findIndex((s) => s.kind === 'human' && s.session === session);
    if (you < 0) return null;
    const now = this.now();
    const slots: LobbySlot[] = r.slots.map((s, index) => ({
      index,
      kind: s.kind,
      name: s.kind === 'open' || s.kind === 'closed' ? '' : s.name,
      faction: s.faction,
      color: s.color,
      team: teamOf(r, index),
      ready: s.kind === 'bot' || s.ready,
      host: index === r.host,
      ...(s.botLevel ? { botLevel: s.botLevel } : {}),
      connected: s.kind !== 'human' || s.dropAt === null,
      ...(s.held ? { held: true } : {}),
    }));
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      settings: r.settings,
      hasPassword: r.passwordHash !== null,
      slots,
      you,
      countdownMs: l.countdownEndsAt === null ? null : Math.max(0, l.countdownEndsAt - now),
      forceStartInMs: you === r.host && !r.quick ? this.forceStartIn(l) : null,
      chat: r.chat,
      ...(r.quick ? { quick: { startsInMs: Math.max(0, r.quick.startAt - now) } } : {}),
    };
  }

  private mirror(l: Live): void {
    if (this.released) return; // the next instance owns the stored copy now
    const { store } = this.d;
    const r = l.rec;
    void Promise.all([store.set(keys.lobby(r.id), JSON.stringify(r), LOBBY_TTL_MS), store.sadd(keys.lobbies, r.id), store.set(keys.code(r.code), r.id, LOBBY_TTL_MS)]).catch((e: Error) =>
      this.d.log('store_error', { lobbyId: r.id, error: e.message }),
    );
  }
}

const NET_MAX_TEAMS = 12;

function openSlot(i: number): SlotRec {
  return { kind: 'open', session: null, name: '', faction: 'random', color: i % MAX_COLORS, team: i, ready: false, botLevel: null, dropAt: null };
}

const isTaken = (s: SlotRec): boolean => s.kind === 'human' || s.kind === 'bot';

function playerCount(r: LobbyRec): number {
  const taken = r.slots.filter(isTaken).length;
  return r.settings.fillBots === 'off' ? taken : r.slots.filter((s) => s.kind !== 'closed').length;
}

/** A slot's team: FFA one each; 2s/3s/4s by slot pairs/triples/quads; custom as chosen. */
function teamOf(r: LobbyRec, i: number): number {
  switch (r.settings.teams) {
    case 'ffa':
      return i;
    case '2s':
      return Math.floor(i / 2);
    case '3s':
      return Math.floor(i / 3);
    case '4s':
      return Math.floor(i / 4);
    case 'custom':
      return r.slots[i].team;
  }
}

function pushRow(rows: LobbyRow[], r: LobbyRec): void {
  if (r.settings.visibility !== 'public') return;
  rows.push({
    id: r.id,
    code: r.code,
    name: r.name,
    mode: r.settings.mode,
    mapId: r.settings.mapId,
    players: r.slots.filter(isTaken).length,
    maxPlayers: r.slots.filter((s) => s.kind !== 'closed').length,
    locked: r.passwordHash !== null,
    inProgress: false,
    host: r.quick ? '' : (r.slots[r.host]?.name ?? ''),
    ...(r.quick ? { quick: true } : {}),
  });
}

/**
 * The match a lobby starts (§14): fill bots, resolve Random map and factions, teams numbered 0.. in slot order,
 * players in slot order. Throws with a message for the lobby chat.
 */
export function buildMatch(r: LobbyRec, production: boolean, rnd: () => number = Math.random): Omit<StartRequest, 'lobby'> {
  const slots = r.slots.map((s) => ({ ...s }));
  const fill = r.settings.fillBots;
  if (fill !== 'off') {
    const used = new Set(slots.map((s) => s.name));
    let k = 0;
    for (const s of slots) {
      if (s.kind !== 'open') continue;
      let name = '';
      while (!name || used.has(name)) name = `${BOT_NAMES[(k++ + Math.floor(rnd() * BOT_NAMES.length)) % BOT_NAMES.length]} (AI)`;
      used.add(name);
      Object.assign(s, { kind: 'bot', name, botLevel: fill, ready: true });
    }
  }
  const seated = slots.map((s, i) => ({ s, i })).filter((x) => isTaken(x.s));
  if (seated.length < 2) throw new Error('A match needs at least 2 players: add a bot or wait for someone');
  const n = seated.length;
  let mapId = r.settings.mapId;
  if (mapId === 'random') {
    const maps = lobbyMaps(production).filter((m) => m.players.max >= n);
    if (!maps.length) throw new Error(`No map takes ${n} players`);
    const fit = maps.filter((m) => n >= m.players.recommended[0] && n <= m.players.recommended[1]);
    const from = fit.length ? fit : maps;
    mapId = from[Math.floor(rnd() * from.length)].id;
  } else if (mapDef(mapId).players.max < n) throw new Error(`${mapDef(mapId).name} takes at most ${mapDef(mapId).players.max} players`);
  // Factions: chosen ones first, then Random picks.
  const taken = new Set(seated.map((x) => x.s.faction).filter((f) => f !== 'random'));
  const factionOf = (f: LobbyFaction): FactionId => {
    const pick = f === 'random' ? randomFaction(taken, rnd) : f;
    taken.add(pick);
    return pick;
  };
  const teamIds = new Map<number, number>();
  const players: PlayerInit[] = seated.map(({ s, i }, id) => {
    const raw = teamOf(r, i);
    if (!teamIds.has(raw)) teamIds.set(raw, teamIds.size);
    const p: PlayerInit = { id, name: s.name, faction: factionOf(s.faction), team: teamIds.get(raw)!, color: s.color };
    if (s.kind === 'bot') {
      p.isBot = true;
      p.botLevel = s.botLevel ?? 'normal';
    }
    return p;
  });
  const settings: LobbySettings = { ...r.settings, mapId, maxPlayers: n };
  delete settings.password;
  const init: MatchInit = { seed: newSeed(), mapId, settings, players };
  const humans = seated.flatMap(({ s, i }, pid) => (s.kind === 'human' && s.session ? [{ pid, slot: i, session: s.session, name: s.name }] : []));
  return { init, humans };
}
