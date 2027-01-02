// Lobby screen helpers (§14.2, §18.8): option lists, labels, colour and faction picks, the READY line.
import { FACTIONS } from '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { defaultSettings, type LobbySettings } from '@fallpoint/shared/sim/settings';
import type { LobbySlot, LobbyState } from '@fallpoint/shared/net/protocol';
import { cleanNickname } from '../OnlineScreen';
import { clock, difficultyText, handoffLink, joinLink, lobbyMapIds, lobbyStatus, mapBlurb, maxPlayersOptions, nextFreeColor, rematchLabel, rematchNews, rowsFor, settingRows, slotLabel, slotTags, takenFactions } from '../lobbyText';
import { wrapLines } from '../pixel';

function slot(index: number, o: Partial<LobbySlot> = {}): LobbySlot {
  return { index, kind: 'open', name: '', faction: 'random', color: index, team: index, ready: false, host: false, connected: true, ...o };
}

function lobby(slots: LobbySlot[], o: Partial<LobbyState> = {}): LobbyState {
  return { id: 'l1', code: 'ABC234', name: 'Room', settings: defaultSettings(), hasPassword: false, slots, you: 0, countdownMs: null, forceStartInMs: null, chat: [], ...o };
}

describe('lobby text', () => {
  it('offers every §14.2 setting with its defaults among the options', () => {
    const rows = settingRows();
    const keys = rows.map((r) => r.key);
    for (const k of ['teams', 'startingResources', 'graceSec', 'locatorIntervalSec', 'exposure', 'orbitalCaches', 'surges', 'afterlifeVote', 'superweapons', 'exileProtocol', 'mostWanted', 'battleSmoke', 'medals', 'dropIntel', 'uniqueFactions', 'fog', 'unitCapPct', 'gameSpeed', 'fillBots', 'spectators', 'spectatorDelaySec', 'pausesPerPlayer', 'caretakerMin', 'abandonMin', 'visibility']) {
      expect(keys).toContain(k);
    }
    const d = defaultSettings();
    for (const r of rows) {
      expect(r.options, r.key).toContain(d[r.key]);
      for (const v of r.options) expect(r.format(v).length, `${r.key}=${String(v)}`).toBeGreaterThan(0);
    }
    const grace = rows.find((r) => r.key === 'graceSec')!;
    expect(grace.format(300)).toBe('5:00');
    expect(rows.find((r) => r.key === 'locatorIntervalSec')!.options).toEqual([90, 120, 150, 180, 210, 240]);
    expect(rows.find((r) => r.key === 'abandonMin')!.format(0)).toBe('Never');
    expect(rows.find((r) => r.key === 'gameSpeed')!.options.map((v) => rows.find((r) => r.key === 'gameSpeed')!.format(v))).toEqual(['0.75x', '1.0x', '1.25x']);
  });

  it('leaves out what a mode has no use for (§14.1)', () => {
    const gone = (o: Partial<LobbySettings>) => {
      const shown = rowsFor(defaultSettings(o)).map((r) => r.key);
      return settingRows().map((r) => r.key).filter((k) => !shown.includes(k));
    };
    for (const mode of ['royale', 'squads', 'custom'] as const) expect(gone({ mode }), mode).toEqual([]);
    expect(gone({ mode: 'classic' })).toEqual(['orbitalCaches', 'surges', 'afterlifeVote', 'mostWanted', 'battleSmoke']);
    expect(gone({ mode: 'duel' })).toEqual(['teams', 'orbitalCaches', 'surges', 'afterlifeVote', 'mostWanted', 'battleSmoke']);
    expect(gone({ orbitalCaches: 'off' })).toEqual(['afterlifeVote']);
    expect(gone({ spectators: false })).toEqual(['spectatorDelaySec']);
  });

  it('lists maps with Random first and caps players by map', () => {
    const ids = lobbyMapIds(false);
    expect(ids[0]).toBe('random');
    expect(ids).toContain('scrapyard_bowl');
    expect(lobbyMapIds(true)).not.toContain('sandbox');
    expect(maxPlayersOptions('scrapyard_bowl')).toEqual([2, 3, 4]);
    expect(mapBlurb('scrapyard_bowl')).toMatch(/^Small 96x96/);
    expect(mapBlurb('random', true)).toBe('Fits the players (up to 4)');
    expect(clock(150)).toBe('2:30');
  });

  it('picks free colours and blocks taken factions only when unique', () => {
    const l = lobby([slot(0, { kind: 'human', name: 'ann', color: 0, faction: 'plunder' }), slot(1, { kind: 'bot', name: 'Vex (AI)', color: 1, faction: 'plunder' }), slot(2, { kind: 'open', color: 2 })]);
    expect(nextFreeColor(l, 0, 1)).toBe(2); // 1 is the bot's; open slots don't hold colours
    expect(nextFreeColor(l, 0, -1)).toBe(11);
    expect(takenFactions(l).size).toBe(0);
    const unique = { ...l, settings: defaultSettings({ uniqueFactions: true }) };
    expect([...takenFactions(unique)]).toEqual(['plunder']);
    expect(slotLabel(l.slots[1])).toBe('Vex (AI)');
    expect(slotLabel({ ...l.slots[1], botLevel: 'hard' })).toBe('Vex (AI) Hard');
    expect(slotLabel(l.slots[2])).toBe('Open');
  });

  it('says what the lobby waits for', () => {
    const one = lobby([slot(0, { kind: 'human', name: 'ann' }), slot(1)]);
    expect(lobbyStatus(one)).toMatch(/add a bot/);
    expect(lobbyStatus({ ...one, settings: defaultSettings({ fillBots: 'normal' }) })).toBe('0 of 1 ready');
    const two = lobby([slot(0, { kind: 'human', name: 'ann', ready: true }), slot(1, { kind: 'human', name: 'bo' })]);
    expect(lobbyStatus(two)).toBe('1 of 2 ready');
    expect(lobbyStatus({ ...two, countdownMs: 3200 })).toBe('Starting in 4');
  });

  it('says who wants a rematch and whom it waits for (§3.3)', () => {
    expect([rematchLabel([]), rematchLabel(['Ann']), rematchLabel(['Ann', 'Bo'])]).toEqual(['Rematch', 'Rematch (1)', 'Rematch (2)']);
    expect([rematchNews(['Ann']), rematchNews(['Ann', 'Bo']), rematchNews(['Ann', 'Bo', 'Cy'])]).toEqual(['Ann wants a rematch', 'Ann and Bo want a rematch', '3 players want a rematch']);
    const human = (i: number, name: string, o: Partial<LobbySlot> = {}) => slot(i, { kind: 'human', name, ready: true, ...o });
    const late = { ready: false, connected: false, held: true as const };
    const l = lobby([human(0, 'Ann', { host: true }), human(1, 'Bo', { ready: false }), human(2, 'Cy', late), human(3, 'Dan', late)]);
    expect(lobbyStatus(l)).toBe('1 of 4 ready');
    l.slots[1].ready = true;
    expect(lobbyStatus(l)).toBe('Waiting for 2 players');
    l.slots[3] = slot(3);
    expect(lobbyStatus(l)).toBe('Waiting for Cy');
    expect(l.slots.map((s) => slotTags(l, s))).toEqual(['Host', '', 'At the results', '']);
    expect(slotTags(lobby([], { settings: defaultSettings({ teams: '2s' }) }), human(3, 'Dan', { connected: false, team: 1 }))).toBe('Link lost  Team 2');
  });

  it('builds share links and cleans nicknames', () => {
    expect(joinLink('https://play.example/', 'ABC234')).toBe('https://play.example/join/ABC234');
    expect(handoffLink('https://play.example', 'XYZ789')).toBe('https://play.example/?handoff=XYZ789');
    expect(cleanNickname('  Big   Boss  ')).toBe('Big Boss');
    expect(cleanNickname('x'.repeat(40))).toHaveLength(16);
  });

  it('wraps text at spaces and splits long words', () => {
    expect(wrapLines('hello there general kenobi', 11)).toEqual(['hello there', 'general', 'kenobi']);
    expect(wrapLines('abcdefghijkl', 5)).toEqual(['abcde', 'fghij', 'kl']);
    expect(wrapLines('a\nb', 10)).toEqual(['a', 'b']);
  });
});

describe('how hard a faction is to play', () => {
  it('and that its own army is still to come, while it is', () => {
    expect(difficultyText({ ...FACTIONS.plunder, difficulty: 2 })).toBe('Difficulty **');
    expect(difficultyText(FACTIONS.bulwark)).toBe('Difficulty *');
    expect(difficultyText({ ...FACTIONS.bulwark, roster: [] })).toBe('Difficulty *  - common units only for now');
  });
});
