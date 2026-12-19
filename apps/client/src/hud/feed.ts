// Feeds over the game view (§18.5, §13.10):
//  - kill feed (top-right of the game view): state.killFeed lines in team colours, newest first, each
//    shown for FEED_TTL_MS; shadowed text, not a panel, so it never blocks clicks on the world. Connection
//    changes (LINK LOST / RECONNECTED / CARETAKER AI / ABANDONED, §22.4) appear there too;
//  - chat (bottom-left on desktop, under the alerts on phones): the last lines, newest lowest;
//  - centre banners (state.banners: WEAPONS FREE, eliminations, placement...) in the 7×9 header font;
//  - alerts list (state.alerts, newest first): tap / click jumps the camera there (PanTo; Backspace is
//    the keyboard JumpAlert). Fresh alerts flash for a moment (unless Settings.reduceFlashing).
import { P } from '@fallpoint/shared/data/palette';
import { SUB_PER_PX } from '@fallpoint/shared';
import { Container } from 'pixi.js';
import { defName, type HudCtx } from './context';
import type { AlertAnchor, FeedAnchor } from './layout';
import { alertHasPos, alertText, killFeedSegments } from './model';
import { INK } from './panel';
import { PixelText, fitWidth, type TextSegment } from './text';
import type { Button } from './widgets';

export const FEED_TTL_MS = 10_000;
const ALERT_FLASH_MS = 1500;
/** Alerts leave the on-screen list after this long (§18.5). */
export const ALERT_TTL_MS = 30_000;

export class KillFeed {
  readonly view = new Container();
  private readonly lines: PixelText[] = [];
  private anchor: FeedAnchor = { x: 0, y: 0, align: 'right', maxLines: 0 };
  private shownNewest = -1;
  private shownCount = -1;
  private readonly segs: TextSegment[] = [];

  constructor(private readonly ctx: HudCtx) {
    this.view.eventMode = 'none';
    ctx.layers.base.addChild(this.view);
  }

  layout(a: FeedAnchor): void {
    this.anchor = a;
    while (this.lines.length < a.maxLines) {
      const t = new PixelText({ shadow: P.ink });
      this.lines.push(t);
      this.view.addChild(t);
    }
    for (let i = 0; i < this.lines.length; i++) this.lines[i].setAlign(a.align);
    this.shownCount = -1;
  }

  update(now: number): void {
    const feed = this.ctx.st.killFeed;
    const a = this.anchor;
    let count = 0;
    for (let i = feed.length - 1; i >= 0 && count < a.maxLines; i--) if (now - feed[i].time < FEED_TTL_MS) count++;
    const newest = feed.length ? feed[feed.length - 1].time : -1;
    if (count === this.shownCount && newest === this.shownNewest) return;
    this.shownCount = count;
    this.shownNewest = newest;
    const ctx = this.ctx;
    let line = 0;
    for (let i = feed.length - 1; i >= 0 && line < count; i--) {
      const e = feed[i];
      if (now - e.time >= FEED_TTL_MS) continue;
      const parts = killFeedSegments(e, (pid) => ctx.nameOf(pid), (d) => defName(d).toUpperCase());
      this.segs.length = 0;
      for (const p of parts) this.segs.push({ text: p.text, color: p.player >= 0 ? ctx.teamInk(p.player) : e.big ? INK.accent : INK.text });
      const t = this.lines[line];
      t.visible = true;
      t.setSegments(this.segs, `${e.time}|${e.killer}|${e.victim}|${e.what}`);
      t.position.set(a.x, a.y + line * 9);
      line++;
    }
    for (let i = line; i < this.lines.length; i++) this.lines[i].visible = false;
  }
}

/** Chat lines fade out after this long (all of the last ones stay while the chat entry is open). */
export const CHAT_TTL_MS = 12_000;

/**
 * Chat (§13.10): the last lines over the game view, newest at the bottom, "[TEAM] NAME: TEXT" with the name in
 * the sender's team colour. Not interactive (never blocks clicks on the world).
 */
export class ChatFeed {
  readonly view = new Container();
  private readonly lines: PixelText[] = [];
  private anchor: FeedAnchor = { x: 0, y: 0, align: 'left', maxLines: 0 };
  private shown = '';
  private readonly segs: TextSegment[] = [];

  constructor(private readonly ctx: HudCtx) {
    this.view.eventMode = 'none';
    ctx.layers.base.addChild(this.view);
  }

  layout(a: FeedAnchor): void {
    this.anchor = a;
    while (this.lines.length < a.maxLines) {
      const t = new PixelText({ shadow: P.ink });
      this.lines.push(t);
      this.view.addChild(t);
    }
    for (const t of this.lines) t.setAlign(a.align);
    this.shown = '';
  }

  update(now: number): void {
    const st = this.ctx.st;
    const chat = st.chat;
    const a = this.anchor;
    const typing = st.chatOpen !== null;
    let first = chat.length;
    while (first > 0 && chat.length - first < a.maxLines && (typing || now - chat[first - 1].time < CHAT_TTL_MS)) first--;
    const count = chat.length - first;
    const key = `${count}|${count ? chat[chat.length - 1].time : 0}|${a.x},${a.y}`;
    if (key === this.shown) return;
    this.shown = key;
    const ctx = this.ctx;
    for (let i = 0; i < count; i++) {
      const line = chat[first + i];
      const head = `${line.team ? '[TEAM] ' : ''}${ctx.nameOf(line.from)}: `;
      const full = a.w ? fitWidth(head + line.text.toUpperCase(), a.w) : head + line.text.toUpperCase();
      this.segs.length = 0;
      if (line.team) this.segs.push({ text: '[TEAM] ', color: INK.info });
      this.segs.push({ text: full.slice(line.team ? 7 : 0, head.length), color: ctx.teamInk(line.from) });
      this.segs.push({ text: full.slice(head.length), color: INK.white });
      const t = this.lines[i];
      t.visible = true;
      t.setSegments(this.segs, `${line.time}|${line.from}|${full}`);
      t.position.set(a.x, a.y - (count - 1 - i) * 9);
    }
    for (let i = count; i < this.lines.length; i++) this.lines[i].visible = false;
  }
}

export class Banner {
  readonly view = new Container();
  private readonly title = new PixelText({ font: 'header', color: INK.accent, shadow: P.ink, align: 'center' });
  private readonly sub = new PixelText({ color: INK.white, shadow: P.ink, align: 'center' });
  private shown: object | null = null;

  constructor(private readonly ctx: HudCtx) {
    this.view.eventMode = 'none';
    this.view.addChild(this.title, this.sub);
    ctx.layers.base.addChild(this.view);
  }

  layout(b: { cx: number; y: number }): void {
    this.title.position.set(b.cx, b.y);
    this.sub.position.set(b.cx, b.y + 13);
  }

  update(now: number): void {
    const list = this.ctx.st.banners;
    let cur = null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].until > now) {
        cur = list[i];
        break;
      }
    }
    if (cur === this.shown) return;
    this.shown = cur;
    this.view.visible = !!cur;
    if (!cur) return;
    this.title.setText(cur.text.toUpperCase());
    this.sub.setText((cur.sub ?? '').toUpperCase());
  }
}

export class AlertList {
  private readonly buttons: Button[] = [];
  private anchor: AlertAnchor = { x: 0, y: 0, w: 0, itemH: 12, maxItems: 0, align: 'left' };
  private shownN = -1;
  private shownNewest = -1;
  private shownLen = -1;

  constructor(private readonly ctx: HudCtx) {}

  layout(a: AlertAnchor): void {
    this.anchor = a;
    const ctx = this.ctx;
    while (this.buttons.length < a.maxItems) {
      const slot = this.buttons.length;
      const b = ctx.button(ctx.layers.base, {
        name: `alert-${slot}`,
        label: '',
        tap: () => this.jump(slot),
        tooltip: () => ({ title: 'JUMP TO ALERT', lines: [{ text: 'Backspace: cycle through alerts.', color: INK.dim }] }),
      });
      b.setVisible(false);
      this.buttons.push(b);
    }
    for (let i = 0; i < this.buttons.length; i++) {
      const y = a.y + i * (a.itemH + 1);
      this.buttons[i].setRect({ x: a.x, y, w: a.w, h: a.itemH });
    }
    this.shownN = -1;
  }

  /** Alert shown in a slot (newest first). */
  private alertAt(slot: number) {
    const list = this.ctx.st.alerts;
    return list[list.length - 1 - slot];
  }

  private jump(slot: number): void {
    const a = this.alertAt(slot);
    if (a && alertHasPos(a)) this.ctx.emit({ t: 'PanTo', x: a.x / SUB_PER_PX, y: a.y / SUB_PER_PX });
  }

  update(now: number): void {
    const list = this.ctx.st.alerts;
    // Newest first; alerts older than ALERT_TTL_MS drop off the list (Backspace still cycles them all).
    let n = 0;
    for (let k = list.length - 1; k >= 0 && n < this.anchor.maxItems; k--, n++) if (now - list[k].time > ALERT_TTL_MS) break;
    const flash = !this.ctx.st.settings.reduceFlashing && (Math.floor(now / 250) & 1) === 0;
    const newest = list.length ? list[list.length - 1].time : 0;
    const relabel = n !== this.shownN || newest !== this.shownNewest || list.length !== this.shownLen;
    this.shownN = n;
    this.shownNewest = newest;
    this.shownLen = list.length;
    for (let i = 0; i < this.buttons.length; i++) {
      const b = this.buttons[i];
      if (i >= n) {
        b.setVisible(false);
        continue;
      }
      const a = this.alertAt(i);
      b.setVisible(true);
      // Position-less alerts (placement refusals) stay readable but jump nowhere.
      b.muted = !alertHasPos(a);
      b.warn = now - a.time < ALERT_FLASH_MS && flash;
      if (relabel) b.setLabel(fitWidth(alertText(a.kind), this.anchor.w - 6), INK.text);
    }
  }
}
