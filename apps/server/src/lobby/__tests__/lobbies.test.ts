// Lobby rules (§22.3, §18.8, D-NET-11) without sockets: a fake clock, a MemoryStore and recorded messages.
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { FACTION_IDS } from '@fallpoint/shared';
import type { LobbyState, ServerMsg } from '@fallpoint/shared/net/protocol';
import { silentLog } from '../../log';
import { keys, MemoryStore } from '../../persist/store';
import { GRACE_STEPS_SEC, LOBBY_OPTIONS, LOCATOR_RANGE, PAUSES_RANGE } from '@fallpoint/shared/data/lobby';
import { defaultSettings, type LobbySettings } from '@fallpoint/shared/sim/settings';
import { buildMatch, LobbyManager, type LobbyResult, type RematchSeat, type StartRequest } from '../lobbies';
import { initialSettings, quickSettings, sanitizeSettings } from '../settings';

class Rig {
  t = 1_000_000;
  readonly store = new MemoryStore(() => this.t);
  readonly sent = new Map<string, ServerMsg[]>();
  readonly lobbyOf = new Map<string, string | null>();
  readonly starts: StartRequest[] = [];
  readonly moved: string[] = [];
  failStart: string | null = null;
  /** While set, starts wait for it (a match being created). */
  gate: Promise<void> | null = null;

  manager(instanceId = 'A'): LobbyManager {
    return new LobbyManager({
      store: this.store,
      instanceId,
      production: false,
      log: silentLog,
      now: () => this.t,
      timing: { countdownMs: 5000, forceStartAfterMs: 30_000, memberGraceMs: 30_000, emptyTtlMs: 60_000 },
      send: (s, m) => this.sent.set(s, [...(this.sent.get(s) ?? []), m]),
      setLobby: (s, id) => this.lobbyOf.set(s, id),
      moved: (s) => this.moved.push(s),
      start: async (req) => {
        if (this.gate) await this.gate;
        if (this.failStart) throw new Error(this.failStart);
        this.starts.push(req);
      },
    });
  }

  state(session: string): LobbyState {
    const list = this.sent.get(session) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m.t === 'LOBBY_STATE') return m.lobby;
    }
    throw new Error(`no state for ${session}`);
  }

  last(session: string): ServerMsg | undefined {
    return this.sent.get(session)?.at(-1);
  }
}

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Everyone ready, the countdown runs out: the start begins (and waits on rig.gate, if set). */
async function startNow(rig: Rig, m: LobbyManager, members: string[]): Promise<void> {
  for (const s of members) m.ready(s, true);
  rig.t += 5000;
  m.tick();
  await flush();
}

async function lobbyWith(rig: Rig, m: LobbyManager, members: string[], settings: object = {}): Promise<LobbyState> {
  expect(await m.create(members[0], members[0], 'Room', settings, undefined)).toEqual({ ok: true });
  const code = rig.state(members[0]).code;
  for (const s of members.slice(1)) expect(await m.join(s, s, code, undefined)).toEqual({ ok: true });
  return rig.state(members[0]);
}

describe('lobbies', () => {
  it('migrates the host, keeps dropped members for the grace, closes empty lobbies', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const l = await lobbyWith(rig, m, ['ann', 'bo', 'cy']);
    expect(l.slots.slice(0, 3).map((s) => [s.name, s.host])).toEqual([
      ['ann', true],
      ['bo', false],
      ['cy', false],
    ]);
    m.leave('ann', 'left');
    expect(rig.last('ann')).toEqual({ t: 'LOBBY_LEFT', reason: 'left' });
    expect(rig.lobbyOf.get('ann')).toBeNull();
    expect(rig.state('bo').slots[1].host).toBe(true);
    expect(rig.state('bo').chat.at(-1)?.text).toBe('ann left');

    // Bo's socket drops: the slot stays (shown offline) for 30 s.
    m.disconnected('bo');
    expect(rig.state('cy').slots[1].connected).toBe(false);
    rig.t += 20_000;
    m.tick();
    m.connected('bo');
    expect(rig.state('cy').slots[1].connected).toBe(true);
    m.disconnected('bo');
    rig.t += 30_001;
    m.tick();
    expect(rig.state('cy').slots[1].kind).toBe('open');
    expect(rig.state('cy').slots[2].host).toBe(true); // the host moved again
    expect(m.lobbyOf('bo')).toBeNull();

    m.leave('cy', 'left');
    rig.t += 59_000;
    m.tick();
    expect(m.count).toBe(1);
    rig.t += 2_000;
    m.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(m.count).toBe(0);
    expect(await rig.store.smembers(keys.lobbies)).toEqual([]);
    expect(await rig.store.getString(keys.code(l.code))).toBeNull();
  });

  it('runs the ready check and force start', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await lobbyWith(rig, m, ['ann', 'bo', 'cy']);
    expect(m.ready('ann', true)).toEqual({ ok: true });
    expect(rig.state('ann').forceStartInMs).toBeNull(); // one ready
    expect(m.ready('bo', true)).toEqual({ ok: true });
    expect(rig.state('ann').forceStartInMs).toBe(30_000);
    expect(rig.state('bo').forceStartInMs).toBeNull(); // host only
    expect(await m.hostAction('ann', { action: 'force_start' })).toMatchObject({ ok: false, msg: /30 s/ });
    expect(rig.state('ann').countdownMs).toBeNull(); // Cy isn't ready

    m.ready('cy', true);
    expect(rig.state('ann').countdownMs).toBe(5000);
    m.ready('cy', false); // any change of readiness stops it
    expect(rig.state('ann').countdownMs).toBeNull();
    rig.t += 30_000;
    expect(await m.hostAction('bo', { action: 'force_start' })).toMatchObject({ ok: false, code: 'not_host' });
    expect(await m.hostAction('ann', { action: 'force_start' })).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(rig.starts).toHaveLength(1);
    expect(rig.starts[0].humans.map((h) => h.session)).toEqual(['ann', 'bo', 'cy']); // the unready too
    expect(m.count).toBe(0);
  });

  it('starts with a countdown, or reports why it could not', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await lobbyWith(rig, m, ['ann']);
    m.ready('ann', true);
    expect(rig.state('ann').countdownMs).toBeNull(); // one player: add a bot first
    expect(await m.hostAction('ann', { action: 'add_bot', slot: 1, level: 'hard' })).toEqual({ ok: true });
    expect(rig.state('ann').slots[1]).toMatchObject({ kind: 'bot', botLevel: 'hard', ready: true });
    expect(rig.state('ann').countdownMs).toBe(5000);
    rig.failStart = 'the server is full';
    rig.t += 5000;
    m.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(rig.state('ann').chat.at(-1)?.text).toMatch(/server is full/);
    expect(rig.state('ann').slots[0].ready).toBe(false);
    rig.failStart = null;
    m.ready('ann', true);
    rig.t += 5000;
    m.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(rig.starts).toHaveLength(1);
    expect(rig.starts[0].init.players.map((p) => [p.id, p.isBot ?? false, p.botLevel])).toEqual([
      [0, false, undefined],
      [1, true, 'hard'],
    ]);
  });

  it('applies host tools and settings', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await lobbyWith(rig, m, ['ann', 'bo'], { maxPlayers: 4 });
    await m.hostAction('ann', { action: 'add_bot', slot: 2, level: 'easy' });
    await m.hostAction('ann', { action: 'lock', slot: 3 });
    expect(rig.state('bo').slots.map((s) => s.kind)).toEqual(['human', 'human', 'bot', 'closed']);
    m.ready('bo', true);
    // Fewer players: bots and locked slots go first, humans never; everyone but the host confirms again.
    await m.hostAction('ann', { action: 'settings', settings: { maxPlayers: 2, fog: 'off', mapId: 'nowhere', graceSec: 99999 } });
    const l = rig.state('bo');
    expect(l.slots.map((s) => s.kind)).toEqual(['human', 'human']);
    expect(l.settings).toMatchObject({ maxPlayers: 2, fog: 'off', mapId: 'random', graceSec: 600 });
    expect(l.slots[1].ready).toBe(false);
    // Duel is two players.
    await m.hostAction('ann', { action: 'settings', settings: { mode: 'duel', maxPlayers: 4 } });
    expect(rig.state('ann').settings).toMatchObject({ mode: 'duel', maxPlayers: 2, teams: 'ffa' });
    // Transfer and kick: the kicked can't come back.
    await m.hostAction('ann', { action: 'transfer', slot: 1 });
    expect(rig.state('ann').slots[1].host).toBe(true);
    expect(await m.hostAction('bo', { action: 'kick', slot: 0 })).toEqual({ ok: true });
    expect(rig.last('ann')).toEqual({ t: 'LOBBY_LEFT', reason: 'kicked' });
    expect(await m.join('ann', 'ann', rig.state('bo').code, undefined)).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('checks passwords and keeps colors and factions apart', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await m.create('ann', 'ann', 'Secret', { uniqueFactions: true, visibility: 'private' }, 'hunter2');
    const code = rig.state('ann').code;
    expect(await m.list()).toEqual([]); // private
    expect(await m.join('bo', 'bo', code, 'nope')).toMatchObject({ ok: false, code: 'wrong_password' });
    expect(await m.join('bo', 'bo', code, 'hunter2')).toEqual({ ok: true });
    expect(m.slot('ann', { faction: 'plunder' })).toEqual({ ok: true });
    expect(m.slot('bo', { faction: 'plunder' })).toMatchObject({ ok: false });
    expect(m.slot('bo', { color: rig.state('ann').slots[0].color })).toMatchObject({ ok: false });
    expect(m.slot('bo', { team: 3 })).toMatchObject({ ok: false, msg: /mode/ });
    expect(m.slot('bo', { faction: 'not-a-faction' })).toMatchObject({ ok: false });
  });

  it.each([true, false])('builds matches: teams by slot groups, fill bots, random factions without doubles, a fitting random map (unique factions %s)', async (uniqueFactions) => {
    const rig = new Rig();
    const m = rig.manager();
    await lobbyWith(rig, m, ['ann', 'bo', 'cy'], { maxPlayers: 4, teams: '2s', fillBots: 'normal', uniqueFactions, mapId: 'random' });
    const rec = (m as unknown as { live: Map<string, { rec: Parameters<typeof buildMatch>[0] }> }).live.values().next().value!.rec;
    for (let seed = 0; seed < 20; seed++) {
      let x = seed + 1;
      const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
      const { init, humans } = buildMatch(rec, false, rnd);
      expect(init.players.map((p) => p.team)).toEqual([0, 0, 1, 1]);
      expect(init.players[3]).toMatchObject({ isBot: true, botLevel: 'normal' });
      expect(new Set(init.players.map((p) => p.faction)).size).toBe(4);
      for (const p of init.players) expect(FACTION_IDS).toContain(p.faction);
      expect(['scrapyard_bowl', 'sandbox']).toContain(init.mapId);
      expect(init.settings).toMatchObject({ maxPlayers: 4, skipDrop: false, mapId: init.mapId });
      expect(humans.map((h) => [h.pid, h.session])).toEqual([
        [0, 'ann'],
        [1, 'bo'],
        [2, 'cy'],
      ]);
    }
  });

  it('moves to another instance with its members', async () => {
    const rig = new Rig();
    const a = rig.manager('A');
    await lobbyWith(rig, a, ['ann', 'bo']);
    const code = rig.state('ann').code;
    await a.drain();
    const b = rig.manager('B');
    await b.adopt();
    expect(b.count).toBe(1);
    expect(b.lobbyOf('ann')?.code).toBe(code);
    b.connected('ann');
    const l = rig.state('ann');
    expect(l.code).toBe(code);
    expect(l.slots[0].connected).toBe(true);
    expect(l.slots[1].connected).toBe(false); // until Bo's connection comes back
    // Instance A had released it: joining by code on B works.
    expect(await b.join('cy', 'cy', code, undefined)).toEqual({ ok: true });
    expect(rig.state('cy').you).toBe(2);
  });

  it('holds its members while the match starts', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await lobbyWith(rig, m, ['ann', 'bo']);
    const gate = deferred();
    rig.gate = gate.promise;
    await startNow(rig, m, ['ann', 'bo']);
    // The match is being made with Bo in it: Bo can't walk away (or into another lobby) now.
    expect(m.leave('bo', 'left')).toMatchObject({ ok: false, code: 'in_match' });
    expect(await m.create('bo', 'bo', 'Elsewhere', {}, undefined)).toMatchObject({ ok: false, code: 'in_match' });
    expect(m.lobbyOf('bo')).not.toBeNull();
    gate.resolve();
    await flush();
    expect(rig.starts).toHaveLength(1);
    expect(m.lobbyOf('ann')).toBeNull();
    expect(m.lobbyOf('bo')).toBeNull();
    // Afterwards Bo is free to make a lobby, and keeps it.
    expect(await m.create('bo', 'bo', 'Next', {}, undefined)).toEqual({ ok: true });
    expect(m.lobbyOf('bo')?.name).toBe('Next');
  });

  it("adopts from the store under the lease: a lobby closed meanwhile stays closed, members who moved on stay put", async () => {
    const rig = new Rig();
    const a = rig.manager('A');
    const b = rig.manager('B');
    await lobbyWith(rig, a, ['ann', 'bo']);
    const id = a.lobbyOf('ann')!.id;
    const code = rig.state('ann').code;
    // B is asked for the lobby (a member reconnected there) while A still runs it: B waits for the lease.
    let adopted: boolean | null = null;
    const ensuring = b.ensure(id, 60_000).then((ok) => (adopted = ok));
    await new Promise((r) => setTimeout(r, 50));
    expect(adopted).toBeNull();
    // Meanwhile A starts it: the lobby is closed and its lease let go. B must not bring back its old copy.
    await startNow(rig, a, ['ann', 'bo']);
    await ensuring;
    expect(adopted).toBe(false);
    expect(b.count).toBe(0);
    expect(await rig.store.getString(keys.lobby(id))).toBeNull();
    expect(await b.join('cy', 'cy', code, undefined)).toMatchObject({ ok: false, code: 'not_found' });

    // Instance C dies with a lobby; meanwhile Bo makes a new lobby on B. When B adopts C's lobby, Bo's slot
    // there is opened: Bo stays where Bo went.
    const c = rig.manager('C');
    await lobbyWith(rig, c, ['dee', 'bo']);
    const orphan = c.lobbyOf('dee')!.id;
    expect(await b.create('bo', 'bo', 'Bo room', {}, undefined)).toEqual({ ok: true });
    const mine = b.lobbyOf('bo')!.id;
    rig.t += 31_000; // C's lease runs out
    await b.adopt();
    expect(b.count).toBe(2);
    expect(b.lobbyOf('bo')?.id).toBe(mine);
    expect(b.lobbyOf('dee')?.id).toBe(orphan);
    b.connected('dee');
    expect(rig.state('dee').slots.filter((s) => s.kind === 'human').map((s) => s.name)).toEqual(['dee']);
  });

  it('takes a lapsed lease again, and sends members over when another instance holds it', async () => {
    const rig = new Rig();
    const a = rig.manager('A');
    await lobbyWith(rig, a, ['ann']);
    const id = a.lobbyOf('ann')!.id;
    rig.t += 31_000; // the store was out of reach: A's lease lapsed, nobody took it
    await a.refresh();
    expect(a.count).toBe(1);
    expect(await rig.store.getString(keys.lobbyLease(id))).toBe('A');
    expect(rig.moved).toEqual([]);

    rig.t += 31_000; // it lapses again, and this time B adopts the lobby first
    const b = rig.manager('B');
    await b.adopt();
    expect(b.count).toBe(1);
    await a.refresh();
    expect(a.count).toBe(0);
    expect(a.lobbyOf('ann')).toBeNull();
    expect(rig.moved).toEqual(['ann']); // ann's connection is sent over (it reconnects to B)
  });

  it('on SIGTERM stops joins and starts first, lets a start under way finish, then hands lobbies over', async () => {
    const rig = new Rig();
    const a = rig.manager('A');
    await lobbyWith(rig, a, ['ann', 'bo']);
    await lobbyWith(rig, a, ['cy', 'dee']);
    const starting = a.lobbyOf('ann')!.id;
    const waiting = a.lobbyOf('cy')!;
    const gate = deferred();
    rig.gate = gate.promise;
    await startNow(rig, a, ['ann', 'bo']);

    a.freeze();
    expect(await a.join('eve', 'eve', waiting.code, undefined)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await a.create('eve', 'eve', 'Late', {}, undefined)).toMatchObject({ ok: false, code: 'unavailable' });
    a.ready('cy', true);
    a.ready('dee', true);
    rig.t += 60_000;
    a.tick(); // no countdown starts a match now
    expect(await a.hostAction('cy', { action: 'force_start' })).toMatchObject({ ok: false, code: 'unavailable' });
    expect(a.slot('dee', { color: 7 })).toEqual({ ok: true }); // members still play with their slots

    let drained = false;
    const draining = a.drain().then(() => (drained = true));
    await flush();
    expect(drained).toBe(false); // the start under way settles first
    gate.resolve();
    await draining;
    expect(rig.starts).toHaveLength(1);
    expect(await rig.store.smembers(keys.lobbies)).toEqual([waiting.id]); // the started one is gone
    expect(await rig.store.getString(keys.lobby(starting))).toBeNull();
    // Handed over: A changes nothing any more.
    expect(a.slot('dee', { color: 3 })).toMatchObject({ ok: false, code: 'unavailable' });
    expect(a.leave('cy', 'left')).toMatchObject({ ok: false, code: 'unavailable' });
    const b = rig.manager('B');
    await b.adopt();
    expect(b.lobbyOf('dee')?.slots.find((s) => s.session === 'dee')?.color).toBe(7);
  });

  it('Quick Play fills one lobby per mode, starts when full, or after a minute with bots', async () => {
    const rig = new Rig();
    const m = rig.manager();
    expect(await m.quickPlay('ann', 'ann', 'royale')).toEqual({ ok: true });
    const royale = rig.state('ann');
    expect(royale).toMatchObject({ name: 'Quick Play Royale', quick: { startsInMs: 60_000 }, forceStartInMs: null });
    expect(royale.settings).toMatchObject({ mode: 'royale', mapId: 'random', fillBots: 'normal', visibility: 'public' });
    expect(await m.quickPlay('bo', 'bo', 'royale')).toEqual({ ok: true });
    expect(rig.state('bo').id).toBe(royale.id);
    expect(await m.quickPlay('bo', 'bo', 'royale')).toEqual({ ok: true }); // already there: stays
    expect(rig.state('bo').slots.filter((x) => x.kind === 'human')).toHaveLength(2);
    // Another mode is another queue; an unknown one is Royale.
    expect(await m.quickPlay('cy', 'cy', 'duel')).toEqual({ ok: true });
    const duel = rig.state('cy');
    expect(duel.id).not.toBe(royale.id);
    expect(duel.settings).toMatchObject({ mode: 'duel', maxPlayers: 2 });
    expect(await m.quickPlay('dee', 'dee', 'chess')).toEqual({ ok: true });
    expect(rig.state('dee').id).toBe(royale.id);
    // No host tools; the browser marks it.
    expect(await m.hostAction('ann', { action: 'add_bot', slot: 3, level: 'hard' })).toMatchObject({ ok: false, code: 'not_host' });
    const rows = await m.list();
    expect(rows.find((r) => r.id === royale.id)).toMatchObject({ quick: true, host: '', players: 3 });

    // The duel fills: a 5 s countdown, no ready check.
    expect(await m.quickPlay('eve', 'eve', 'duel')).toEqual({ ok: true });
    expect(rig.state('cy').countdownMs).toBe(5000);
    m.disconnected('eve'); // a dropped player doesn't count as there
    expect(rig.state('cy').countdownMs).toBeNull();
    m.connected('eve');
    expect(rig.state('cy').countdownMs).toBe(5000);
    rig.t += 5000;
    m.tick();
    await flush();
    expect(rig.starts.map((r) => r.init.players.map((p) => p.name))).toEqual([['cy', 'eve']]);

    // The Royale lobby waits a minute, then starts with Normal bots in the empty seats.
    rig.t += 54_999;
    m.tick();
    await flush();
    expect(rig.starts).toHaveLength(1);
    rig.t += 1;
    m.tick();
    await flush();
    expect(rig.starts).toHaveLength(2);
    const players = rig.starts[1].init.players;
    expect(players.length).toBe(royale.settings.maxPlayers);
    expect(players.filter((p) => !p.isBot).map((p) => p.name)).toEqual(['ann', 'bo', 'dee']);
    expect(players.filter((p) => p.isBot).every((p) => p.botLevel === 'normal')).toBe(true);
  });

  it('Quick Play starts early when every human is ready, and never without a connected human', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await m.quickPlay('ann', 'ann', 'classic');
    m.ready('ann', true); // bots fill the rest, so one ready player is enough
    expect(rig.state('ann').countdownMs).toBe(5000);
    m.ready('ann', false);
    rig.t += 40_000;
    m.disconnected('ann');
    rig.t += 20_000; // the minute is up, within Ann's 30 s grace
    m.tick();
    await flush();
    expect(rig.starts).toHaveLength(0); // nobody connected: it waits
    m.connected('ann');
    m.tick();
    await flush();
    expect(rig.starts).toHaveLength(1);
    expect(rig.starts[0].init.settings.mode).toBe('classic');
  });
});

describe('rematch (§3.3)', () => {
  /** Ann hosts Bo and Cy with a password, a bot sits in the fourth slot; their match runs, then it is over. */
  async function played(rig: Rig, m: LobbyManager) {
    expect(await m.create('ann', 'Ann', 'Friday night', { maxPlayers: 4, fog: 'off', mapId: 'scrapyard_bowl', visibility: 'public' }, 'hunter2')).toEqual({ ok: true });
    const code = rig.state('ann').code;
    for (const s of ['bo', 'cy']) expect(await m.join(s, s, code, 'hunter2')).toEqual({ ok: true });
    await m.hostAction('ann', { action: 'add_bot', slot: 3, level: 'hard' });
    m.slot('ann', { faction: 'brood', color: 9 });
    m.slot('bo', { faction: 'plunder' });
    m.chat('ann', 'glhf');
    await startNow(rig, m, ['ann', 'bo', 'cy']);
    const req = rig.starts.at(-1)!;
    expect(m.count).toBe(0);
    expect(req.humans.map((h) => [h.pid, h.slot, h.session])).toEqual([[0, 0, 'ann'], [1, 1, 'bo'], [2, 2, 'cy']]);
    rig.sent.clear();
    rig.t += 20 * 60_000;
    const seats = (...who: string[]): RematchSeat[] => req.humans.filter((h) => who.includes(h.session)).map(({ slot, session, name }) => ({ slot, session, name }));
    /** `who` asks while `here` are at the results. */
    const ask = (who: string, ...here: string[]): Promise<LobbyResult> => m.rematch(who, who, 'm1', req.lobby, seats(...here));
    return { code, id: req.lobby.id, ask };
  }

  it('opens the same lobby again and keeps the slots of those still at the results', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const { code, id, ask } = await played(rig, m);
    // Bo asks first; Ann looks at the results, Cy is gone.
    expect(await ask('bo', 'ann', 'bo')).toEqual({ ok: true });
    const l = rig.state('bo');
    expect(l).toMatchObject({ id, code, name: 'Friday night', hasPassword: true, you: 1, countdownMs: null, settings: { fog: 'off', mapId: 'scrapyard_bowl', maxPlayers: 4 } });
    expect(l.slots.map((s) => [s.kind, s.name, s.faction, s.connected, s.held ?? false, s.ready])).toEqual([
      ['human', 'Ann', 'brood', false, true, false],
      ['human', 'bo', 'plunder', true, false, false],
      ['open', '', 'random', true, false, false],
      ['bot', expect.stringMatching(/AI/), 'random', true, false, true],
    ]);
    expect(l.slots[0].host).toBe(true); // it is still Ann's lobby
    expect(l.chat.map((c) => c.text)).not.toContain('glhf');
    expect(rig.last('ann')).toEqual({ t: 'REMATCH', matchId: 'm1', names: ['bo'] });
    expect(rig.lobbyOf.get('bo')).toBe(id);
    expect(m.lobbyOf('ann')).toBeNull();
    expect((await m.list()).map((r) => [r.code, r.players])).toEqual([[code, 3]]);
    // Everybody who is there is ready, but Ann may still come.
    m.ready('bo', true);
    expect(rig.state('bo').countdownMs).toBeNull();

    // Cy comes back after all: no password needed, the slot was free again.
    expect(await ask('cy', 'ann')).toEqual({ ok: true });
    expect(rig.state('cy').you).toBe(2);
    expect(rig.last('ann')).toEqual({ t: 'REMATCH', matchId: 'm1', names: ['bo', 'cy'] });
    // Ann finds her slot as it was, and starts the next match.
    expect(await ask('ann', 'ann')).toEqual({ ok: true });
    expect(rig.state('ann').slots[0]).toMatchObject({ kind: 'human', name: 'ann', faction: 'brood', color: 9, connected: true, host: true });
    expect(rig.state('ann').slots[0].held).toBeUndefined();
    await startNow(rig, m, ['ann', 'cy']);
    expect(rig.starts).toHaveLength(2);
    expect(rig.starts[1].lobby.id).toBe(id);
  });

  it('tells somebody whose link is back who waits', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const { id, ask } = await played(rig, m);
    await ask('bo', 'ann', 'bo');
    m.disconnected('ann');
    await ask('cy', 'cy');
    expect(rig.last('ann')).toMatchObject({ names: ['bo'] }); // the last word before the link broke
    m.watch('ann', 'm1', id);
    expect(rig.last('ann')).toEqual({ t: 'REMATCH', matchId: 'm1', names: ['cy', 'bo'] }); // Cy got Ann's slot
    m.leave('cy', 'left');
    expect(rig.last('ann')).toMatchObject({ names: ['bo'] });
    // Not somebody who is in the lobby already, and nobody hears of a lobby that isn't open.
    m.watch('bo', 'm1', id);
    expect(rig.last('bo')?.t).toBe('LOBBY_STATE');
    m.watch('dan', 'm1', 'l_gone');
    expect(rig.last('dan')).toBeUndefined();
  });

  it('frees a kept slot when its player leaves the results, or after a minute', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const { code, ask } = await played(rig, m);
    await ask('bo', 'ann', 'bo', 'cy');
    m.ready('bo', true);
    // Nobody else gets a kept slot.
    expect(await m.join('dan', 'dan', code, 'hunter2')).toMatchObject({ ok: false, code: 'full' });
    // Ann leaves the results: the slot is free, and Bo runs the lobby now.
    m.release('ann');
    expect(rig.state('bo').slots.map((s) => s.kind)).toEqual(['open', 'human', 'human', 'bot']);
    expect(rig.state('bo').slots[1].host).toBe(true);
    expect(rig.state('bo').countdownMs).toBeNull(); // Cy may still come
    // A minute later the lobby stops waiting for Cy: whoever is there is ready.
    rig.t += 59_000;
    m.tick();
    expect(rig.state('bo').slots[2].held).toBe(true);
    rig.t += 1_000;
    m.tick();
    expect(rig.state('bo').slots[2].kind).toBe('open');
    expect(rig.state('bo').countdownMs).toBe(5000);
    // Cy can still come, like anybody who knows the lobby.
    expect(await ask('cy', 'cy')).toEqual({ ok: true });
    expect(rig.state('cy').you).toBe(0);
  });

  it('tells those at the results who waits, for as long as they are there', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const { ask } = await played(rig, m);
    const waiting = (s: string) => rig.sent.get(s)!.flatMap((x) => (x.t === 'REMATCH' ? [x.names] : [])).at(-1);
    await ask('bo', 'ann', 'bo', 'cy');
    expect(waiting('ann')).toEqual(['bo']);
    // The slots are free after a minute; the news goes on.
    rig.t += 60_000;
    m.tick();
    await ask('cy', 'ann', 'cy');
    expect(rig.state('bo').slots.map((s) => s.name)).toEqual(['cy', 'bo', '', expect.stringMatching(/AI/)]);
    expect(waiting('ann')).toEqual(['cy', 'bo']);
    m.disconnected('cy');
    expect(waiting('ann')).toEqual(['bo']);
    m.connected('cy');
    // Their match starts: nobody waits any more.
    await startNow(rig, m, ['bo', 'cy']);
    expect(rig.starts).toHaveLength(2);
    expect(waiting('ann')).toEqual([]);
    // Whoever leaves the results hears nothing.
    expect(waiting('cy')).toEqual(['bo']);
  });

  it('opens it once when two ask at the same moment, and not while they play again', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const { ask } = await played(rig, m);
    expect(await Promise.all([ask('bo', 'ann', 'bo', 'cy'), ask('cy', 'ann', 'bo', 'cy')])).toEqual([{ ok: true }, { ok: true }]);
    expect(m.count).toBe(1);
    expect(rig.state('bo').slots.filter((s) => s.kind === 'human' && s.connected).map((s) => s.name)).toEqual(['bo', 'cy']);
    m.release('ann');
    const gate = deferred();
    rig.gate = gate.promise;
    await startNow(rig, m, ['bo', 'cy']);
    expect(await ask('ann')).toMatchObject({ ok: false, code: 'in_match' });
    gate.resolve();
  });

  it('lets the host turn a kept slot away', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const { ask } = await played(rig, m);
    await ask('ann', 'ann', 'bo');
    expect(await m.hostAction('ann', { action: 'transfer', slot: 1 })).toMatchObject({ ok: false }); // Bo isn't there
    expect(await m.hostAction('ann', { action: 'kick', slot: 1 })).toEqual({ ok: true });
    expect(rig.state('ann').slots[1].kind).toBe('open');
    expect(rig.last('bo')).toEqual({ t: 'REMATCH', matchId: 'm1', names: [] });
    expect(await ask('bo', 'bo')).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('takes another code when somebody else has the old one, and a password still works', async () => {
    const rig = new Rig();
    const m = rig.manager();
    const { code, ask } = await played(rig, m);
    await rig.store.setIfAbsent(keys.code(code), 'l_other', 60_000);
    await ask('ann', 'ann');
    const l = rig.state('ann');
    expect(l.code).not.toBe(code);
    expect(await m.join('dan', 'dan', l.code, 'nope')).toMatchObject({ ok: false, code: 'wrong_password' });
    expect(await m.join('dan', 'dan', l.code, 'hunter2')).toEqual({ ok: true });
  });

  it('gives a Quick Play lobby another minute to fill', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await m.quickPlay('ann', 'ann', 'royale');
    await startNow(rig, m, ['ann']);
    const req = rig.starts[0];
    rig.t += 20 * 60_000;
    await m.rematch('ann', 'ann', 'm1', req.lobby, req.humans);
    expect(rig.state('ann').quick).toEqual({ startsInMs: 60_000 });
    expect(await m.quickPlay('bo', 'bo', 'royale')).toEqual({ ok: true });
    expect(rig.state('bo').id).toBe(req.lobby.id);
  });

  it('forgets kept slots when the lobby moves to another instance', async () => {
    const rig = new Rig();
    const a = rig.manager('A');
    const { ask } = await played(rig, a);
    await ask('bo', 'ann', 'bo');
    await a.drain();
    const b = rig.manager('B');
    await b.adopt();
    b.connected('bo');
    expect(rig.state('bo').slots.map((s) => s.kind)).toEqual(['open', 'human', 'open', 'bot']);
    expect(rig.state('bo').slots[1].host).toBe(true);
  });
});

describe('lobby settings', () => {
  it('accepts every option the lobby screen offers (shared lists, §14.2)', () => {
    const base = defaultSettings();
    const offered: [keyof LobbySettings, readonly unknown[]][] = [
      ...(Object.entries(LOBBY_OPTIONS) as [keyof LobbySettings, readonly unknown[]][]),
      ['graceSec', GRACE_STEPS_SEC],
      ['locatorIntervalSec', [LOCATOR_RANGE[0], 120, 150, 180, 210, LOCATOR_RANGE[1]]],
      ['pausesPerPlayer', [PAUSES_RANGE[0], 1, 2, PAUSES_RANGE[1]]],
      ...(['exposure', 'surges', 'afterlifeVote', 'superweapons', 'exileProtocol', 'mostWanted', 'battleSmoke', 'medals', 'uniqueFactions', 'spectators'] as const).map((k): [keyof LobbySettings, readonly unknown[]] => [k, [false, true]]),
    ];
    for (const [key, values] of offered) {
      for (const v of values) {
        const out = sanitizeSettings({ [key]: v }, { ...base, mode: 'custom' }, true);
        expect(out[key], `${key}=${String(v)}`).toBe(v);
      }
    }
  });

  it('skips the drop phase only on a dev or test server that is asked to', () => {
    const skip = { skipDrop: true };
    expect(initialSettings({}, false).skipDrop).toBe(false);
    expect(initialSettings(skip, false).skipDrop).toBe(true);
    expect(sanitizeSettings({}, initialSettings(skip, false), false).skipDrop).toBe(true);
    expect(initialSettings(skip, true).skipDrop).toBe(false);
    expect(sanitizeSettings(skip, defaultSettings(skip), true).skipDrop).toBe(false);
    expect(quickSettings('royale', true).skipDrop).toBe(false);
  });
});

