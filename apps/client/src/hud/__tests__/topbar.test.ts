// Top bar (§18.5): battle-royale countdowns (Exposure, Orbital Caches, surges) and the fit rule that leaves out the least
// important timers when the bar runs out of room (phones).
import '@fallpoint/shared';
import { defaultSettings, type LobbySettings } from '@fallpoint/shared';
import type { MatchInfo, PickupView, PrivateState, ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import type { HudCtx } from '../context';
import { INK } from '../panel';
import { textWidth } from '../text';
import { TopText, brCountdowns, segmentsWidth } from '../topbar';

const TOUCHDOWN = 652;
/** No countdown at all. */
const NONE = { exposure: -1, cache: -1, airborne: false, surge: -1, surging: false };

function info(o: Partial<LobbySettings> = {}): MatchInfo {
  return { mapId: 'scrapyard_bowl', settings: defaultSettings({ mapId: 'scrapyard_bowl', ...o }) } as unknown as MatchInfo;
}

function cache(id: number, landTick: number): PickupView {
  return { id, kind: 'cache', x: 0, y: 0, beacon: true, relic: null, claim: 0, landTick } as unknown as PickupView;
}

function view(tick: number, o: Partial<ViewSnapshot> = {}, you: Partial<PrivateState> = {}): ViewSnapshot {
  return {
    tick, phase: 'live', matchSec: Math.floor(tick / 20), touchdownTick: TOUCHDOWN, graceEndTick: TOUCHDOWN + 600, exposure: false,
    players: [{ id: 0, alive: true, placement: 0, connected: true, wanted: false }],
    pickups: [],
    you: { locatorNextTick: -1, locatorPaused: false, superweapon: null, chronoUntil: 0, naniteUntil: 0, ...you } as unknown as PrivateState,
    ...o,
  } as unknown as ViewSnapshot;
}

describe('battle-royale countdowns (§18.5)', () => {
  it('nothing before touchdown or after the match', () => {
    for (const phase of ['drop', 'landing', 'ended'] as const) {
      expect(brCountdowns(info({ exposure: true }), view(100, { phase }))).toEqual(NONE);
    }
    expect(brCountdowns(null, view(1000))).toEqual(NONE);
  });

  it('Exposure counts down from touchdown to the map’s time (Bowl: 30:00), then reads 0', () => {
    const exp = TOUCHDOWN + 1800 * 20;
    expect(brCountdowns(info({ exposure: true }), view(TOUCHDOWN)).exposure).toBe(1800);
    expect(brCountdowns(info({ exposure: true }), view(exp - 20)).exposure).toBe(1);
    expect(brCountdowns(info({ exposure: true }), view(exp + 5, { exposure: true })).exposure).toBe(0);
    // Off in the lobby: no countdown at all.
    expect(brCountdowns(info({ exposure: false }), view(TOUCHDOWN)).exposure).toBe(-1);
  });

  it('the next cache wave lands at 6:45 after touchdown, then every 4:00 (Bowl, normal)', () => {
    const first = TOUCHDOWN + (360 + 45) * 20;
    expect(brCountdowns(info(), view(TOUCHDOWN))).toEqual({ ...NONE, cache: 405 });
    expect(brCountdowns(info(), view(first + 1)).cache).toBe(240);
    // Announced: the airborne cache's own landing tick wins (and the timer turns bright).
    expect(brCountdowns(info(), view(first - 100, { pickups: [cache(1, first - 30), cache(2, first - 60)] }))).toEqual({ ...NONE, cache: 2, airborne: true });
    // Landed caches don't count.
    expect(brCountdowns(info(), view(first + 1, { pickups: [cache(1, first)] })).airborne).toBe(false);
    expect(brCountdowns(info({ orbitalCaches: 'off' }), view(TOUCHDOWN)).cache).toBe(-1);
  });

  it('an Overcharge Surge counts down to its start, then to its end', () => {
    const from = 20_000;
    const surge = { tx: 10, ty: 47, w: 2, h: 2, from, until: from + 1800 };
    const at = (tick: number) => {
      const { surge: sec, surging } = brCountdowns(info(), view(tick, {}, { surge }));
      return [sec, surging];
    };
    expect([at(from - 600), at(from - 1), at(from), at(from + 1799), at(from + 1800)]).toEqual([[30, false], [1, false], [90, true], [1, true], [-1, false]]);
  });
});

describe('top bar fit', () => {
  function top(v: ViewSnapshot, i: MatchInfo, lines: 1 | 2 = 1) {
    const ctx = {
      client: { view: v, info: i, transport: { kind: 'local' }, status: null },
      st: { paused: false, speed: 1 },
    } as unknown as HudCtx;
    const t = new TopText(ctx, { shadow: false, align: 'left', twoLines: lines === 2 });
    return t;
  }
  const busy = () =>
    view(
      TOUCHDOWN + 20 * 1000,
      {},
      { locatorNextTick: TOUCHDOWN + 20 * 1100, superweapon: { readyTick: TOUCHDOWN + 20 * 1200 } as PrivateState['superweapon'], chronoUntil: TOUCHDOWN + 20 * 1010, naniteUntil: TOUCHDOWN + 20 * 1020 },
    );

  it('shows every timer when there is room, in a fixed order', () => {
    const t = top(busy(), info({ exposure: true }));
    expect(t.update()).toBe(true);
    // 20 652 ticks = 17:12; the next wave after 8 752 + 2·4 800 lands at 23 152 (2:05 away).
    expect(t.text.text).toBe('17:12  EXPOSURE IN 13:20  1 ALIVE  LOC 1:40  CACHE 2:05  SW 3:20  CHRONO 0:10  NANITE 0:20');
    expect(t.update()).toBe(false); // nothing changed
  });

  it('says when a surge starts, and how long it lasts once it has, in the colour of its mark on the map', () => {
    const from = TOUCHDOWN + 20 * 1000;
    const text = (tick: number) => {
      const t = top(view(tick, {}, { surge: { tx: 10, ty: 47, w: 2, h: 2, from, until: from + 1800 } }), info({ orbitalCaches: 'off' }));
      t.update();
      expect(t.text['segs']!.find((s) => s.text.includes('SURGE'))?.color ?? INK.surge).toBe(INK.surge);
      return t.text.text;
    };
    expect(text(from - 24 * 20)).toMatch(/ {2}SURGE IN 0:24$/);
    expect(text(from + 18 * 20)).toMatch(/ {2}SURGE 1:12$/);
    expect(text(from + 1800)).not.toContain('SURGE');
  });

  it('leaves out the least important timers first (cache countdown, Nanite, Chrono, Locator; the superweapon last)', () => {
    const head = '17:12  EXPOSURE IN 13:20  1 ALIVE';
    const t = top(busy(), info({ exposure: true }));
    const fit = (text: string) => {
      t.setMaxWidth(textWidth(text));
      t.update();
      expect(t.text.text).toBe(text);
    };
    fit(`${head}  LOC 1:40  SW 3:20  CHRONO 0:10  NANITE 0:20`);
    fit(`${head}  LOC 1:40  SW 3:20  CHRONO 0:10`);
    fit(`${head}  LOC 1:40  SW 3:20`);
    fit(`${head}  SW 3:20`);
    fit(head);
    // Nothing left to drop: the head line stays whole even when it overflows.
    t.setMaxWidth(10);
    t.update();
    expect(t.text.text).toBe(head);
    expect(segmentsWidth([{ text: head, color: 0 }])).toBe(textWidth(head));
  });

  it('phones: the timers go on a second line, and only that line has to fit', () => {
    const t = top(busy(), info({ exposure: true }), 2);
    t.setMaxWidth(textWidth('17:12  EXPOSURE IN 13:20  1 ALIVE'));
    t.update();
    const [head, timers] = t.text.text.split('\n');
    expect(head).toBe('17:12  EXPOSURE IN 13:20  1 ALIVE');
    expect(textWidth(timers)).toBeLessThanOrEqual(textWidth(head));
    expect(timers.startsWith('LOC 1:40  SW 3:20')).toBe(true);
  });

  it('phones: when the first row would overrun, players alive moves down to the timers', () => {
    const t = top(busy(), info({ exposure: true }), 2);
    const head = '17:12  EXPOSURE IN 13:20';
    t.setMaxWidth(textWidth(head));
    t.update();
    const [l1, l2] = t.text.text.split('\n');
    expect(l1).toBe(head);
    // The second row then has room for the most important timer only (the superweapon).
    expect(l2).toBe('1 ALIVE  SW 3:20');
    expect(textWidth(l2)).toBeLessThanOrEqual(textWidth(head));
  });

  it('Locator on hold reads LOC HOLD', () => {
    const v = busy();
    (v.you as { locatorPaused: boolean }).locatorPaused = true;
    const t = top(v, info());
    t.update();
    expect(t.text.text).toContain('LOC HOLD 1:40');
  });
});
