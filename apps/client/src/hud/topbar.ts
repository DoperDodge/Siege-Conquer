// Top bar (§18.5): match clock, phase label (GRACE m:ss → WEAPONS FREE), players alive, online round trip
// (or LINK LOST while reconnecting, §22.4/§22.6), Locator
// countdown and the own superweapon timer (§18.2 timers row, own only: the view never carries enemy
// superweapon state, §21.5). Local skirmish adds PAUSED / speed, plus small pause and 1×/2×/4× buttons
// (Pause / Speed intents) and a MENU button (Menu intent) — desktop/tablet at the top-right of the game
// view, phone left of the minimap (MENU is top-left there, §18.4).
import type { Phase } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import type { HudCtx } from './context';
import type { ControlRects, DesktopLayout } from './layout';
import { aliveCount, fmtClock, secondsUntil } from './model';
import { INK, STYLE } from './panel';
import { PixelText, type TextSegment } from './text';
import { hudIcon } from './textures';
import { PanelBox, type Button } from './widgets';
import type { Container } from 'pixi.js';

const PHASES: Phase[] = ['drop', 'landing', 'grace', 'live', 'ended'];

/** Top-bar text as coloured segments; rebuilt only when one of its numbers changes. */
export class TopText {
  readonly text: PixelText;
  private readonly vals = new Float64Array(11).fill(NaN);
  private readonly next = new Float64Array(11);
  private readonly segs: TextSegment[] = [];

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
    let changed = false;
    for (let i = 0; i < next.length; i++) {
      if (this.vals[i] !== next[i]) {
        this.vals[i] = next[i];
        changed = true;
      }
    }
    if (!changed) return false;
    const segs = this.segs;
    segs.length = 0;
    segs.push({ text: fmtClock(v.matchSec), color: INK.white });
    switch (v.phase) {
      case 'grace':
        segs.push({ text: `  GRACE ${fmtClock(Math.max(0, grace))}`, color: INK.accent });
        break;
      case 'live':
        segs.push({ text: '  WEAPONS FREE', color: INK.bad });
        break;
      case 'drop':
      case 'landing':
        segs.push({ text: `  ${v.phase.toUpperCase()}`, color: INK.info });
        break;
      case 'ended':
        segs.push({ text: '  MATCH OVER', color: INK.white });
        break;
    }
    segs.push({ text: `${this.lines === 3 ? '\n' : '  '}${aliveCount(v.players)} ALIVE`, color: INK.text });
    if (local && st.paused) segs.push({ text: '  PAUSED', color: INK.warn });
    else if (local && st.speed > 1) segs.push({ text: `  ${st.speed}\u00d7`, color: INK.warn });
    if (net && net.link !== 'online') segs.push({ text: '  LINK LOST', color: INK.bad });
    else if (net && net.rtt > 0) segs.push({ text: `  ${next[9]}MS`, color: net.rtt < 120 ? INK.good : net.rtt < 250 ? INK.warn : INK.bad });
    // Timers: same line on desktop, a second line on phones (the top row is shared with RELIC).
    let sep = this.lines > 1 ? '\n' : '  ';
    if (loc >= 0) {
      segs.push({ text: `${sep}LOC ${fmtClock(loc)}`, color: INK.info });
      sep = '  ';
    }
    if (sw >= 0) segs.push({ text: sw > 0 ? `${sep}SW ${fmtClock(sw)}` : `${sep}SW READY`, color: sw > 0 ? INK.warn : INK.bad });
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
