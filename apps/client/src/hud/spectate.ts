// The HUD while you are out and watch the match go on (§13.10, D-CLIENT-38). A spectator is here for the fight, so it is
// small: whose view this is and whether it is live, who else there is to watch, the clock, the map, and how the player
// they watch is doing.
//
//   PC, iPad   down the right side: the map, money / supply / power, the list of players (keys 1 to 0)
//   phones     the match's top row, the map and the numbers; the list opens from the name
//   all        the bar at the bottom: ◄ (Q), whose view this is, ► (E), FOLLOW (F), MAP (M)
//              during an Afterlife Vote (docs/IDEAS.md #2) a row for it: the zones X, Y and Z, whose names are their keys
//
// Places: layout.ts spectateLayout. The feeds, the banner, the status strip and the Exile's arrow are the match's own.
import { TICK_RATE } from '@fallpoint/shared';
import { P, paletteRGB } from '@fallpoint/shared/data/palette';
import type { SpectateView, ViewSnapshot } from '@fallpoint/shared/net/index';
import { Container, Graphics, Sprite } from 'pixi.js';
import { ZONE_NAMES } from '../game/br';
import { firstFit } from './actions';
import type { HudCtx } from './context';
import { phoneClockRect, type Rect, type SpectateLayout } from './layout';
import { fmtClock, fmtInt, fmtRate, powerModel, powerSegments, secondsUntil, type PowerModel } from './model';
import { INK, STYLE } from './panel';
import { Radar } from './radar';
import { Region, Z_PANEL, Z_POPUP, Z_POPUP_BUTTON, type TooltipSpec } from './regions';
import { FONT_METRICS, PixelText, fitWidth, textWidth } from './text';
import { hudIcon } from './textures';
import { ClockControls, TopText } from './topbar';
import { PanelBox, type Button } from './widgets';

/** Panel padding left and right of its text. */
const PAD = 4;
/** Power bar segments: 3 px and a gap, after the label. */
const SEG = 4;
const SEG_X = 19;

const CAP = FONT_METRICS.body.capH;
/** Lowest row of the phone's list: rows shrink to this before a player is left out. */
const ROW_MIN_H = 19;

/** "LIVE", or how far behind the match a player is shown. */
function lag(behind: number): string {
  return behind > 0 ? `${fmtClock(behind / TICK_RATE)} BEHIND` : 'LIVE';
}

/** Money, supply and power of whoever you watch, one short line each. */
class WatchStats {
  private readonly bg: PanelBox;
  private readonly cash = new PixelText({ color: INK.accent });
  private readonly rate = new PixelText({ align: 'right' });
  private readonly supply = new PixelText();
  private readonly tier = new PixelText({ align: 'right' });
  private readonly pwr = new PixelText({ color: INK.dim });
  private readonly bar = new Graphics();
  private readonly pm: PowerModel = { gen: 0, demand: 0, state: 'ok', satisfaction: 1000 };
  private r: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private seen: ViewSnapshot | null = null;
  private flash = false;

  constructor(
    private readonly ctx: HudCtx,
    parent: Container,
  ) {
    this.bg = new PanelBox(ctx.regions, 'watch-stats', STYLE.panel, Z_PANEL, { tooltip: () => this.tooltip() });
    this.pwr.setText('PWR');
    parent.addChild(this.bg.view, this.cash, this.rate, this.supply, this.tier, this.pwr, this.bar);
  }

  layout(r: Rect): void {
    this.r = r;
    this.bg.set(r);
    const x = r.x + PAD;
    const right = r.x + r.w - PAD;
    this.cash.position.set(x, r.y + 4);
    this.rate.position.set(right, r.y + 4);
    this.supply.position.set(x, r.y + 13);
    this.tier.position.set(right, r.y + 13);
    this.pwr.position.set(x, r.y + 22);
    this.seen = null;
  }

  private tooltip(): TooltipSpec | null {
    const you = this.ctx.client.view?.you;
    if (!you) return null;
    return {
      title: this.ctx.nameOf(you.pid),
      lines: [
        { text: `Supply ${you.supply.used} of ${you.supply.cap}` },
        { text: `Power ${fmtInt(you.power.gen)} made, ${fmtInt(you.power.demand)} needed` },
        { text: !you.alive ? 'Out of the match' : you.exile ? 'In Exile: the Core is gone' : `Core tier ${you.coreTier}` },
      ],
    };
  }

  update(now: number): void {
    const v = this.ctx.client.view!;
    const { you } = v;
    const iw = this.r.w - 2 * PAD;
    const n = Math.max(1, Math.floor((iw - SEG_X + 1) / SEG));
    const { state } = powerModel(you.power, n, this.pm);
    const flash = state === 'critical' && !this.ctx.st.settings.reduceFlashing && (Math.floor(now / 300) & 1) === 1;
    if (v === this.seen && flash === this.flash) return;
    this.seen = v;
    this.flash = flash;
    this.cash.setText(`$${fmtInt(Math.floor(you.cash / 1000))}`);
    const rate = fmtRate(you.cashRate);
    this.rate.setText(this.cash.textW + 6 + textWidth(rate) <= iw ? rate : '', you.cashRate < 0 ? INK.bad : you.cashRate > 0 ? INK.good : INK.dim);
    this.tier.setText(!you.alive ? 'OUT' : you.exile ? 'EXILE' : `T${you.coreTier}`, !you.alive || you.exile ? INK.bad : INK.white);
    const { used, cap } = you.supply;
    this.supply.setText(firstFit([`SUPPLY ${used}/${cap}`, `SUP ${used}/${cap}`, `${used}/${cap}`], iw - this.tier.textW - 6), used >= cap ? INK.warn : INK.text);
    const lit = powerSegments(you.power, n);
    const color = state === 'ok' ? P.brightGreen : state === 'low' ? P.yellow : flash ? P.bloodDark : P.brightRed;
    const g = this.bar;
    g.clear();
    for (let i = 0; i < n; i++) g.rect(this.r.x + PAD + SEG_X + i * SEG, this.r.y + 23, SEG - 1, 5).fill(paletteRGB(i < lit ? color : P.slate));
  }
}

interface Row {
  button: Button;
  key: PixelText;
  name: PixelText;
  tag: PixelText;
  pid: number;
}

/** The players you may watch, the one on screen lit. Always there on PC and iPad; a phone opens it over the map. */
class WatchList {
  private readonly view = new Container();
  private readonly bg: PanelBox;
  private readonly scrim: Region;
  private readonly rows: Row[] = [];
  private readonly swatches = new Graphics();
  private readonly texts = new Container();
  private l: SpectateLayout | null = null;
  private options: SpectateView['options'] = [];
  private lit = -1;
  private key = '';
  /** On screen now. */
  open = false;

  constructor(
    private readonly ctx: HudCtx,
    phone: boolean,
  ) {
    this.view.eventMode = 'none';
    // A tap outside closes the phone's list.
    this.scrim = ctx.regions.add(new Region('watch-scrim', { tap: () => this.toggle(false) }));
    this.scrim.z = Z_POPUP - 1;
    this.bg = new PanelBox(ctx.regions, 'watch-list', STYLE.panel, Z_POPUP);
    this.view.addChild(this.bg.view, this.texts);
    (phone ? ctx.layers.popup : ctx.layers.base).addChild(this.view);
  }

  layout(l: SpectateLayout): void {
    this.l = l;
    this.key = '';
    if (!l.phone) this.open = true;
    this.draw();
  }

  /** Open or close the phone's list. */
  toggle(on = !this.open): void {
    if (!this.l?.phone || on === this.open) return;
    this.open = on;
    this.draw();
  }

  show(options: SpectateView['options'], lit: number): void {
    this.options = options;
    this.lit = lit;
    this.draw();
  }

  /** The players on the list now, top to bottom (tests). */
  get listed(): number[] {
    return this.open ? this.rows.filter((r) => r.pid >= 0).map((r) => r.pid) : [];
  }

  private row(i: number): Row {
    const { ctx } = this;
    while (this.rows.length <= i) {
      const k = this.rows.length;
      const row: Row = {
        pid: -1,
        button: ctx.button(this.view, {
          name: `watch-${k}`,
          z: Z_POPUP_BUTTON,
          tap: () => {
            if (row.pid >= 0) ctx.emit({ t: 'Spectate', player: row.pid });
            this.toggle(false);
          },
          tooltip: () => {
            const o = this.options.find((p) => p.player === row.pid);
            return o ? { title: ctx.nameOf(row.pid), lines: [{ text: o.behind > 0 ? `Shown ${fmtClock(o.behind / TICK_RATE)} behind the match` : 'Shown live' }] } : null;
          },
        }),
        key: new PixelText({ color: INK.accent }),
        name: new PixelText(),
        tag: new PixelText({ color: INK.good, align: 'right' }),
      };
      this.rows.push(row);
      this.texts.addChild(row.key, row.name, row.tag);
    }
    return this.rows[i];
  }

  private draw(): void {
    const { l, options, lit } = this;
    if (!l) return;
    const on = this.open && options.length > 0;
    const key = `${on}|${lit}|${options.map((o) => `${o.player}:${o.behind}`).join(',')}`;
    if (key === this.key) return;
    this.key = key;
    this.view.visible = on;
    const { full } = l.canvas;
    this.scrim.set(full.x, full.y, full.w, full.h, on && l.phone);
    // As many as fit, in two columns on a phone if one isn't enough, around the one on screen.
    const a = l.list;
    const pad = l.phone ? 3 : 0;
    const gap = l.phone ? 2 : 1;
    const half = Math.floor((a.h - 2 * pad + gap) / Math.max(1, Math.ceil(options.length / 2))) - gap;
    const rowH = l.phone ? Math.max(ROW_MIN_H, Math.min(l.rowH, half)) : l.rowH;
    const pitch = rowH + gap;
    const high = Math.max(1, Math.floor((a.h - 2 * pad + gap) / pitch));
    const cols = l.phone && options.length > high ? 2 : 1;
    const n = on ? Math.min(options.length, high * cols) : 0;
    const per = Math.ceil(n / cols);
    const from = Math.max(0, Math.min(options.length - n, options.findIndex((o) => o.player === lit) - (n >> 1)));
    const w = l.phone && cols === 1 ? Math.min(a.w, 160) : a.w;
    const h = 2 * pad + per * pitch - gap;
    // A phone's list goes up from over the bar, centred on the name.
    const x = l.phone ? Math.max(a.x, Math.min(a.x + a.w - w, l.name.x + ((l.name.w - w) >> 1))) : a.x;
    const y = l.phone ? a.y + a.h - h : a.y;
    this.bg.set(on && l.phone ? { x, y, w, h } : null);
    const cw = Math.floor((w - 2 * pad - (cols - 1) * gap) / cols);
    const mixed = options.some((o) => o.behind > 0);
    const sw = l.touch ? 8 : 5;
    const g = this.swatches;
    g.clear();
    for (let i = 0; i < Math.max(n, this.rows.length); i++) {
      const r = this.row(i);
      const o = i < n ? options[from + i] : null;
      r.pid = o ? o.player : -1;
      r.button.setVisible(!!o);
      r.key.visible = r.name.visible = r.tag.visible = !!o;
      if (!o) continue;
      const rx = x + pad + Math.floor(i / per) * (cw + gap);
      const ry = y + pad + (i % per) * pitch;
      const ty = ry + ((rowH - CAP) >> 1);
      r.button.setRect({ x: rx, y: ry, w: cw, h: rowH });
      r.button.active = o.player === lit;
      // Keys 1 to 0, in the order of the list.
      const digit = l.touch || from + i > 9 ? '' : String((from + i + 1) % 10);
      r.key.setText(digit);
      r.key.position.set(rx + PAD, ty);
      const sx = rx + PAD + (l.touch ? 2 : 9);
      g.rect(sx, ry + ((rowH - sw) >> 1), sw, sw).fill(paletteRGB(this.ctx.rampOf(o.player).indices[2]));
      // With a delay on the others, whoever took you out is the one you see live.
      r.tag.setText(mixed && o.behind === 0 ? 'LIVE' : '');
      r.tag.position.set(rx + cw - PAD, ty);
      const nx = sx + sw + (l.touch ? 5 : 4);
      r.name.setText(fitWidth(this.ctx.nameOf(o.player), rx + cw - PAD - nx - (r.tag.text ? r.tag.textW + 6 : 0)), this.ctx.teamInk(o.player));
      r.name.position.set(nx, ty);
    }
    // Over the row buttons, which were added after them.
    this.view.addChild(this.swatches, this.texts);
  }
}

/** The vote's last seconds, in the warning colour. */
const HURRY_SEC = 10;

/** The Afterlife Vote (D-CLIENT-47): where the next cache lands, a button for each zone, how it stands and what is left. */
class VoteRow {
  private readonly view = new Container();
  private readonly bg: PanelBox;
  private readonly title = new PixelText({ color: INK.accent });
  private readonly left = new PixelText();
  private readonly zones: Button[];
  private l: SpectateLayout['vote'] = null;
  private seen: ViewSnapshot | null = null;

  constructor(
    private readonly ctx: HudCtx,
    parent: Container,
    touch: boolean,
  ) {
    this.view.eventMode = 'none';
    parent.addChild(this.view);
    this.bg = new PanelBox(ctx.regions, 'vote', STYLE.panel, Z_PANEL, {
      tooltip: () => ({ title: 'AFTERLIFE VOTE', lines: [{ text: 'You are out, but not without a say: the next Orbital Cache lands in the zone with the most votes.' }] }),
    });
    this.title.setText('NEXT CACHE');
    this.view.addChild(this.bg.view, this.title, this.left);
    this.zones = [...ZONE_NAMES].map((name, zone) =>
      ctx.button(this.view, {
        name: `vote-${zone}`,
        label: name,
        font: 'header',
        tap: () => ctx.emit({ t: 'Vote', zone }),
        tooltip: () => (this.mine === zone ? { title: `YOUR VOTE: ZONE ${name}`, lines: [{ text: touch ? 'Again: have a look at it' : `Again (${name}): have a look at it` }] } : { title: `VOTE FOR ZONE ${name}${touch ? '' : ` (${name})`}` }),
      }),
    );
  }

  private get mine(): number {
    return this.ctx.client.view?.you.vote?.mine ?? -1;
  }

  layout(l: SpectateLayout['vote']): void {
    this.l = l;
    this.seen = null;
    if (!l) return;
    const { title } = l;
    const y = title.y + ((title.h - 17) >> 1);
    this.title.position.set(title.x + PAD, y);
    this.left.position.set(title.x + PAD, y + 10);
    this.zones.forEach((b, i) => b.setRect(l.zones[i]));
  }

  /** `covered`: the phone's list lies over it. */
  update(covered: boolean): void {
    const v = this.ctx.client.view!;
    const { vote } = v.you;
    const on = !!this.l && !!vote && !covered;
    this.view.visible = on;
    this.bg.set(on ? this.l!.title : null);
    this.zones.forEach((b, i) => b.setVisible(on && i < vote.zones.length));
    if (!on || v === this.seen) return;
    this.seen = v;
    const sec = secondsUntil(vote.until, v.tick);
    this.left.setText(`VOTE ${fmtClock(sec)}`, sec <= HURRY_SEC ? INK.warn : INK.text);
    vote.zones.forEach((z, i) => {
      this.zones[i].active = i === vote.mine;
      this.zones[i].setBadge(z.votes ? String(z.votes) : '');
    });
  }
}

export class SpectateHud {
  private readonly view = new Container();
  private readonly clockBg: PanelBox;
  private readonly clock: TopText;
  private readonly controls: ClockControls;
  private readonly talk: Button;
  private readonly radar: Radar;
  private readonly stats: WatchStats;
  private readonly vote: VoteRow;
  readonly list: WatchList;
  private readonly prev: Button;
  private readonly next: Button;
  private readonly follow: Button;
  private readonly map: Button;
  private readonly nameBg: PanelBox;
  private readonly name = new PixelText({ font: 'header' });
  private readonly left = new PixelText();
  private readonly right = new PixelText({ color: INK.text, align: 'right' });
  private readonly swatch = new Graphics();
  private readonly more = new Sprite(hudIcon('up'));
  private l: SpectateLayout | null = null;
  private seen: ViewSnapshot | null = null;
  private pick = NaN;

  constructor(
    private readonly ctx: HudCtx,
    /** Built for this kind of screen (a new one is built when that changes). */
    private readonly phone: boolean,
    private readonly touch: boolean,
  ) {
    const v = this.view;
    v.eventMode = 'none';
    ctx.layers.base.addChild(v);
    this.clockBg = new PanelBox(ctx.regions, 'clock', STYLE.panel);
    this.clock = new TopText(ctx, { shadow: phone, align: 'left' });
    v.addChild(this.clockBg.view, this.clock.text);
    this.controls = new ClockControls(ctx, v, true);
    this.talk = ctx.button(v, {
      name: 'chat',
      label: 'CHAT',
      tap: () => ctx.emit({ t: 'OpenChat', team: !ctx.client.teamOut }),
      tooltip: () => ({ title: 'CHAT (SHIFT+ENTER)', lines: ctx.client.teamOut ? [{ text: 'Those still in the match don\u2019t see it.' }] : [] }),
    });
    let pinging = false;
    this.radar = new Radar(ctx.client, ctx.regions, 'radar', {
      press: (x, y, e) => {
        pinging = e.alt;
        ctx.emit(e.alt ? { t: 'Ping', x, y } : { t: 'PanTo', x, y });
      },
      drag: (x, y) => {
        if (!pinging) ctx.emit({ t: 'PanTo', x, y });
      },
      longPress: (x, y) => ctx.emit({ t: 'Ping', x, y }),
    });
    // Their Comms Array may be down; what they can see is still theirs to show.
    this.radar.forceOnline = true;
    v.addChild(this.radar.view);
    this.stats = new WatchStats(ctx, v);
    this.vote = new VoteRow(ctx, v, touch);
    this.list = new WatchList(ctx, phone);

    // ---- the bar ----
    const big = touch ? 2 : 1;
    const key = (k: string) => (touch ? {} : { hotkey: k });
    const other = (step: 1 | -1) => () => ctx.emit({ t: 'Spectate', step });
    this.prev = ctx.button(v, { name: 'watch-prev', icon: hudIcon('less'), iconScale: big, ...key('Q'), tap: other(-1), tooltip: () => ({ title: 'PREVIOUS PLAYER (Q)' }) });
    this.next = ctx.button(v, { name: 'watch-next', icon: hudIcon('more'), iconScale: big, ...key('E'), tap: other(1), tooltip: () => ({ title: 'NEXT PLAYER (E)' }) });
    this.follow = ctx.button(v, { name: 'watch-follow', label: 'FOLLOW', ...key('F'), tap: () => ctx.emit({ t: 'CameraFollow' }), tooltip: () => ({ title: 'FOLLOW THEIR SHIP (F)' }) });
    this.map = ctx.button(v, { name: 'watch-map', label: 'MAP', ...key('M'), tap: () => ctx.emit({ t: 'ToggleOverlay', overlay: 'tactical' }), tooltip: () => ({ title: 'THE WHOLE MAP (M)' }) });
    this.nameBg = new PanelBox(ctx.regions, 'watching', STYLE.panel, Z_PANEL, {
      tap: () => (phone && !this.next.disabled ? this.list.toggle() : ctx.emit({ t: 'CameraFollow', on: true })),
    });
    v.addChild(this.nameBg.view, this.swatch, this.name, this.left, this.right, this.more);
  }

  /** The phone's list is open, over the feeds. */
  get covers(): boolean {
    return this.phone && this.list.open;
  }

  /** Was it built for this layout's kind of screen? */
  fits(l: SpectateLayout): boolean {
    return l.phone === this.phone && l.touch === this.touch;
  }

  layout(l: SpectateLayout): void {
    this.l = l;
    this.clock.setLines(l.clock.lines);
    this.clock.setMaxWidth(l.clock.w);
    this.clock.text.position.set(l.clock.x, l.clock.y);
    this.clock.text.setAlign(l.clock.align);
    this.placeClock();
    this.controls.layout(l.controls);
    this.talk.setRect(l.talk);
    this.radar.layout(l.minimap, STYLE.frame);
    this.stats.layout(l.stats);
    this.vote.layout(l.vote);
    this.list.layout(l);
    this.prev.setRect(l.prev);
    this.next.setRect(l.next);
    this.follow.setRect(l.follow);
    this.map.setRect(l.map);
    const n = l.name;
    this.nameBg.set(n);
    const y = n.y + ((n.h - 20) >> 1);
    this.name.position.y = y;
    this.left.position.set(n.x + PAD, y + 12);
    this.right.position.set(n.x + n.w - PAD, y + 12);
    this.more.position.set(n.x + n.w - PAD - 9, y);
    this.seen = null;
  }

  private placeClock(): void {
    const { l } = this;
    if (!l) return;
    const { textW, textH } = this.clock.text;
    const { x, y } = l.clock;
    this.clockBg.set(!textW ? null : l.phone ? phoneClockRect({ topText: l.clock }, textW, textH) : { x: x - PAD, y: y - 3, w: textW + 2 * PAD, h: textH + 6 });
  }

  update(now: number): void {
    const { st, client } = this.ctx;
    const v = client.view;
    if (!this.l || !v) return;
    if (this.clock.update()) this.placeClock();
    this.controls.update();
    // Offline there is nobody to talk to.
    this.talk.setVisible(client.transport.kind === 'remote');
    this.radar.update(now);
    this.stats.update(now);
    this.vote.update(this.covers);
    this.follow.active = st.camera.follow;
    this.map.active = st.overlays.tactical;
    const pick = st.spectate?.pick ?? -1;
    if (v === this.seen && pick === this.pick) return;
    this.seen = v;
    this.pick = pick;
    if (v.you.spectate) this.showWatched(v, v.you.spectate, pick);
  }

  /** Whose view this is, whether it is live, and where you came. */
  private showWatched(v: ViewSnapshot, s: SpectateView, pick: number): void {
    const { ctx } = this;
    const l = this.l!;
    const { self, me } = ctx.client;
    const n = s.options.length;
    // On the way to somebody: you asked for them, or your own view is over and theirs isn't here yet.
    const coming = pick >= 0 ? pick : me === self && n > 0 && !s.until ? s.options[0].player : -1;
    const lit = coming >= 0 ? coming : me;
    const own = lit === self;
    this.prev.disabled = this.next.disabled = own ? n === 0 : n < 2;
    this.follow.disabled = own;
    const list = l.phone && !this.next.disabled;
    this.more.visible = list;
    if (!list) this.list.toggle(false);
    const x = l.name.x + PAD;
    const iw = l.name.w - 2 * PAD;
    const placed = `#${s.placement} OF ${v.players.length}`;
    this.swatch.clear();
    if (own) {
      this.name.setText('ELIMINATED', INK.bad);
      this.name.position.x = x;
      const next = n ? `NEXT: ${ctx.nameOf(s.options[0].player)}` : this.wait(v);
      this.left.setText(firstFit([`${placed}  ${next}`, n ? placed : next], iw), INK.text);
      this.right.setText('');
    } else {
      this.name.setText(fitWidth(ctx.nameOf(lit), iw - 10 - (list ? 12 : 0), 'header'), ctx.teamInk(lit));
      this.name.position.x = x + 10;
      this.swatch.rect(x, this.name.position.y + 1, 7, 7).fill(paletteRGB(ctx.rampOf(lit).indices[2]));
      this.left.setText(coming >= 0 ? 'TUNING IN' : lag(s.behind), coming >= 0 ? INK.info : s.behind > 0 ? INK.warn : INK.good);
      this.right.setText(firstFit([`YOU PLACED ${placed}`, `YOU ${placed}`, placed], iw - this.left.textW - 5));
    }
    this.list.show(s.options, lit);
  }

  /** Why there is nobody to watch: right after touchdown the lobby's delay hasn't passed yet, and the others are still to come. */
  private wait(v: ViewSnapshot): string {
    const { spectators, spectatorDelaySec } = this.ctx.client.info!.settings;
    const sec = spectators ? secondsUntil(v.touchdownTick + spectatorDelaySec * TICK_RATE, v.tick) : 0;
    return sec > 0 ? `WATCH IN ${fmtClock(sec)}` : 'NOBODY TO WATCH';
  }

  destroy(): void {
    this.radar.destroy();
  }
}
