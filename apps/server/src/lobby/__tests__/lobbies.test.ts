// Lobby rules (§22.3, §18.8, D-NET-11) without sockets: a fake clock, a MemoryStore and recorded messages.
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { FACTION_IDS } from '@fallpoint/shared';
import type { LobbyState, ServerMsg } from '@fallpoint/shared/net/protocol';
import { silentLog } from '../../log';
import { keys, MemoryStore } from '../../persist/store';
import { buildMatch, LobbyManager, type StartRequest } from '../lobbies';

class Rig {
  t = 1_000_000;
  readonly store = new MemoryStore(() => this.t);
  readonly sent = new Map<string, ServerMsg[]>();
  readonly lobbyOf = new Map<string, string | null>();
  readonly starts: StartRequest[] = [];
  failStart: string | null = null;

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
      start: async (req) => {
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

  it('builds matches: teams by slot groups, fill bots, unique random factions, a fitting random map', async () => {
    const rig = new Rig();
    const m = rig.manager();
    await lobbyWith(rig, m, ['ann', 'bo', 'cy'], { maxPlayers: 4, teams: '2s', fillBots: 'normal', uniqueFactions: true, mapId: 'random' });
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
      expect(init.settings).toMatchObject({ maxPlayers: 4, skipDrop: true, mapId: init.mapId });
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
});
