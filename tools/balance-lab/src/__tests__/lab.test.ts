// The balance lab (§25.3): one short headless match, and the sums over many reports.
import { FACTION_IDS } from '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { lineup, mapIds, playMatch, ROYALE_KEYS, type MatchReport, type PlayerReport, type RoyaleKey } from '../match';
import { median, printMatch, printSummary, summarize } from '../summary';

const player = (o: Partial<PlayerReport>): PlayerReport => ({
  faction: 'bulwark',
  level: 'normal',
  placement: 1,
  outSec: -1,
  by: -1,
  kills: 0,
  unitsLost: 0,
  structuresKilled: 0,
  structuresLost: 0,
  commands: 0,
  earned: [],
  army: [],
  units: {},
  built: {},
  royale: Object.fromEntries(ROYALE_KEYS.map((k) => [k, 0])) as Record<RoyaleKey, number>,
  ...o,
});

const report = (sec: number, winner: number, players: PlayerReport[]): MatchReport => ({
  spec: { map: 'sandbox', seed: 1, mode: 'royale', factions: players.map((p) => p.faction), levels: players.map(() => 'normal'), maxMin: 90, drop: false },
  ended: winner >= 0,
  sec,
  winner,
  players,
  appeared: { caches: 2, vaults: 0, smoke: 0, sites: 0 },
  log: [],
  ms: 1,
  worstTickMs: 5,
});

describe('balance lab', () => {
  it('plays a match headless and reports what each player did', () => {
    const r = playMatch({ map: 'scrapyard_bowl', seed: 1, mode: 'royale', factions: ['bulwark', 'plunder'], levels: ['normal', 'hard'], maxMin: 2, drop: false });
    expect(mapIds()).toContain('scrapyard_bowl');
    expect(r).toMatchObject({ ended: false, sec: 120, winner: -1 });
    expect(r.players.map((p) => [p.faction, p.level])).toEqual([
      ['bulwark', 'normal'],
      ['plunder', 'hard'],
    ]);
    for (const p of r.players) {
      expect(p.earned).toHaveLength(2);
      expect(p.earned[1]).toBeGreaterThan(p.earned[0]);
      expect(p.commands).toBeGreaterThan(0);
      expect(p.built.refinery[0]).toBeLessThan(90);
      expect(p.units.constructor_drone).toBeGreaterThan(0);
    }
    expect(printMatch(r, true)).toContain('cut off at 2:00');
  });

  it('deals the seats out: everybody plays as often as the others, and in every corner', () => {
    expect([0, 1, 2].map((i) => lineup(['bulwark', 'plunder'], 4, i).join())).toEqual(['bulwark,plunder,bulwark,plunder', 'plunder,bulwark,plunder,bulwark', 'bulwark,plunder,bulwark,plunder']);
    for (const [n, of] of [[2, 2], [4, 2], [4, 5], [4, 10], [3, 6], [2, 1]]) {
      const all = FACTION_IDS.slice(0, of);
      const seats = new Map<string, number>();
      for (let i = 0; i < n * of; i++) lineup(all, n, i).forEach((f, s) => seats.set(`${f} ${s}`, (seats.get(`${f} ${s}`) ?? 0) + 1));
      expect(seats.size, `${of} factions, ${n} seats`).toBe(n * of);
      expect(new Set(seats.values()), `${of} factions, ${n} seats`).toEqual(new Set([n]));
    }
  });

  it('adds reports up: length, win rates, placements, and curves over the players still alive', () => {
    const s = summarize(
      [
        report(1200, 0, [player({ earned: [1000, 3000], built: { refinery: [40, 100] } }), player({ faction: 'plunder', placement: 2, outSec: 90, earned: [2000, 2000], built: { refinery: [60] } })]),
        report(1800, 1, [player({ placement: 2, outSec: 1800, earned: [3000, 5000] }), player({ faction: 'plunder', earned: [4000, 8000], units: { rifleman: 4 } })]),
        report(5400, -1, [player({ placement: 0 }), player({ faction: 'plunder', placement: 0 })]),
      ],
      [1, 2],
    );
    expect(s).toMatchObject({ matches: 3, ended: 2, length: [1200, 1500, 1800], worstTickMs: 5 });
    expect(s.appeared.caches).toBe(2);
    const by = Object.fromEntries(s.factions.map((f) => [f.key, f]));
    expect(by.bulwark).toMatchObject({ players: 3, wins: 1, earned: [2000, 4000] });
    expect(by.plunder).toMatchObject({ players: 3, wins: 1, earned: [3000, 8000] }); // the one who was out by 2:00 doesn't count then
    expect(by.bulwark.place).toBeCloseTo((1 + 2 + 1) / 3);
    expect(s.built).toEqual([
      ['refinery', 50, 2],
      ['refinery 2', 100, 1],
    ]);
    expect(printSummary(s)).toContain('2 of 3 matches ended; length 25:00 median (20:00 to 30:00)');
  });

  it('takes medians', () => {
    expect([median([]), median([3]), median([5, 1, 3]), median([4, 1, 3, 2])]).toEqual([0, 3, 3, 2.5]);
  });
});
