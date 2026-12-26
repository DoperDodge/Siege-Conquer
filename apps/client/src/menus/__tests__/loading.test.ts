// The loading screen's texts (LOADING, §3): who is in, whom the start waits for, one tip that is true in this match.
import '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { FONT_5x7, wrapText } from '@fallpoint/shared/art/font';
import type { MatchInfo, PublicPlayer } from '@fallpoint/shared/net/view';
import { defaultSettings, type LobbySettings } from '@fallpoint/shared/sim/settings';
import { loadingRows, loadingStatus, loadingTip, TIPS } from '../loading';

const player = (id: number, o: Partial<PublicPlayer> = {}): PublicPlayer => ({ id, name: `P${id}`, faction: 'bulwark', team: id, color: id, isBot: false, ...o });

function info(o: { players?: PublicPlayer[]; you?: number; seed?: number; settings?: Partial<LobbySettings> } = {}): MatchInfo {
  const players = o.players ?? [player(0, { name: 'Ann' }), player(1, { name: 'Bo', faction: 'plunder' }), player(2, { name: 'Vex (AI)', isBot: true }), player(3, { name: 'Cy' })];
  return { mapId: 'scrapyard_bowl', mapName: 'Scrapyard Bowl', seed: o.seed ?? 1, settings: defaultSettings(o.settings), players, you: o.you ?? 0, team: 0 } as unknown as MatchInfo;
}

describe('the loading screen', () => {
  it('lists everybody with who is ready, and says whom it waits for', () => {
    const m = info();
    expect(loadingRows(m, [0, 1, 3]).map((r) => [r.name, r.faction, r.state, r.you, r.team])).toEqual([
      ['Ann', 'Bulwark', 'loading', true, ''],
      ['Bo', 'Plunder', 'loading', false, ''],
      ['Vex (AI)', 'Bulwark', 'bot', false, ''],
      ['Cy', 'Bulwark', 'loading', false, ''],
    ]);
    expect(loadingStatus(m, [0, 1, 3])).toBe('Loading the map');
    expect(loadingStatus(m, [1, 3])).toBe('Waiting for 2 players');
    expect(loadingRows(m, [1]).map((r) => r.state)).toEqual(['ready', 'loading', 'bot', 'ready']);
    expect(loadingStatus(m, [1])).toBe('Waiting for Bo');
    expect(loadingStatus(m, [])).toBe('Here we go');
  });

  it('puts teammates together', () => {
    const m = info({ settings: { teams: '2s' }, players: [player(0, { team: 0 }), player(1, { team: 1 }), player(2, { team: 0 }), player(3, { team: 1 })] });
    expect(loadingRows(m, []).map((r) => [r.id, r.team])).toEqual([
      [0, 'Team 1'],
      [2, 'Team 1'],
      [1, 'Team 2'],
      [3, 'Team 2'],
    ]);
  });

  it('gives a tip that is true in this match and fits a phone', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 200; seed++) seen.add(loadingTip(info({ seed })));
    expect(seen.size).toBe(TIPS.length);
    for (const tip of seen) {
      expect(wrapText(tip.toUpperCase(), 160, FONT_5x7).length, tip).toBeLessThanOrEqual(5);
      for (const ch of tip.toUpperCase()) expect(ch === ' ' || FONT_5x7.glyphs.has(ch.codePointAt(0)!), `${ch} in "${tip}"`).toBe(true);
    }
    const tips = (settings: Partial<LobbySettings>) => {
      const all = new Set<string>();
      for (let seed = 0; seed < 200; seed++) all.add(loadingTip(info({ seed, settings })));
      return [...all];
    };
    const bare = tips({ orbitalCaches: 'off', surges: false, exileProtocol: false, battleSmoke: false, graceSec: 0, skipDrop: true });
    expect(bare.filter((t) => /cache|surg|derelict|smoke|hurt each other|locked in/i.test(t))).toEqual([]);
    expect(bare.length).toBeGreaterThan(4);
    expect([true, false].map((afterlifeVote) => tips({ afterlifeVote }).filter((t) => /vote/i.test(t)).length)).toEqual([1, 0]);
    // Classic Conquest and Duels have none of the battle-royale extras, whatever their switches say (§14.1).
    expect([...seen].filter((t) => /cache|surg|vault|smoke/i.test(t))).toHaveLength(5);
    for (const mode of ['classic', 'duel'] as const) expect(tips({ mode }).filter((t) => /cache|surg|vault|smoke/i.test(t)), mode).toEqual([]);
    // The Iron Caravan drives; its Core never takes off (§13.8).
    const caravan = info().players.map((p) => ({ ...p, faction: 'iron_caravan' as const }));
    for (let seed = 0; seed < 200; seed++) expect(loadingTip(info({ seed, players: caravan }))).not.toMatch(/take off/);
    expect([...seen].some((t) => /take off/.test(t))).toBe(true);
    // The numbers are the match's own.
    expect(tips({ graceSec: 480 }).some((t) => t.includes('8:00'))).toBe(true);
  });
});
