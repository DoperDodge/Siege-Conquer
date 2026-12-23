// Top bar (§18.5): match clock, phase label (GRACE m:ss → WEAPONS FREE), players alive, online round trip
// (or LINK LOST while reconnecting, §22.4/§22.6), Locator
// countdown and the own superweapon timer (§18.2 timers row, own only: the view never carries enemy
// superweapon state, §21.5). Local skirmish adds PAUSED / speed, plus small pause and 1×/2×/4× buttons
// (Pause / Speed intents) and a MENU button (Menu intent) — desktop/tablet at the top-right of the game
// view, phone left of the minimap (MENU is top-left there, §18.4).
import { TICK_RATE, hasMapDef, mapDef, type Phase } from '@fallpoint/shared';
import type { MatchInfo, ViewSnapshot } from '@fallpoint/shared/net/index';
import { nextCacheLandingTick } from '@fallpoint/shared/sim/royale/caches';
import { exposureAtSec } from '@fallpoint/shared/sim/royale/exposure';
import { P } from '@fallpoint/shared/data/palette';
import { surgeStage } from '../game/br';
import type { HudCtx } from './context';
import type { ControlRects, DesktopLayout } from './layout';
import { aliveCount, fmtClock, secondsUntil } from './model';
import { INK, STYLE } from './panel';
import { PixelText, textWidth, type TextSegment } from './text';
import { hudIcon } from './textures';
import { PanelBox, type Button } from './widgets';
import type { Container } from 'pixi.js';

const PHASES: Phase[] = ['drop', 'landing', 'grace', 'live', 'ended'];

/** A timer of the top bar's timers group; `prio` decides which are left out first when space runs short. */
interface TopTimer {
  text: string;
  color: number;
  prio: number;
}

/** Joined width (HUD px) of the widest line of segments. */
export function segmentsWidth(segs: readonly TextSegment[]): number {
  let w = 0;
  for (const line of segs.map((g) => g.text).join('').split('\n')) w = Math.max(w, textWidth(line));
  return w;
}

/**
 * Join rows of pieces into `out` (two spaces between pieces, a line break between rows; empty rows skipped).
 * Returns the width of the first row.
 */
export function composeRows(rows: readonly (readonly TextSegment[])[], out: TextSegment[]): number {
  out.length = 0;
  let first = -1;
  for (const row of rows) {
    if (!row.length) continue;
    let line = '';
    for (let i = 0; i < row.length; i++) {
      const text = i === 0 ? row[i].text : `  ${row[i].text}`;
      out.push({ text: i === 0 && first >= 0 ? `\n${text}` : text, color: row[i].color });
      line += text;
    }
    if (first < 0) first = textWidth(line);
  }
  return Math.max(0, first);
}

/**
 * Battle-royale countdowns for the top bar (§18.5), seconds (−1 = none): Exposure (0 once it hit, §13.1), the next
 * Orbital Cache landing (an announced wave's own tick, else the lobby's schedule, §13.2; `airborne` once announced), and
 * the Overcharge Surge (docs/IDEAS.md #1): until it starts, or until it ends once it is `surging`.
 */
export function brCountdowns(info: MatchInfo | null, v: ViewSnapshot): { exposure: number; cache: number; airborne: boolean; surge: number; surging: boolean } {
  const out = { exposure: -1, cache: -1, airborne: false, surge: -1, surging: false };
  if (!info || (v.phase !== 'grace' && v.phase !== 'live')) return out;
  const def = hasMapDef(info.mapId) ? mapDef(info.mapId) : null;
  if (info.settings.exposure && def) out.exposure = v.exposure ? 0 : secondsUntil(v.touchdownTick + exposureAtSec(def) * TICK_RATE, v.tick);
  let land = -1;
  for (const p of v.pickups) {
    if (p.kind === 'cache' && p.landTick > v.tick && (land < 0 || p.landTick < land)) land = p.landTick;
  }
  out.airborne = land >= 0;
  if (land < 0 && def) land = nextCacheLandingTick(info.settings, def, v.touchdownTick, v.tick);
  out.cache = land >= 0 ? secondsUntil(land, v.tick) : -1;
  const g = v.you.surge;
  const stage = surgeStage(g, v.tick);
  if (g && stage) {
    out.surging = stage === 'on';
    out.surge = secondsUntil(out.surging ? g.until : g.from, v.tick);
  }
  return out;
}

/** Top-bar text as coloured segments; rebuilt only when one of its numbers changes. */
export class TopText {
  readonly text: PixelText;
  private readonly vals = new Float64Array(20).fill(NaN);
  private readonly next = new Float64Array(20);
  private readonly segs: TextSegment[] = [];
  private readonly timers: TopTimer[] = [];
  private maxW = Infinity;

  /** 1 line (desktop), 2 (phone: timers on the second line) or 3 (portrait phone: players alive on the second too). */
  private lines: 1 | 2 | 3;

  constructor(
    private readonly ctx: HudCtx,
    opts: { shadow: boolean; align: 'left' | 'right'; twoLines?: boolean },
  ) {
    this.text = new PixelText({ color: INK.text, shadow: opts.shadow ? P.ink : null, align: opts.align });
    this.lines = opts.twoLines ? 2 : 1;
  }

  setLines(n: 1 | 2 | 3): void {
    if (n === this.lines) return;
    this.lines = n;
    this.vals.fill(NaN); // rebuild on the next update
  }

  /** Widest the text may get (HUD px): the least important timers are left out beyond it. */
  setMaxWidth(w: number): void {
    if (w === this.maxW) return;
    this.maxW = w;
    this.vals.fill(NaN);
  }

  /** Returns true when the text changed (callers resize their panel). */
  update(): boolean {
    const c = this.ctx.client;
    const v = c.view;
    if (!v) return false;
    const you = v.you;
    const st = this.ctx.st;
    const local = c.transport.kind === 'local';
    const grace = v.phase === 'grace' ? secondsUntil(v.graceEndTick, v.tick) : -1;
    const loc = you.locatorNextTick > 0 ? secondsUntil(you.locatorNextTick, v.tick) : -1;
    const sw = you.superweapon ? secondsUntil(you.superweapon.readyTick, v.tick) : -1;
    const br = brCountdowns(c.info, v);
    const chrono = you.chronoUntil > v.tick ? secondsUntil(you.chronoUntil, v.tick) : -1;
    const nanite = you.naniteUntil > v.tick ? secondsUntil(you.naniteUntil, v.tick) : -1;
    const next = this.next;
    next[0] = v.matchSec;
    next[1] = PHASES.indexOf(v.phase);
    next[2] = grace;
    next[3] = aliveCount(v.players);
    next[4] = v.players.length;
    next[5] = loc;
    next[6] = sw;
    next[7] = local && st.paused ? 1 : 0;
    next[8] = local ? st.speed : 1;
    // Online (§22.6): the round trip in ms (it changes once per 2 s PING at most), and whether the link is up.
    const net = c.status?.net;
    next[9] = net ? Math.round(net.rtt) : -1;
    next[10] = net ? (net.link === 'online' ? 1 : 0) : -1;
    next[11] = br.exposure;
    next[12] = br.cache;
    next[13] = br.airborne ? 1 : 0;
    next[14] = you.locatorPaused ? 1 : 0;
    next[15] = chrono;
    next[16] = nanite;
    next[17] = this.maxW;
    next[18] = br.surge;
    next[19] = br.surging ? 1 : 0;
    let changed = false;
    for (let i = 0; i < next.length; i++) {
      if (this.vals[i] !== next[i]) {
        this.vals[i] = next[i];
        changed = true;
      }
    }
    if (!changed) return false;
    // Pieces (no separators; rows are joined with two spaces): clock + phase, then players alive / pause / link
    // (and the round trip), then timers.
    const head: TextSegment[] = [];
    head.push({ text: fmtClock(v.matchSec), color: INK.white });
    switch (v.phase) {
      case 'grace':
        head.push({ text: `GRACE ${fmtClock(Math.max(0, grace))}`, color: INK.accent });
        break;
      case 'live':
        // §18.5: GRACE → WEAPONS FREE → EXPOSURE IN 12:00 (when the lobby has it on) → EXPOSURE.
        if (br.exposure === 0) head.push({ text: 'EXPOSURE', color: INK.bad });
        else if (br.exposure > 0) head.push({ text: `EXPOSURE IN ${fmtClock(br.exposure)}`, color: br.exposure <= 60 ? INK.bad : INK.warn });
        else head.push({ text: 'WEAPONS FREE', color: INK.bad });
        break;
      case 'drop':
      case 'landing':
        head.push({ text: v.phase.toUpperCase(), color: INK.info });
        break;
      case 'ended':
        head.push({ text: 'MATCH OVER', color: INK.white });
        break;
    }
    const status: TextSegment[] = [{ text: `${aliveCount(v.players)} ALIVE`, color: INK.text }];
    if (local && st.paused) status.push({ text: 'PAUSED', color: INK.warn });
    else if (local && st.speed > 1) status.push({ text: `${st.speed}\u00d7`, color: INK.warn });
    if (net && net.link !== 'online') status.push({ text: 'LINK LOST', color: INK.bad });
    const ms: TextSegment | null = net && net.link === 'online' && net.rtt > 0 ? { text: `${next[9]}MS`, color: net.rtt < 120 ? INK.good : net.rtt < 250 ? INK.warn : INK.bad } : null;
    const timers = this.timers;
    timers.length = 0;
    if (loc >= 0) timers.push({ text: you.locatorPaused ? `LOC HOLD ${fmtClock(loc)}` : `LOC ${fmtClock(loc)}`, color: you.locatorPaused ? INK.warn : INK.info, prio: 4 });
    if (br.cache >= 0) timers.push({ text: `CACHE ${fmtClock(br.cache)}`, color: br.airborne ? INK.accent : INK.dim, prio: br.airborne ? 3 : 1 });
    if (br.surge >= 0) timers.push({ text: `SURGE ${br.surging ? '' : 'IN '}${fmtClock(br.surge)}`, color: INK.surge, prio: 3 });
    if (sw >= 0) timers.push({ text: sw > 0 ? `SW ${fmtClock(sw)}` : 'SW READY', color: sw > 0 ? INK.warn : INK.bad, prio: 5 });
    if (chrono >= 0) timers.push({ text: `CHRONO ${fmtClock(chrono)}`, color: INK.good, prio: 2 });
    if (nanite >= 0) timers.push({ text: `NANITE ${fmtClock(nanite)}`, color: INK.good, prio: 2 });
    // Rows: desktop one; phone landscape [clock, status] / [timers], with the status moving down to the timers'
    // row when the first row would overrun; phone portrait [clock] / [status] / [timers]. Then, until the widest
    // row fits, leave out the round trip and then the least important timers.
    const order = timers.map((_t, i) => i).sort((a, b) => timers[a].prio - timers[b].prio || b - a);
    const dropped = new Set<number>();
    let keep = timers.length;
    let withMs = !!ms;
    let split = this.lines === 3;
    const segs = this.segs;
    for (;;) {
      const t = timers.filter((_t, i) => !dropped.has(i));
      const b = withMs && ms ? [...status, ms] : status;
      const rows = this.lines === 1 ? [[...head, ...b, ...t]] : !split ? [[...head, ...b], t] : this.lines === 3 ? [head, b, t] : [head, [...b, ...t]];
      const first = composeRows(rows, segs);
      if (segmentsWidth(segs) <= this.maxW) break;
      if (this.lines === 2 && !split && first > this.maxW) split = true;
      else if (withMs) withMs = false;
      else if (keep > 0) dropped.add(order[timers.length - keep--]);
      else break;
    }
    return this.text.setSegments(segs, `${this.lines}|${next.join(',')}`);
  }
}

/** Pause + 1×/2×/4× (local skirmish only) and MENU. */
export class ClockControls {
  private readonly pause: Button;
  private readonly speeds: Button[];
  private readonly menu: Button | null;

  constructor(
    private readonly ctx: HudCtx,
    parent: Container,
    withMenu: boolean,
  ) {
    const st = ctx.st;
    this.pause = ctx.button(parent, {
      name: 'pause',
      icon: hudIcon('pause'),
      tap: () => ctx.emit({ t: 'Pause' }),
      tooltip: () => ({ title: st.paused ? 'RESUME' : 'PAUSE', lines: [{ text: 'Offline skirmish only.', color: INK.dim }] }),
    });
    this.speeds = ([1, 2, 4] as const).map((sp) =>
      ctx.button(parent, {
        name: `speed-${sp}`,
        label: `${sp}\u00d7`,
        tap: () => ctx.emit({ t: 'Speed', speed: sp }),
        tooltip: () => ({ title: `GAME SPEED ${sp}\u00d7` }),
      }),
    );
    this.menu = withMenu
      ? ctx.button(parent, { name: 'menu', label: 'MENU', tap: () => ctx.emit({ t: 'Menu' }), tooltip: () => ({ title: 'MENU (F10)' }) })
      : null;
  }

  layout(r: ControlRects): void {
    this.pause.setRect(r.pause);
    this.speeds.forEach((b, i) => b.setRect(r.speeds[i]));
    this.menu?.setRect(r.menu);
  }

  update(): void {
    const st = this.ctx.st;
    const local = this.ctx.client.transport.kind === 'local';
    this.pause.setVisible(local);
    for (const b of this.speeds) b.setVisible(local);
    if (!local) return;
    this.pause.active = st.paused;
    this.pause.setIcon(hudIcon(st.paused ? 'play' : 'pause'));
    this.speeds[0].active = !st.paused && st.speed === 1;
    this.speeds[1].active = !st.paused && st.speed === 2;
    this.speeds[2].active = !st.paused && st.speed === 4;
  }
}

/** Desktop / tablet top bar: an opaque strip sized to its text, top-left of the game view. */
export class TopBar {
  private readonly bg: PanelBox;
  private readonly top: TopText;
  private readonly controls: ClockControls;
  private origin = { x: 2, y: 2, h: 13 };

  constructor(private readonly ctx: HudCtx) {
    const base = ctx.layers.base;
    this.bg = new PanelBox(ctx.regions, 'topbar', STYLE.panel);
    this.top = new TopText(ctx, { shadow: false, align: 'left' });
    base.addChild(this.bg.view, this.top.text);
    this.controls = new ClockControls(ctx, base, true);
  }

  layout(l: DesktopLayout): void {
    this.origin = l.topBar;
    this.top.text.position.set(l.topBar.x + 4, l.topBar.y + 3);
    // The strip (text + 8 px padding) stops 4 px short of the clock controls / MENU at the top-right.
    this.top.setMaxWidth(Math.max(120, l.controls.pause.x - 4 - l.topBar.x - 8));
    this.controls.layout(l.controls);
    this.resize();
  }

  private resize(): void {
    const o = this.origin;
    const w = this.top.text.textW;
    this.bg.set(w > 0 ? { x: o.x, y: o.y, w: w + 8, h: o.h } : null);
  }

  update(): void {
    if (this.top.update()) this.resize();
    this.controls.update();
  }
}
