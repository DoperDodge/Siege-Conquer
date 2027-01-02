// The post-match screen's numbers (§3.3, D-CLIENT-36): scoreboard order, awards, graph lines and axes, drop spots, and
// the conquest timelapse.
import { describe, expect, it } from 'vitest';
import {
  COMEBACK,
  METRICS,
  awards,
  axisLabels,
  basesOf,
  conquestOf,
  dropSpots,
  flipOrder,
  heatStep,
  matchSeconds,
  metricSeries,
  metricValue,
  momentAt,
  money,
  orderOf,
  pct,
  playSeconds,
  resultRows,
  sampleTimes,
  sharesAt,
  short,
  timeTicks,
  valueAt,
  valueAxis,
} from '../postmatch';
import { framesOf, makeResults, type MadePlayer } from './results';

const rowsOf = (m: Parameters<typeof makeResults>[0]) => {
  const { info, sum } = makeResults(m);
  return { info, sum, rows: resultRows(sum, info) };
};

describe('scoreboard', () => {
  it('lists everyone from first to last', () => {
    const { rows } = rowsOf({ sec: 600, you: 2, players: [{ placement: 3, fell: 200 }, { placement: 1 }, { placement: 2, fell: 500 }, { placement: 4, fell: 100, bot: true }] });
    expect(rows.map((r) => [r.placement, r.name, r.won, r.you, r.bot])).toEqual([
      [1, 'P2', true, false, false],
      [2, 'P3', false, true, false],
      [3, 'P1', false, false, false],
      [4, 'P4', false, false, true],
    ]);
  });

  it('puts teammates who won together in order of kills, and a fallen one at the place they fell', () => {
    const { rows } = rowsOf({
      sec: 600,
      players: [
        { team: 0, placement: 3, fell: 200, stats: { kills: 50 } },
        { team: 0, placement: 1, stats: { kills: 2 } },
        { team: 0, placement: 1, stats: { kills: 9 } },
        { team: 1, placement: 4, fell: 100 },
      ],
    });
    expect(rows.map((r) => r.id)).toEqual([2, 1, 0, 3]);
    expect(rows.map((r) => r.won)).toEqual([true, true, true, false]);
    expect(rows.map((r) => r.ally)).toEqual([true, true, true, false]);
  });

  it('counts the match from touchdown', () => {
    expect(matchSeconds(makeResults({ sec: 754, td: 680, players: [{ placement: 1 }, { placement: 2 }] }).sum)).toBe(754);
  });
});

describe('numbers', () => {
  it('fit five characters, whatever their size', () => {
    expect([0, 812, 9999, 10_000, 12_345, 99_999, 100_000, 999_999, 1_250_000, 123_456_789].map(short)).toEqual(['0', '812', '9,999', '10K', '12.3K', '99.9K', '100K', '999K', '1.2M', '123M']);
    for (let n = 1; n < 1e9; n = Math.ceil(n * 1.37)) expect(short(n).length).toBeLessThanOrEqual(5);
  });

  it('show money in full below a million, and small shares to a tenth', () => {
    expect([0, 1234.9, 88_478, 999_999, 1_234_567].map(money)).toEqual(['$0', '$1,234', '$88,478', '$999,999', '$1.2M']);
    expect([0, 0.3, 3.4, 9.99, 10, 41.7, 100].map(pct)).toEqual(['0%', '0.3%', '3.4%', '9.9%', '10%', '41%', '100%']);
    expect(metricValue('map', 8.9)).toBe('8.9%');
    expect(metricValue('army', 8900)).toBe('$8,900');
  });
});

describe('graphs', () => {
  const match = rowsOf({
    sec: 125,
    td: 680,
    players: [
      { placement: 1, at: (t) => [t * 10, t, t * 100], land: (t) => 5 + t / 100 },
      { placement: 2, fell: 47, at: (t) => [500, 40, 9000 - t], land: () => 3.3 },
    ],
  });

  it('give each player a value every ten seconds, until they fall', () => {
    const [a, b] = metricSeries(match.rows, 'army', match.sum);
    expect(a.t).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
    expect(a.v.slice(0, 3)).toEqual([0, 1000, 2000]);
    expect([a.fell, b.fell]).toEqual([false, true]);
    expect(b.t[b.t.length - 1]).toBe(40);
    expect(metricSeries(match.rows, 'cash', match.sum)[0].v[12]).toBe(1200);
    expect(metricSeries(match.rows, 'materials', match.sum)[1].v[0]).toBe(40);
    expect(metricSeries(match.rows, 'map', match.sum)[1].v[0]).toBe(3.3);
  });

  it('read a value at any stop of the crosshair, and nothing for the fallen', () => {
    const s = metricSeries(match.rows, 'army', match.sum);
    const times = sampleTimes(s);
    expect(times).toHaveLength(13);
    expect(valueAt(s[0], 50)).toBe(5000);
    expect(valueAt(s[1], 40)).toBe(8960);
    expect(valueAt(s[1], 50)).toBeNull();
    expect(valueAt(s[0], 130)).toBe(12_000); // stands: the last known value
    expect(valueAt({ id: 0, t: [], v: [], fell: false }, 0)).toBeNull();
  });

  it('have clean axes that reach every value with few steps', () => {
    for (const metric of METRICS) {
      for (const intervals of [2, 3, 4, 5]) {
        for (let max = 0.05; max < 3e7; max *= 1.31) {
          if (metric === 'map' && max > 100) break;
          const a = valueAxis(max, intervals, metric);
          const top = a.ticks[a.ticks.length - 1];
          expect(a.ticks[0]).toBe(0);
          expect(top).toBeGreaterThanOrEqual(max * (1 - 1e-9));
          expect(a.ticks.length - 1).toBeLessThanOrEqual(intervals);
          expect(a.ticks.length).toBeGreaterThan(1);
          // 1, 2 or 5 at the front.
          expect(['1', '2', '5']).toContain(Number(a.step.toPrecision(6)).toExponential()[0]);
          const labels = axisLabels(a, metric);
          expect(new Set(labels).size).toBe(labels.length);
          for (const l of labels) expect(l.length).toBeLessThanOrEqual(6);
        }
      }
    }
  });

  it('label an axis in one style', () => {
    expect(axisLabels(valueAxis(4200, 5, 'cash'), 'cash')).toEqual(['0', '$1,000', '$2,000', '$3,000', '$4,000', '$5,000']);
    expect(axisLabels(valueAxis(12_800, 4, 'army'), 'army')).toEqual(['0', '$5K', '$10K', '$15K']);
    expect(axisLabels(valueAxis(2_400_000, 3, 'cash'), 'cash')).toEqual(['0', '$1M', '$2M', '$3M']);
    expect(axisLabels(valueAxis(34, 4, 'map'), 'map')).toEqual(['0%', '10%', '20%', '30%', '40%']);
    expect(axisLabels(valueAxis(0, 4, 'map'), 'map')).toEqual(['0%', '0.5%', '1%']);
    // Nobody had any army: an empty graph still has a scale.
    expect(axisLabels(valueAxis(0, 4, 'army'), 'army')).toEqual(['0', '$50', '$100']);
  });

  it('put a few round times under them', () => {
    expect(timeTicks(780, 6)).toEqual([0, 300, 600]);
    expect(timeTicks(780, 8)).toEqual([0, 120, 240, 360, 480, 600, 720]);
    expect(timeTicks(45, 5)).toEqual([0, 10, 20, 30, 40]);
    for (const sec of [0, 7, 100, 1234, 5400, 20_000]) for (const most of [2, 5, 9]) expect(timeTicks(sec, most).length).toBeLessThanOrEqual(Math.max(most + 1, sec / 3600 + 1));
  });
});

describe('awards', () => {
  const best = (players: MadePlayer[], sec = 600) => {
    const m = rowsOf({ sec, players });
    return awards(m.rows, m.sum);
  };

  it('go to the one best at something', () => {
    const got = best([
      { placement: 1, land: (t) => (t === 300 ? 31.4 : 5), stats: { kills: 34, damageDealt: 45_210, cashEarned: 23_400_000, structuresKilled: 1 } },
      { placement: 2, fell: 500, land: () => 20, stats: { kills: 12, damageDealt: 51_000, damageTaken: 900, materialsEarned: 7_700_000, structuresKilled: 1 } },
    ]);
    expect(got.map((a) => [a.id, a.player, a.why])).toEqual([
      ['kills', 0, '34 kills'],
      ['damage', 1, '51K damage dealt'],
      ['cash', 0, '$23.4K earned'],
      ['materials', 1, '7,700 materials dug up'],
      ['land', 0, 'held 31% of the map'],
      ['taken', 1, '900 damage taken'],
    ]);
  });

  it('are not given for nothing, for a tie, or in a match alone', () => {
    expect(best([{ placement: 1 }, { placement: 2, fell: 90 }])).toEqual([]);
    expect(best([{ placement: 1, stats: { kills: 5 } }])).toEqual([]);
  });

  it('count one kill as one kill', () => {
    expect(best([{ placement: 1, stats: { kills: 1, structuresKilled: 1 } }, { placement: 2, fell: 90 }]).map((a) => a.why)).toEqual(['1 kill', '1 structure destroyed']);
  });

  it('compare speed only between people', () => {
    const fast = { apm: 140 };
    expect(best([{ placement: 1, stats: { apm: 90 } }, { placement: 2, fell: 90, bot: true, stats: fast }])).toEqual([]);
    expect(best([{ placement: 1, stats: { apm: 90 } }, { placement: 2, fell: 90, stats: fast }, { placement: 3, fell: 60, bot: true, stats: { apm: 400 } }]).map((a) => [a.id, a.player])).toEqual([['apm', 1]]);
  });

  it('honour a comeback: won from far behind, once past the opening', () => {
    const army = (f: (t: number) => number) => (t: number): [number, number, number] => [0, 0, f(t)];
    const behind = (t: number) => (t < 400 ? 1500 : 12_000);
    const got = best([
      { placement: 1, at: army(behind) },
      { placement: 2, fell: 550, at: army((t) => (t < 400 ? 5000 + t : 6000)) },
    ]);
    expect(got[0]).toEqual({ id: 'comeback', player: 0, title: 'Comeback', why: 'won from $1,500 against $5,390' });
    // Not far enough behind; only in the opening; nobody had a real army.
    expect(best([{ placement: 1, at: army(() => 2500) }, { placement: 2, fell: 550, at: army(() => 5000) }])).toEqual([]);
    expect(best([{ placement: 1, at: army((t) => (t < COMEBACK.fromSec ? 100 : 5000)) }, { placement: 2, fell: 550, at: army(() => 5000) }])).toEqual([]);
    expect(best([{ placement: 1, at: army(() => 10) }, { placement: 2, fell: 550, at: army(() => COMEBACK.minRival - 1) }])).toEqual([]);
  });

  it('do not measure a comeback against the winner’s own team', () => {
    const at = (n: number) => (): [number, number, number] => [0, 0, n];
    expect(
      best([
        { placement: 1, team: 0, at: at(500) },
        { placement: 1, team: 0, at: at(9000) },
        { placement: 3, team: 1, fell: 550, at: at(600) },
      ]),
    ).toEqual([]);
  });
});

describe('drops', () => {
  it('measure the way to the closest rival, never a teammate', () => {
    const drop = (dropX: number, dropY: number) => ({ dropX, dropY });
    const { rows } = rowsOf({
      sec: 600,
      players: [
        { team: 0, placement: 1, stats: drop(10, 10) },
        { team: 0, placement: 3, fell: 300, stats: drop(20, 10) },
        { team: 1, placement: 2, fell: 500, stats: drop(40, 50) },
        { team: 1, placement: 4, fell: 100, stats: drop(-1, -1) },
      ],
    });
    const spots = dropSpots(rows);
    expect(spots.map((s) => s.id)).toEqual([0, 2, 1]);
    expect(spots.map((s) => s.rival)).toEqual([
      { id: 2, dist: 50 },
      { id: 1, dist: 45 },
      { id: 2, dist: 45 },
    ]);
    expect(spots.map((s) => s.stood)).toEqual([true, false, false]);
  });

  it('are as hot as they lasted', () => {
    expect([0, 99, 100, 350, 599, 600].map((s) => heatStep(s, 600, 6))).toEqual([0, 0, 1, 3, 5, 5]);
    expect(heatStep(0, 0, 6)).toBe(5);
  });
});

describe('conquest timelapse', () => {
  const at = (rows: string[]) => Uint8Array.from([...rows.join('')].map((c) => (c === '.' ? 0 : c.charCodeAt(0) - 96)));

  it('knows who holds what, frame by frame and in between', () => {
    const { sum } = makeResults({
      sec: 90,
      td: 680,
      players: [{ placement: 1 }, { placement: 2, fell: 90 }],
      timelapse: framesOf({ sec: 0, rows: ['a...', '...b'] }, { sec: 30, rows: ['aa..', '.bbb'] }, { sec: 90, rows: ['aaaa', '....'] }),
    });
    const c = conquestOf(sum);
    // It opens a moment before touchdown, on an empty map.
    expect(c.sec).toEqual([-5, 0, 30, 90]);
    expect(sharesAt(c, -5)).toEqual([100, 0, 0]);
    expect([...c.frames[2]]).toEqual([1, 1, 0, 0, 0, 2, 2, 2]);
    expect(c.held).toEqual([[8, 0, 0], [6, 1, 1], [3, 2, 3], [4, 4, 0]]);
    expect(sharesAt(c, 0)).toEqual([75, 12.5, 12.5]);
    expect(sharesAt(c, 60)).toEqual([43.75, 37.5, 18.75]);
    expect(sharesAt(c, 90)).toEqual([50, 50, 0]);
    expect(sharesAt(c, 500)).toEqual([50, 50, 0]);
  });

  it('finds the step a moment falls in', () => {
    const c = { sec: [0, 30, 33, 60] };
    expect(momentAt(c, -5)).toEqual({ k: 0, f: 0 });
    expect(momentAt(c, 15)).toEqual({ k: 0, f: 0.5 });
    expect(momentAt(c, 30)).toEqual({ k: 1, f: 0 });
    expect(momentAt(c, 31.5)).toEqual({ k: 1, f: 0.5 });
    expect(momentAt(c, 60)).toEqual({ k: 3, f: 0 });
    expect(momentAt({ sec: [] }, 10)).toEqual({ k: 0, f: 0 });
  });

  it('spreads new land out from the old', () => {
    const from = at(['........', 'aa......', '........']);
    const to = at(['aaaaaaa.', 'aaaaaaa.', 'aaaaaaa.']);
    const o = flipOrder(from, to, 8, 3);
    // The middle row, left to right: old land, then later and later; the last column is not taken.
    const row = [...o.slice(8, 16)];
    expect(row.slice(0, 2)).toEqual([0, 0]);
    for (let x = 3; x < 7; x++) expect(row[x]).toBeGreaterThan(row[x - 1]);
    expect(row[7]).toBe(0);
    for (let i = 0; i < from.length; i++) expect(o[i] > 0).toBe(from[i] !== to[i]);
  });

  it('opens a landing up from its middle, and crumbles a fallen base from its edge', () => {
    const none = new Uint8Array(81);
    const base = at(['.........', '.aaaaaaa.', '.aaaaaaa.', '.aaaaaaa.', '.aaaaaaa.', '.aaaaaaa.', '.aaaaaaa.', '.aaaaaaa.', '.........']);
    const up = flipOrder(none, base, 9, 9);
    const down = flipOrder(base, none, 9, 9);
    const mid = 4 * 9 + 4;
    const rim = 4 * 9 + 1;
    expect(up[mid]).toBeLessThan(up[rim]);
    expect(Math.min(...up.filter((v) => v > 0))).toBe(up[mid]);
    expect(down[mid]).toBeGreaterThan(down[rim]);
    expect(Math.max(...down)).toBe(down[mid]);
  });

  it('gives every changing cell a time within the step, on any map', () => {
    let s = 5;
    const rnd = (n: number) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let round = 0; round < 40; round++) {
      const w = 1 + rnd(14);
      const h = 1 + rnd(14);
      const make = () => Uint8Array.from({ length: w * h }, () => (rnd(3) ? 0 : 1 + rnd(3)));
      const from = make();
      const to = make();
      const o = flipOrder(from, to, w, h);
      for (let i = 0; i < w * h; i++) expect(o[i] > 0).toBe(from[i] !== to[i]);
    }
  });

  it('has nothing to show when the match never touched down', () => {
    const c = conquestOf(makeResults({ sec: 0, players: [{ placement: 1 }, { placement: 2 }] }).sum);
    expect(c.frames).toEqual([]);
    expect(sharesAt(c, 0)).toEqual([]);
    expect(basesOf(c, [])).toEqual([]);
  });

  it('keeps a base on its landing spot, follows a Core that moved, and remembers where one fell', () => {
    const { info, sum } = makeResults({
      sec: 120,
      players: [{ placement: 1, stats: { dropX: 1, dropY: 1 } }, { placement: 2, fell: 90, stats: { dropX: 6, dropY: 1 } }],
      timelapse: framesOf(
        { sec: 0, rows: ['aaa..bbb', 'aaa..bbb', '........', '........'] },
        { sec: 30, rows: ['aaa.....', 'aaa.....', '...bbb..', '...bbb..'] },
        { sec: 90, rows: ['aaaa....', 'aaaa....', '........', '........'] },
      ),
    });
    const b = basesOf(conquestOf(sum), dropSpots(resultRows(sum, info)));
    expect(b[0]).toEqual([]);
    expect(b[1]).toEqual([{ id: 0, x: 1, y: 1, up: true }, { id: 1, x: 6, y: 1, up: true }]);
    expect(b[2][0]).toEqual({ id: 0, x: 1, y: 1, up: true });
    expect(b[2][1]).toEqual({ id: 1, x: 4, y: 2, up: true });
    expect(b[3][1]).toEqual({ id: 1, x: 4, y: 2, up: false });
  });

  it('works each step out once', () => {
    const { sum } = makeResults({ sec: 30, players: [{ placement: 1 }, { placement: 2 }], timelapse: framesOf({ sec: 0, rows: ['a.'] }, { sec: 30, rows: ['aa'] }) });
    const c = conquestOf(sum);
    expect(orderOf(c, 1)).toBe(orderOf(c, 1));
    expect(orderOf(c, 2)).toBeNull();
  });

  it('plays for a few seconds, a little longer for long matches', () => {
    const lasting = (sec: number) => playSeconds({ sec: [0, sec] });
    expect(lasting(180)).toBe(6.5);
    expect(lasting(600)).toBe(10);
    expect(lasting(3600)).toBe(16);
    expect(playSeconds({ sec: [0] })).toBe(0);
    expect(playSeconds({ sec: [] })).toBe(0);
  });
});
