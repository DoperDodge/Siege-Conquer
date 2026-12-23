// The spectator's HUD (§13.10, D-CLIENT-38): its layout on every screen, what it says and what its buttons do.
import type { SpectateView, ViewSnapshot, WatchOption } from '@fallpoint/shared/net/index';
import type { Container } from 'pixi.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { ZONE_NAMES } from '../../game/br';
import { PHONE_MIN_SHORT } from '../../game/layout';
import type { Layout } from '../../game/settings';
import { FEED_LINE_H, feedAnchors, hudCanvas, overlaps, phoneClockRect, spectateLayout, type Rect, type SpectateLayout } from '../layout';
import { radarToWorld } from '../model';
import type { Region } from '../regions';
import { statusHeight } from '../status';
import { FONT_METRICS, textWidth, type PixelText } from '../text';
import { info, setup } from './helpers';

const inside = (o: Rect, r: Rect) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
const hits = (r: Rect, rs: Rect[]) => rs.some((o) => overlaps(r, o));

/** PC and iPad canvases, then phones between their strips (docs/DECISIONS.md D-CLIENT-37), lying down and upright. */
const WIDE: [string, Layout, number, number][] = [
  ['PC', 'desktop', 640, 360],
  ['PC 4:3', 'desktop', 682, 512],
  ['iPad', 'tablet', 796, 531],
  ['iPad upright', 'tablet', 683, 910],
];
const PHONES: [string, Layout, number, number][] = [
  ['iPhone 13 lying down', 'phone', 450, 197],
  ['iPhone SE lying down', 'phone', 444, 220],
  ['Pixel lying down', 'phone', 570, 270],
  ['iPhone 13', 'phone', 234, 398],
  ['iPhone 13 app', 'phone', 234, 457],
  ['iPhone 13 mini', 'phone', 225, 377],
  ['Galaxy S7', 'phone', 205, 320],
];

/** What is always there, but for the clock controls and CHAT: offline matches have the first, online ones the second. */
const fixed = (l: SpectateLayout): Rect[] => [l.controls.menu, l.minimap, l.stats, l.prev, l.name, l.next, l.follow, l.map];
const voteRow = (l: SpectateLayout): Rect[] => (l.vote ? [l.vote.title, ...l.vote.zones] : []);
const clockAt = (l: SpectateLayout): Rect => {
  const h = (l.clock.lines - 1) * 9 + 7;
  return l.phone ? phoneClockRect({ topText: l.clock }, l.clock.w, h) : { x: l.clock.x - 4, y: l.clock.y - 3, w: l.clock.w + 8, h: h + 6 };
};

function rules(layout: Layout, W: number, H: number, leftHanded = false, vote = false): string[] {
  const l = spectateLayout(hudCanvas(W, H, 1), layout, leftHanded, vote);
  const C: Rect = { x: 0, y: 0, w: W, h: H };
  const clockControls = [l.controls.pause, ...l.controls.speeds];
  const all = [...fixed(l), ...voteRow(l)];
  const bad: string[] = [];
  const rule = (ok: boolean, name: string) => ok || bad.push(name);
  rule([...all, ...clockControls, l.talk, l.list, l.clearArea, l.popupArea].every((r) => inside(C, r) && [r.x, r.y, r.w, r.h].every(Number.isInteger)), 'inside');
  rule(!all.some((r, i) => hits(r, all.slice(i + 1))), 'apart');
  rule(!clockControls.some((r) => hits(r, all)), 'clock controls');
  rule(!hits(l.talk, all), 'chat button');
  const clock = clockAt(l);
  rule(inside(C, clock) && !hits(clock, [...all, ...clockControls, l.talk, l.clearArea]), 'clock');
  rule(l.clock.w >= 60, 'clock width');
  // Previous, name, next: left to right in both hands.
  rule(l.prev.x < l.name.x && l.name.x < l.next.x && l.name.w >= 133 && l.name.h >= 24, 'bar');
  // The list of a full match (11 others). A phone's lies over the vote.
  const rows = l.phone ? 6 * (19 + 2) - 2 + 6 : 11 * (l.rowH + 1) - 1;
  rule(l.list.h >= rows && !hits(l.list, l.phone ? fixed(l) : all), 'list');
  rule(!hits(l.clearArea, all) && Math.min(l.clearArea.w, l.clearArea.h) >= 48, 'clear area');
  // Room for the ship around the camera's point; the banner's two lines keep off it and off the panels.
  const { x, y } = l.focus;
  rule(inside(l.clearArea, { x: x - 20, y: y - 20, w: 40, h: 40 }), 'focus');
  const banner: Rect = { x: l.banner.cx - 60, y: l.banner.y, w: 120, h: 22 };
  rule(!hits(banner, all) && !overlaps(banner, { x: x - 8, y: y - 8, w: 16, h: 16 }), 'banner');
  // Whatever is on screen: the watched player's status strip, the alerts and the feeds keep off each other and the HUD.
  const pitch = l.alerts.itemH + 1;
  for (const n of [0, 1, 2]) {
    for (const alerts of [0, 1, 3]) {
      for (const feed of [0, 1, l.feed.maxLines]) {
        const strip = statusHeight(n);
        const p = feedAnchors(l, { strip, alerts, feed, card: 0 });
        const shown = Math.min(alerts, p.alerts.maxItems);
        const boxes: Rect[] = [];
        if (n) boxes.push({ x: l.status.x, y: l.status.y, w: l.status.w, h: strip });
        if (shown) boxes.push({ x: p.alerts.x, y: p.alerts.y, w: p.alerts.w, h: shown * pitch - 1 });
        if (feed) boxes.push({ x: p.feed.align === 'right' ? p.feed.x - p.feed.w! : p.feed.x, y: p.feed.y, w: p.feed.w!, h: feed * FEED_LINE_H - 2 });
        const chatTop = p.chat.y - (p.chat.maxLines - 1) * FEED_LINE_H;
        boxes.push({ x: p.chat.align === 'right' ? p.chat.x - p.chat.w! : p.chat.x, y: chatTop, w: p.chat.w!, h: p.chat.maxLines * FEED_LINE_H - 2 });
        const at = `${n} rows, ${alerts} alerts, ${feed} feed lines`;
        rule(!overlaps(boxes[boxes.length - 1], banner), `chat over the banner: ${at}`);
        rule(boxes.every((b) => inside(C, b) && !hits(b, [...all, ...clockControls, l.talk])), `messages over the HUD: ${at}`);
        rule(!boxes.some((b, i) => hits(b, boxes.slice(i + 1))), `messages apart: ${at}`);
      }
    }
  }
  return bad;
}

describe('layout', () => {
  for (const [name, layout, W, H] of [...WIDE, ...PHONES]) {
    it(`${name} ${W}×${H}: nothing overlaps, in either hand`, () => {
      expect(rules(layout, W, H)).toEqual([]);
      if (layout === 'phone') expect(rules(layout, W, H, true)).toEqual([]);
    });
    it(`${name} ${W}×${H}: the vote has room too, and only the chat makes way (D-CLIENT-47)`, () => {
      for (const lh of layout === 'phone' ? [false, true] : [false]) {
        expect(rules(layout, W, H, lh, true)).toEqual([]);
        const [a, b] = [false, true].map((vote) => spectateLayout(hudCanvas(W, H, 1), layout, lh, vote));
        expect(a.vote).toBeNull();
        expect({ ...b, vote: null, chat: a.chat, clearArea: a.clearArea }).toEqual(a);
        const { title, zones } = b.vote!;
        // X, Y, Z from left to right in either hand, as big as the bar's buttons, with the title beside them.
        expect(zones).toHaveLength(ZONE_NAMES.length);
        expect(zones.every((z, i) => z.y === title.y && z.h === b.name.h && z.w >= 30 && (!i || z.x > zones[i - 1].x))).toBe(true);
        expect(title.x < zones[0].x).toBe(!lh);
        expect(title.w).toBeGreaterThanOrEqual(textWidth('NEXT CACHE') + 8);
        expect(b.chat.maxLines).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it('every canvas a phone can have', () => {
    const bad: string[] = [];
    const sweep = (w0: number, w1: number, heights: (W: number) => [number, number]) => {
      for (let W = w0; W <= w1; W += 3) {
        const [h0, h1] = heights(W);
        for (let H = Math.ceil(h0); H <= h1; H += 5) for (const vote of [false, true]) for (const r of rules('phone', W, H, false, vote)) bad.push(`${W}x${H}${vote ? ' vote' : ''}: ${r}`);
      }
    };
    sweep(362, 640, (W) => [PHONE_MIN_SHORT, Math.min(290, (W * 9) / 16)]);
    sweep(PHONE_MIN_SHORT, 275, (W) => [Math.max(320, W * 1.45), 580]);
    expect(bad).toEqual([]);
  });

  it('left-handed phones mirror all but the order of previous and next', () => {
    const at = (lh: boolean) => spectateLayout(hudCanvas(450, 197, 1), 'phone', lh);
    const [a, b] = [at(false), at(true)];
    const m = (r: Rect) => ({ ...r, x: 450 - r.x - r.w });
    for (const k of ['minimap', 'stats', 'name', 'follow', 'map', 'talk'] as const) expect(b[k]).toEqual(m(a[k]));
    expect([b.prev, b.next]).toEqual([m(a.next), m(a.prev)]);
    expect(b.clock).toMatchObject({ x: 450 - a.clock.x, align: 'right' });
  });
});

// ------------------------------------------------------------------------------------------ the overlay
const SCREENS = [
  ['desktop', 1920, 1080, 3],
  ['tablet', 2388, 1593, 3],
  ['phone', 2250, 985, 5],
  ['phone', 1170, 1990, 5],
  ['phone', 985, 1600, 5],
] as const;
type Setup = ReturnType<typeof setup>;

const LONG = 'WWWWWWWWWWWWWWWW';
const at = (behind = 0): WatchOption[] => [{ player: 1, behind: 0 }, ...[2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((player) => ({ player, behind }))];

/** A vote that closes at `until`, with this many votes for each zone and yours for `mine`. */
const vote = (until: number, votes: number[], mine = -1) => ({ until, zones: votes.map((n, i) => ({ x: (i + 1) * 40960, y: 81920, votes: n })), mine });

/** A match of twelve; you came last and watch `pid` (0 = your own view still runs on). */
function out(s: Setup, pid: number, o: Partial<SpectateView> = {}, more: (v: ViewSnapshot) => void = () => {}): void {
  if (s.client.info!.players.length < 12) {
    const base = info();
    const names = ['Me', 'Ada', LONG, 'Cy', 'Dee', 'Eli', 'Flo', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kit'];
    s.client.info!.players = names.map((name, id) => ({ ...base.players[id ? 1 : 0], id, name, team: id, color: id }));
  }
  const last = s.client.view!;
  const v = {
    ...last,
    tick: last.tick + 1,
    events: [],
    fog: null,
    phase: 'live',
    players: s.client.info!.players.map((p) => ({ id: p.id, alive: p.id !== 0, placement: p.id === 0 ? 12 : 0, connected: true, wanted: false })),
    you: { ...last.you, pid, alive: pid !== 0, buildable: null, spectate: { placement: 12, behind: 0, until: 0, options: at(2400), ...o } },
  } as unknown as ViewSnapshot;
  more(v);
  s.t.views.emit(v);
  s.frame(0);
}

/** Texts on the HUD and where they are (HUD px). */
function texts(s: Setup): { text: string; r: Rect }[] {
  const g = s.hud.layout!.canvas;
  const list: { text: string; r: Rect }[] = [];
  const walk = (c: Container) => {
    if (!c.visible) return;
    const t = c as PixelText;
    if ('textW' in c && t.text) {
      const b = c.getBounds();
      list.push({ text: t.text, r: { x: (b.x - g.ox) / g.scale, y: (b.y - g.oy) / g.scale, w: b.width / g.scale, h: b.height / g.scale } });
    } else for (const ch of c.children) walk(ch as Container);
  };
  walk(s.hud.root);
  return list;
}
const says = (s: Setup, text: string) => texts(s).some((t) => t.text === text);
const region = (s: Setup, name: string): Region => {
  const r = (s.hud.regions as unknown as { list: Region[] }).list.find((x) => x.name === name);
  if (!r) throw new Error(`no region ${name}`);
  return r;
};
const press = (s: Setup, name: string, o: Record<string, unknown> = {}) => {
  const r = region(s, name);
  expect(r.active, name).toBe(true);
  s.click({ x: r.x, y: r.y, w: r.w, h: r.h }, o);
};
const watched = (s: Setup): SpectateLayout => s.hud.layout as SpectateLayout;

describe('the screen', () => {
  const touch = { pointerType: 'touch' };

  it('takes the place of the match HUD on every device, and gives it back to the finale', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      expect(['desktop', 'tablet', 'phone']).toContain(s.hud.layout!.kind);
      out(s, 0, { until: 100 });
      expect(s.hud.layout!.kind).toBe('spectate');
      expect([s.hud.phone, s.hud.orbit, s.hud.finale]).toEqual([null, null, null]);
      expect(says(s, 'ELIMINATED')).toBe(true);
      // The build panel and the sidebar are gone: under the list there is only the map.
      const l = watched(s);
      const under = l.phone ? l.clearArea : { x: l.list.x, y: l.list.y + 12 * (l.rowH + 1), w: l.list.w, h: 10 };
      const p = s.phys(under);
      expect(s.hud.hitTest(p.x, p.y)).toBe(false);
      s.state.finale = { t0: s.now(), stage: 'cut', won: false, winner: 1, blast: null };
      s.frame();
      expect([s.hud.layout!.kind, s.hud.spectate]).toEqual(['finale', null]);
      s.hud.destroy();
    }
  });

  it('is built again when the kind of screen changes, not for another size', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    out(s, 1);
    const first = s.hud.spectate;
    s.state.screen = { ...s.state.screen, w: 1600, h: 900 };
    s.frame();
    expect(s.hud.spectate).toBe(first);
    s.state.layout = 'tablet';
    s.frame();
    expect(s.hud.spectate).not.toBe(first);
    expect(watched(s).touch).toBe(true);
    s.state.layout = 'phone';
    s.state.screen = { ...s.state.screen, w: 1170, h: 1990 };
    s.state.hudScale = 5;
    s.frame();
    expect(watched(s)).toMatchObject({ phone: true, canvas: { W: 234, H: 398 } });
    s.hud.destroy();
  });

  it('says whose view it is, how far behind it is, and where you came', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    out(s, 0, { until: 100 });
    for (const t of ['ELIMINATED', '#12 OF 12  NEXT: ADA', 'OUT']) expect(says(s, t), t).toBe(true);
    out(s, 1);
    for (const t of ['ADA', 'LIVE', 'YOU PLACED #12 OF 12', 'T1']) expect(says(s, t), t).toBe(true);
    expect(says(s, 'ELIMINATED')).toBe(false);
    out(s, 3, { behind: 2400 });
    for (const t of ['CY', '2:00 BEHIND']) expect(says(s, t), t).toBe(true);
    // Asked for, not here yet: a delayed match may have to catch up first.
    s.state.spectate!.pick = 4;
    s.frame();
    for (const t of ['DEE', 'TUNING IN']) expect(says(s, t), t).toBe(true);
    // Your own view is over and nobody else's is there yet.
    out(s, 0, { options: at(2400).slice(1) });
    s.state.spectate!.pick = -1;
    s.frame();
    expect(says(s, 'TUNING IN')).toBe(true);
    const none = (sinceTouchdown: number) => out(s, 0, { options: [] }, (v) => (v.touchdownTick = v.tick - sinceTouchdown * 20));
    none(120);
    for (const t of ['ELIMINATED', '#12 OF 12  NOBODY TO WATCH']) expect(says(s, t), t).toBe(true);
    for (const n of ['prev', 'next', 'follow'] as const) expect((s.hud.spectate as unknown as Record<string, { disabled: boolean }>)[n].disabled, n).toBe(true);
    // Out within the lobby's delay (2:00) of touchdown: the others are still to come, unless there are no spectators.
    none(94);
    expect(says(s, '#12 OF 12  WATCH IN 0:26')).toBe(true);
    s.client.info!.settings.spectators = false;
    none(94);
    expect(says(s, '#12 OF 12  NOBODY TO WATCH')).toBe(true);
    s.hud.destroy();
  });

  it('shows the money, supply and power of whoever you watch', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    out(s, 1, {}, (v) => {
      v.you = { ...v.you, cash: 12_345_000, cashRate: -120_000, supply: { used: 200, cap: 200 }, coreTier: 3 };
    });
    for (const t of ['$12,345', '-120/s', 'SUPPLY 200/200', 'T3']) expect(says(s, t), t).toBe(true);
    // As far off the panel's lower edge as off its upper one (each edge is 2 px).
    const { stats } = watched(s);
    const rows = texts(s).filter((t) => inside(stats, t.r)).map((t) => t.r.y - stats.y);
    expect(rows).toHaveLength(5);
    expect([Math.min(...rows), stats.h - Math.max(...rows) - FONT_METRICS.body.capH]).toEqual([4, 4]);
    out(s, 1, {}, (v) => {
      v.you = { ...v.you, exile: { untilTick: v.tick + 100, channel: -1 } };
    });
    expect(says(s, 'EXILE')).toBe(true);
    s.hud.destroy();
  });

  it('every text stays on the screen and off its neighbours, with the longest there are', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      for (const [pid, behind, until, ballot] of [[0, 0, 100, false], [1, 0, 0, false], [2, 2400, 0, false], [1, 0, 0, true]] as const) {
        out(s, pid, { behind, until, options: at(2400).map((o) => (o.player === 1 && pid === 0 ? { ...o, player: 2 } : o)) }, (v) => {
          v.matchSec = 3599;
          v.you = { ...v.you, cash: 1_234_567_000, cashRate: 1_234_000, supply: { used: 200, cap: 200 }, coreTier: 3, locatorNextTick: v.tick + 9000 };
          if (ballot) v.you.vote = vote(v.tick + 800, [11, 10, 88], 1);
        });
        const list = texts(s).filter((t) => t.text !== ' ');
        const { W, H } = s.hud.layout!.canvas;
        for (const t of list) expect(inside({ x: 0, y: 0, w: W, h: H }, t.r), `${layout} ${W}x${H} "${t.text}"`).toBe(true);
        for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) expect(overlaps(list[i].r, list[k].r), `${layout} ${W}x${H} "${list[i].text}" / "${list[k].text}"`).toBe(false);
      }
      s.hud.destroy();
    }
  });

  it('goes to the previous and next player, follows, and opens the whole map', () => {
    for (const [layout, w, h, scale] of SCREENS) {
      const s = setup(layout, w, h, 1, scale);
      out(s, 1);
      s.history.length = 0;
      for (const n of ['watch-prev', 'watch-next', 'watch-follow', 'watch-map']) press(s, n);
      expect(s.history).toEqual([{ t: 'Spectate', step: -1 }, { t: 'Spectate', step: 1 }, { t: 'CameraFollow' }, { t: 'ToggleOverlay', overlay: 'tactical' }]);
      s.hud.destroy();
    }
  });

  describe('the Afterlife Vote (docs/IDEAS.md #2, D-CLIENT-47)', () => {
    const names = ['X', 'Y', 'Z'];
    const lit = (s: Setup) => names.map((_, i) => s.hud.ctx.buttons.find((b) => b.region.name === `vote-${i}`)!.active);
    /** What stands in the row, left to right. */
    const row = (s: Setup) => {
      const l = watched(s).vote;
      if (!l) return null;
      const says = (r: Rect) => texts(s).filter((t) => t.text !== ' ' && inside(r, t.r)).map((t) => t.text);
      return [says(l.title), ...l.zones.map(says)];
    };

    it('asks where the next cache is to land, with a button for each zone and its votes, on every device', () => {
      for (const [layout, w, h, scale] of SCREENS) {
        const s = setup(layout, w, h, 1, scale);
        out(s, 1);
        expect(row(s)).toBeNull();
        out(s, 1, {}, (v) => (v.you.vote = vote(v.tick + 640, [0, 0, 0])));
        expect(row(s)).toEqual([['NEXT CACHE', 'VOTE 0:32'], ['X'], ['Y'], ['Z']]);
        expect(lit(s)).toEqual([false, false, false]);
        s.history.length = 0;
        s.t.sent.length = 0;
        for (const i of [0, 1, 2]) press(s, `vote-${i}`, layout === 'desktop' ? {} : touch);
        expect(s.history).toEqual([0, 1, 2].map((zone) => ({ t: 'Vote', zone })));
        expect(s.t.sent.filter((c) => c.t !== 'camera')).toEqual([0, 1, 2].map((zone) => ({ t: 'vote', zone })));
        out(s, 1, {}, (v) => (v.you.vote = vote(v.tick + 100, [0, 12, 1], 1)));
        expect(row(s)).toEqual([['NEXT CACHE', 'VOTE 0:05'], ['X'], ['Y', '12'], ['Z', '1']]);
        expect(lit(s)).toEqual([false, true, false]);
        out(s, 1, {}, (v) => (v.you.vote = null));
        expect(row(s)).toBeNull();
        expect(names.map((_, i) => region(s, `vote-${i}`).active)).toEqual([false, false, false]);
        s.hud.destroy();
      }
    });

    it('while your own view still runs on, too; and only as many zones as there are', () => {
      const s = setup('phone', 1170, 1990, 1, 5);
      out(s, 0, { until: 100 }, (v) => (v.you.vote = vote(v.tick + 640, [0, 1])));
      expect(row(s)).toEqual([['NEXT CACHE', 'VOTE 0:32'], ['X'], ['Y', '1'], []]);
      expect(names.map((_, i) => region(s, `vote-${i}`).active)).toEqual([true, true, false]);
      s.hud.destroy();
    });

    it('those who are still in have no row', () => {
      const s = setup('desktop', 1920, 1080, 1, 3);
      const v = s.client.view!;
      s.t.views.emit({ ...v, tick: v.tick + 1, events: [], fog: null, you: { ...v.you, vote: vote(v.tick + 640, [0, 0, 0]) } } as unknown as ViewSnapshot);
      s.frame(0);
      expect(s.hud.layout!.kind).toBe('desktop');
      expect(says(s, 'NEXT CACHE')).toBe(false);
      s.hud.destroy();
    });

    it('a phone’s list of players lies over it', () => {
      const s = setup('phone', 2250, 985, 1, 5);
      out(s, 1, {}, (v) => (v.you.vote = vote(v.tick + 640, [0, 0, 0])));
      press(s, 'watching', touch);
      s.frame(0);
      expect(says(s, 'NEXT CACHE')).toBe(false);
      expect(region(s, 'vote-0').active).toBe(false);
      press(s, 'watching', touch);
      s.frame(0);
      expect(says(s, 'NEXT CACHE')).toBe(true);
      s.hud.destroy();
    });
  });

  describe('the list of players', () => {
    let s: Setup;
    beforeEach(() => {
      s = setup('desktop', 1920, 1080, 1, 3);
    });

    it('is always there on PC, with the keys 1 to 0 and who is live', () => {
      out(s, 1);
      expect(s.hud.spectate!.list.listed).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      const l = watched(s);
      const rows = texts(s).filter((t) => t.r.x >= l.list.x && t.r.y >= l.list.y);
      expect(rows.map((t) => t.text).filter((t) => /^\d$/.test(t))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
      expect(rows.filter((t) => t.text === 'LIVE')).toHaveLength(1);
      s.history.length = 0;
      press(s, 'watch-3');
      expect(s.history).toEqual([{ t: 'Spectate', player: 4 }]);
      expect(s.t.sent.at(-1)).toEqual({ t: 'spectate', player: 4 });
      // With no delay (only bots left) everyone is live: no need to say so.
      out(s, 1, { options: at(0) });
      expect(texts(s).filter((t) => t.text === 'LIVE' && t.r.x >= l.list.x)).toHaveLength(0);
      // Fewer players: fewer rows, and the map under them.
      out(s, 1, { options: at(0).slice(0, 2) });
      expect(s.hud.spectate!.list.listed).toEqual([1, 2]);
      expect(region(s, 'watch-2').active).toBe(false);
      // The name centres the camera on them.
      s.history.length = 0;
      press(s, 'watching');
      expect(s.history).toEqual([{ t: 'CameraFollow', on: true }]);
      s.hud.destroy();
    });

    it('on a phone opens from the name, over everything, and closes with a pick or a tap beside it', () => {
      for (const [w, h] of [[2250, 985], [1170, 1990], [985, 1600]]) {
        s = setup('phone', w, h, 1, 5);
        out(s, 1);
        const { list } = s.hud.spectate!;
        expect([list.open, list.listed]).toEqual([false, []]);
        press(s, 'watching', touch);
        expect([list.open, list.listed.length]).toEqual([true, 11]);
        const l = watched(s);
        for (let i = 0; i < 11; i++) expect(inside(l.list, region(s, `watch-${i}`)), `row ${i}`).toBe(true);
        s.history.length = 0;
        press(s, 'watch-4', touch);
        expect([list.open, s.history]).toEqual([false, [{ t: 'Spectate', player: 5 }]]);
        press(s, 'watching', touch);
        // Beside it: nothing else hears that tap.
        s.history.length = 0;
        s.click(l.follow, touch);
        expect([list.open, s.history]).toEqual([false, []]);
        // One player: nothing to choose, the name centres the camera.
        out(s, 1, { options: at(0).slice(0, 1) });
        s.history.length = 0;
        press(s, 'watching', touch);
        expect([list.open, s.history]).toEqual([false, [{ t: 'CameraFollow', on: true }]]);
        s.hud.destroy();
      }
    });

    it('keeps the one you watch in sight when there are too many', () => {
      s = setup('phone', 2250, 985, 1, 5);
      out(s, 1);
      const { players } = s.client.info!;
      while (players.length < 24) players.push({ ...players[1], id: players.length, name: `P${players.length}` });
      const many = Array.from({ length: 23 }, (_, i) => ({ player: i + 1, behind: 0 }));
      const { list } = s.hud.spectate!;
      list.toggle(true);
      for (const pid of [1, 12, 23]) {
        out(s, pid, { options: many });
        expect(list.listed).toContain(pid);
        expect(list.listed.length).toBeLessThan(23);
        expect(list.listed).toEqual([...list.listed].sort((a, b) => a - b));
      }
      s.hud.destroy();
    });

    it('closes by itself when there is nobody left to choose from', () => {
      s = setup('phone', 2250, 985, 1, 5);
      out(s, 1);
      const { list } = s.hud.spectate!;
      list.toggle(true);
      out(s, 1, { options: at(0).slice(0, 1) });
      expect([list.open, s.hud.spectate!.covers]).toEqual([false, false]);
      s.hud.destroy();
    });
  });

  it('the phone’s list hides the messages it would cut through', () => {
    const s = setup('phone', 1170, 1990, 1, 5);
    out(s, 1, {}, (v) => {
      v.events = [{ t: 'eliminated', player: 4, by: 5, placement: 11 }, { t: 'chat', from: 3, text: 'gg', team: false }] as unknown as ViewSnapshot['events'];
    });
    s.frame();
    const { common } = s.hud as unknown as { common: { feed: { view: Container }; chat: { view: Container } } };
    const visible = () => [common.feed.view.visible, common.chat.view.visible];
    expect(texts(s).some((t) => t.text.toUpperCase().includes('GG'))).toBe(true);
    expect(visible()).toEqual([true, true]);
    press(s, 'watching', touch);
    expect(visible()).toEqual([false, false]);
    press(s, 'watch-3', touch);
    expect(visible()).toEqual([true, true]);
    s.hud.destroy();
  });

  it('the scoreboard marks you, and says whose numbers it shows', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    out(s, 1);
    s.state.overlays.scoreboard = true;
    out(s, 1, {}, (v) => {
      v.you = { ...v.you, stats: { ...v.you.stats, kills: 7 } };
    });
    const list = texts(s).map((t) => t.text);
    expect(list).toContain('> ME');
    expect(list).toContain('ADA');
    expect(list.filter((t) => t.startsWith('ADA: KILLS 7'))).toHaveLength(1);
    s.hud.destroy();
  });

  it('the radar shows their map without a Comms Array; a press looks there', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    out(s, 1);
    // The map goes on to the right edge: there is no sidebar over it.
    s.state.camera.zoom = 4;
    s.state.camera.x = s.state.camera.y = 32 * 16;
    s.frame();
    const radar = s.hud.spectate!['radar'];
    expect(radar['online']).toBe(true);
    const [, , le, r] = radar['cam'].sides;
    const { mapW, mapH } = s.client.info!;
    const seen = radarToWorld(radar['geom'], r.x + 1, 0, mapW, mapH).x - radarToWorld(radar['geom'], le.x, 0, mapW, mapH).x;
    expect(Math.abs(seen - 1920 / 4)).toBeLessThanOrEqual((4 * 16) / radar['geom'].k);
    s.history.length = 0;
    press(s, 'radar');
    expect(s.history[0].t).toBe('PanTo');
    s.hud.destroy();
  });

  it('has a chat button online, where the clock controls are offline', () => {
    const s = setup('phone', 1170, 1990, 1, 5);
    out(s, 1);
    expect([region(s, 'chat').active, region(s, 'pause').active]).toEqual([false, true]);
    (s.t as { kind: string }).kind = 'remote';
    s.frame();
    expect([region(s, 'chat').active, region(s, 'pause').active]).toEqual([true, false]);
    s.history.length = 0;
    press(s, 'chat', touch);
    // In FFA you are alone in your team: everyone who is out reads it.
    expect(s.history).toEqual([{ t: 'OpenChat', team: false }]);
    s.hud.destroy();
  });
});
