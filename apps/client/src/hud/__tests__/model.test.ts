// Pure HUD model (model.ts): cameo state derivation (§18.3), materials strip, power bar, formatting,
// phase label, radar geometry, clock wipe, kill feed, selection ordering, cooldowns.
import { MATERIALS, type MaterialId } from '@fallpoint/shared';
import type { BuildableView, PowerView, QueueView } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import {
  alertHasPos,
  alertText,
  aliveCount,
  cameoModel,
  cooldownFrac,
  fmtAmount,
  fmtClock,
  fmtCredits,
  fmtInt,
  fmtRate,
  fmtShort,
  fitNames,
  killFeedSegments,
  orderSelection,
  phaseLabel,
  powerModel,
  powerSegments,
  radarGeom,
  radarToWorld,
  secondsUntil,
  tabBusy,
  tabItems,
  tickCounter,
  topMaterials,
  wipeCovered,
  wipeStep,
  worldToRadar,
  type SelectionEntry,
} from '../model';
import { FEED_MIN_W } from '../layout';
import { textWidth } from '../text';

function buildable(o: Partial<BuildableView> & { id: string }): BuildableView {
  return { kind: 'unit', tab: 'INF', cat: 'infantry', cost: { cash: 100 }, enabled: true, reason: null, afford: true, hotkey: 'R', queued: 0, progress: 0, ...o } as BuildableView;
}

function queue(o: Partial<QueueView>): QueueView {
  return { cat: 'infantry', paused: false, items: [], producers: [1], primary: 0, maintain: null, ...o } as QueueView;
}

function mats(v: Partial<Record<MaterialId, number>>): Record<MaterialId, number> {
  const out = {} as Record<MaterialId, number>;
  for (const m of MATERIALS) out[m] = v[m] ?? 0;
  return out;
}

const power = (gen: number, demand: number, satisfaction: number): PowerView => ({ gen, demand, stored: 0, cap: 0, satisfaction }) as PowerView;

describe('cameo states (§18.3)', () => {
  it('available', () => {
    const m = cameoModel(buildable({ id: 'rifleman' }), [], null);
    expect(m).toMatchObject({ disabled: false, reason: null, producing: false, count: 0, placing: false, paused: false, hotkey: 'R' });
  });

  it('producing with clock-wipe progress and queued ×N', () => {
    const b = buildable({ id: 'rifleman', queued: 3, progress: 420 });
    const m = cameoModel(b, [queue({ items: [{ def: 'rifleman', count: 3, progress: 420 }] })], null);
    expect(m).toMatchObject({ producing: true, progress: 420, count: 3 });
  });

  it('queued behind another def: count but no wipe', () => {
    const b = buildable({ id: 'rocket_trooper', queued: 2 });
    const m = cameoModel(b, [queue({ items: [{ def: 'rifleman', count: 1, progress: 100 }, { def: 'rocket_trooper', count: 2, progress: 0 }] })], null);
    expect(m).toMatchObject({ producing: false, count: 2 });
  });

  it('on hold when the category queue is paused', () => {
    const b = buildable({ id: 'rifleman', queued: 1, progress: 10 });
    expect(cameoModel(b, [queue({ paused: true, items: [{ def: 'rifleman', count: 1, progress: 10 }] })], null).paused).toBe(true);
    expect(cameoModel(buildable({ id: 'rifleman' }), [queue({ paused: true })], null).paused).toBe(false);
  });

  it('placing highlights the structure being placed', () => {
    const b = buildable({ id: 'barracks', kind: 'structure', tab: 'CMD', cat: null });
    expect(cameoModel(b, [], 'barracks').placing).toBe(true);
    expect(cameoModel(b, [], 'refinery').placing).toBe(false);
  });

  it('disabled carries the reason (tooltip / info card)', () => {
    const m = cameoModel(buildable({ id: 'tank', enabled: false, reason: 'Requires War Factory' }), [], null);
    expect(m).toMatchObject({ disabled: true, reason: 'Requires War Factory' });
  });

  it('reuses the output object (no per-frame allocation)', () => {
    const out = cameoModel(buildable({ id: 'a' }), [], null);
    expect(cameoModel(buildable({ id: 'b', enabled: false, reason: 'x' }), [], null, out)).toBe(out);
    expect(out.disabled).toBe(true);
  });

  it('filters tabs in roster order and flags busy tabs', () => {
    const all = [buildable({ id: 'a', tab: 'INF' }), buildable({ id: 'b', tab: 'VEH' }), buildable({ id: 'c', tab: 'INF', queued: 1 })];
    const out: BuildableView[] = [];
    expect(tabItems(all, 'INF', out).map((b) => b.id)).toEqual(['a', 'c']);
    expect(tabItems(all, 'VEH', out)).toBe(out);
    expect(out.map((b) => b.id)).toEqual(['b']);
    expect(tabBusy(all, 'INF')).toBe(true);
    expect(tabBusy(all, 'VEH')).toBe(false);
  });
});

describe('materials strip', () => {
  it('ranks by stock + flow, keeps MATERIALS order, skips empty', () => {
    const top = topMaterials(mats({ copper: 300_000, iron: 100_000, coal: 80_000, sand: 50_000, titanium: 1_000 }), mats({ titanium: 50_000 }), 4);
    expect(top).toHaveLength(4);
    expect(top).toContain('titanium'); // 1 + 10 s × 50/s outranks sand
    expect(top).not.toContain('sand');
    expect(top.map((m) => MATERIALS.indexOf(m))).toEqual([...top.map((m) => MATERIALS.indexOf(m))].sort((a, b) => a - b));
    expect(topMaterials(mats({}), mats({}), 4)).toEqual([]);
  });
});

describe('power bar (§18.3)', () => {
  it('ok / low (75–99%) / critical (< 75%) with a demand marker', () => {
    const ok = powerModel(power(100_000, 80_000, 1000), 20);
    expect(ok.state).toBe('ok');
    expect(ok.gen).toBe(16); // 100 / 125 × 20
    expect(ok.demand).toBe(13);
    expect(powerModel(power(80_000, 100_000, 800), 20).state).toBe('low');
    expect(powerModel(power(50_000, 100_000, 500), 20).state).toBe('critical');
    expect(powerModel(power(0, 0, 0), 20)).toMatchObject({ state: 'ok', gen: 0, demand: 0 });
    // A trickle still lights one segment.
    expect(powerModel(power(10, 100_000, 0), 20).gen).toBe(1);
  });

  it('compact phone bar lights segments by satisfaction', () => {
    expect(powerSegments(power(10, 0, 1000), 8)).toBe(8);
    expect(powerSegments(power(0, 0, 1000), 8)).toBe(0);
    expect(powerSegments(power(50, 100, 500), 8)).toBe(4);
    expect(powerSegments(power(50, 100, 1200), 8)).toBe(8);
  });
});

describe('formatting', () => {
  it('clock, credits, ints, short amounts and rates', () => {
    expect(fmtClock(0)).toBe('0:00');
    expect(fmtClock(462)).toBe('7:42');
    expect(fmtClock(-5)).toBe('-0:05');
    expect(fmtCredits(4350)).toBe('004,350');
    expect(fmtCredits(1234567)).toBe('1,234,567');
    expect(fmtInt(4350)).toBe('4,350');
    expect(fmtInt(-1200)).toBe('-1,200');
    expect(fmtShort(812)).toBe('812');
    expect(fmtShort(1234)).toBe('1.2K');
    expect(fmtShort(12_345)).toBe('12K');
    expect(fmtShort(1e7)).toBe('99K');
    // A faction's −25% (§15) doesn't always make whole items: a price has one decimal at most.
    expect([40, 4.5, 26.25, 1500].map(fmtAmount)).toEqual(['40', '4.5', '26.3', '1500']);
    expect(fmtRate(42_000)).toBe('+42/s');
    expect(fmtRate(-400)).toBe('-0.4/s');
    expect(fmtRate(0)).toBe('0/s');
    expect(fmtRate(5_200)).toBe('+5.2/s');
  });

  it('phase label: GRACE m:ss → WEAPONS FREE', () => {
    expect(phaseLabel({ phase: 'grace', tick: 0, graceEndTick: 20 * 192 }, 20)).toBe('GRACE 3:12');
    expect(phaseLabel({ phase: 'grace', tick: 20 * 192 - 1, graceEndTick: 20 * 192 }, 20)).toBe('GRACE 0:01');
    expect(phaseLabel({ phase: 'live', tick: 0, graceEndTick: 0 })).toBe('WEAPONS FREE');
    expect(phaseLabel({ phase: 'ended', tick: 0, graceEndTick: 0 })).toBe('MATCH OVER');
  });

  it('alerts: labels and jump targets', () => {
    expect(alertText('base_attack')).toBe('BASE UNDER ATTACK');
    expect(alertText('located')).toBe('ENEMY LOCATED');
    expect(alertText('placement:blocked_by_unit')).toBe("CAN'T BUILD: BLOCKED BY UNIT");
    expect(alertText('weird_kind')).toBe('WEIRD KIND');
    expect(alertHasPos({ x: 0, y: 0 })).toBe(false);
    expect(alertHasPos({ x: 256, y: 0 })).toBe(true);
  });

  it('timers and counters', () => {
    expect(aliveCount([{ id: 0, alive: true, placement: 0, connected: true, wanted: false }, { id: 1, alive: false, placement: 2, connected: true, wanted: false }])).toBe(1);
    expect(secondsUntil(-1, 100)).toBe(-1);
    expect(secondsUntil(100, 100, 20)).toBe(0);
    expect(secondsUntil(141, 100, 20)).toBe(3);
    expect(cooldownFrac(0, 100)).toBe(0);
    expect(cooldownFrac(25, 100)).toBe(0.25);
    expect(cooldownFrac(500, 100)).toBe(1);
    expect(tickCounter(100, 100, 16)).toBe(100);
    const next = tickCounter(0, 1000, 33);
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(1000);
    expect(tickCounter(999, 1000, 33)).toBe(1000);
  });
});

describe('radar geometry (integer scaling, §19.1 rule 5)', () => {
  it('scales small maps up by whole multiples and samples big ones to fill the box', () => {
    const small = radarGeom(64, 64, 120, 109);
    expect(small).toMatchObject({ k: 1, m: 1, tw: 64, th: 64, w: 64, h: 64 });
    const tiny = radarGeom(48, 32, 120, 109);
    expect(tiny.m).toBe(2);
    expect(tiny.ox).toBe(Math.floor((120 - 96) / 2));
    // One tile per radar px, as many px as the box has.
    for (const size of [110, 128, 160, 192, 256, 320, 768]) {
      const big = radarGeom(size, size, 120, 109);
      expect(big).toMatchObject({ m: 1, tw: 109, th: 109, w: 109, h: 109, ox: 5, oy: 0 });
      expect(big.k).toBeCloseTo(size / 109, 9);
      // The last px still shows a tile of the map.
      expect(Math.floor(108.5 * big.k)).toBeLessThan(size);
    }
    // An oblong map fills the box one way and keeps its shape.
    expect(radarGeom(256, 128, 120, 109)).toMatchObject({ m: 1, tw: 120, th: 60, ox: 0, oy: 24 });
    expect(radarGeom(128, 512, 120, 109)).toMatchObject({ m: 1, tw: 27, th: 109, oy: 0 });
  });

  it('round-trips radar px ↔ world px', () => {
    for (const [mw, mh] of [
      [128, 96],
      [48, 32],
      [256, 256],
    ]) {
      const g = radarGeom(mw, mh, 120, 109);
      for (const [wx, wy] of [
        [0, 0],
        [Math.floor(mw * 0.7) * 16, Math.floor(mh * 0.4) * 16],
        [(mw - 1) * 16, (mh - 1) * 16],
      ]) {
        const r = worldToRadar(g, wx, wy);
        const w = radarToWorld(g, r.x + 0.5, r.y + 0.5, mw, mh);
        expect(Math.abs(w.x - wx)).toBeLessThanOrEqual(16 * g.k);
        expect(Math.abs(w.y - wy)).toBeLessThanOrEqual(16 * g.k);
      }
      // Clicks outside the image clamp to the map.
      expect(radarToWorld(g, -50, -50, mw, mh)).toEqual({ x: 0, y: 0 });
    }
  });
});

describe('clock wipe', () => {
  it('sweeps clockwise from 12 o’clock', () => {
    expect(wipeCovered(0, 0, 10, 10, 0)).toBe(true);
    expect(wipeCovered(0, 0, 10, 10, 1)).toBe(false);
    // Quarter done: the top-right quadrant is uncovered, the rest still covered.
    expect(wipeCovered(7, 2, 10, 10, 0.25)).toBe(false);
    expect(wipeCovered(7, 7, 10, 10, 0.25)).toBe(true);
    expect(wipeCovered(2, 2, 10, 10, 0.25)).toBe(true);
    expect(wipeStep(0, 32)).toBe(0);
    expect(wipeStep(500, 32)).toBe(16);
    expect(wipeStep(1000, 32)).toBe(32);
    expect(wipeStep(2000, 32)).toBe(32);
  });
});

describe('kill feed lines (§13.10)', () => {
  const name = (p: number) => ['ME', 'FOE'][p] ?? '?';
  const thing = (d: string) => d.toUpperCase();
  it("KILLER → VICTIM'S THING", () => {
    const segs = killFeedSegments({ killer: 0, victim: 1, what: 'rifleman' }, name, thing);
    expect(segs.map((s) => s.text).join('')).toBe("ME \u2192 FOE'S RIFLEMAN");
    expect(segs[0].player).toBe(0);
    expect(segs[2].player).toBe(1);
  });
  it('eliminations with placement and killer', () => {
    const segs = killFeedSegments({ killer: 0, victim: 1, what: 'core', eliminated: true, placement: 2 }, name, thing);
    expect(segs.map((s) => s.text).join('')).toBe('FOE ELIMINATED #2 BY ME');
  });
  it('a narrow feed shortens the names, longest first, and keeps what happened whole', () => {
    const names = ['COMMANDER', 'HALCYON (AI)'];
    const line = (maxChars: number, e = { killer: 1, victim: 0, what: 'core', eliminated: true, placement: 5 }) =>
      fitNames(killFeedSegments(e, (p) => names[p], thing), maxChars)
        .map((s) => s.text)
        .join('');
    const full = 'COMMANDER ELIMINATED #5 BY HALCYON (AI)';
    expect(line(full.length)).toBe(full);
    // No dangling bracket: the longer name gives way first.
    expect(line(full.length - 1)).toBe('COMMANDER ELIMINATED #5 BY HALCYON (A.');
    expect(line(full.length - 2)).toBe('COMMANDER ELIMINATED #5 BY HALCYON.');
    for (let n = full.length; n >= 28; n--) {
      const s = line(n);
      expect(s.length).toBeLessThanOrEqual(n);
      expect(s).toMatch(/^\S+ ELIMINATED #5 BY \S+/);
    }
    // Five characters a name is the floor.
    expect(line(5)).toBe('COMM. ELIMINATED #5 BY HALC.');
    // The possessive isn't part of the name, and short names stay.
    expect(line(20, { killer: 1, victim: 0, what: 'rifleman' } as never)).toBe("HALC. \u2192 COMM.'S RIFLEMAN");
    names[0] = 'ME';
    expect(line(20, { killer: 1, victim: 0, what: 'rifleman' } as never)).toBe("HALC. \u2192 ME'S RIFLEMAN");
  });
  it('environment kills have no killer prefix', () => {
    expect(killFeedSegments({ killer: -1, victim: 1, what: 'harvester' }, name, thing).map((s) => s.text).join('')).toBe("FOE'S HARVESTER");
    // Connection changes (§22.4).
    const lost = killFeedSegments({ killer: -1, victim: 1, what: 'presence', presence: 'offline' }, name, thing);
    expect(lost).toEqual([
      { text: 'FOE', player: 1 },
      { text: ' LINK LOST', player: -1 },
    ]);
    expect(killFeedSegments({ killer: -1, victim: 1, what: 'presence', presence: 'caretaker' }, name, thing).map((s) => s.text).join('')).toBe('FOE: CARETAKER AI');
  });
  it('a medal: whose it is and what it is called (D-CLIENT-44)', () => {
    expect(killFeedSegments({ killer: -1, victim: 1, what: 'double_kill', medal: true }, name, thing)).toEqual([
      { text: 'FOE', player: 1 },
      { text: ': DOUBLE KILL', player: -1 },
    ]);
  });
  it('the Afterlife Vote: that it is on, then the zone it chose (D-CLIENT-47)', () => {
    const line = (zone: number, votes: number) => killFeedSegments({ killer: -1, victim: -1, what: 'vote', vote: { zone, votes } }, name, thing);
    expect(line(-1, 0)).toEqual([{ text: 'THE FALLEN VOTE: X, Y OR Z', player: -1 }]);
    expect(line(1, 2)).toEqual([{ text: 'THE FALLEN CHOSE ZONE Y', player: -1 }]);
    expect(line(0, 0)).toEqual([{ text: 'NOBODY VOTED: ZONE X', player: -1 }]);
    // It has no names to shorten: it must fit a phone's line as it is.
    for (const s of [line(-1, 0), line(1, 2), line(0, 0)]) expect(textWidth(s[0].text)).toBeLessThanOrEqual(FEED_MIN_W);
  });
  it('Most Wanted and Exile lines (§13.5, §13.6) read as sentences, not "X → Y\'S THING"', () => {
    const wanted = killFeedSegments({ killer: -1, victim: 1, what: 'most_wanted' }, name, thing);
    expect(wanted).toEqual([
      { text: 'FOE', player: 1 },
      { text: ' IS MOST WANTED', player: -1 },
    ]);
    const exiled = killFeedSegments({ killer: 0, victim: 1, what: 'exile' }, name, thing);
    expect(exiled.map((s) => s.text).join('')).toBe('FOE EXILED BY ME');
    expect(exiled[3].player).toBe(0);
    // No killer (or a self-inflicted fall) names nobody.
    expect(killFeedSegments({ killer: -1, victim: 1, what: 'exile' }, name, thing).map((s) => s.text).join('')).toBe('FOE EXILED');
    expect(killFeedSegments({ killer: 1, victim: 1, what: 'exile' }, name, thing).map((s) => s.text).join('')).toBe('FOE EXILED');
  });
});

describe('selection grouping (§18.7)', () => {
  it('units first, bigger groups first, then def, then id', () => {
    const e = (id: number, def: string, isUnit = true): SelectionEntry => ({ id, def, hp: 1, isUnit });
    const list = [e(9, 'barracks', false), e(5, 'tank'), e(3, 'rifleman'), e(1, 'rifleman'), e(4, 'tank'), e(2, 'rifleman')];
    expect(orderSelection(list).map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 9]);
  });
});
