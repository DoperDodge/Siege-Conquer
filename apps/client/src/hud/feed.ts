// Feeds over the game view (§18.5, §13.10):
//  - kill feed (top-right of the game view): state.killFeed lines in team colours, newest first, each
//    shown for FEED_TTL_MS; shadowed text, not a panel, so it never blocks clicks on the world. Connection
//    changes (LINK LOST / RECONNECTED / CARETAKER AI / ABANDONED, §22.4) appear there too;
//  - chat (bottom-left on desktop, under the alerts on phones): the last lines, newest lowest;
//  - centre banners (state.banners: WEAPONS FREE, eliminations, placement...) in the 7×9 header font, and between them
//    the player's medals (state.medals, game/medals.ts), each with its picture;
//  - alerts list (state.alerts, newest first): tap / click jumps the camera there (PanTo; Backspace is
//    the keyboard JumpAlert). Fresh alerts flash for a moment (unless Settings.reduceFlashing).
import { MEDALS } from '@fallpoint/shared/data/medals';
import { P } from '@fallpoint/shared/data/palette';
import { SUB_PER_PX } from '@fallpoint/shared';
import { Container, Sprite } from 'pixi.js';
import { medalShown } from '../game/medals';
import type { BannerEntry, MedalEntry } from '../game/state';
import { MEDAL_GLINTS, MEDAL_H, MEDAL_W } from '../render/medals';
import { defName, type HudCtx } from './context';
import { FEED_LINE_H, overlaps, type AlertAnchor, type FeedAnchor, type Rect } from './layout';
import { alertHasPos, alertText, fitNames, killFeedSegments } from './model';
import { INK, Solid } from './panel';
import { FONT_METRICS, PixelText, fitWidth, textWidth, type TextSegment } from './text';
import { medalTexture } from './textures';
import type { Button } from './widgets';

export const FEED_TTL_MS = 10_000;
const ALERT_FLASH_MS = 1500;
/** Body font advance (HUD px): every glyph is 5 px wide with 1 between. */
const CHAR_W = 6;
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

  /** Lines on screen now. */
  count(now: number): number {
    const feed = this.ctx.st.killFeed;
    let n = 0;
    for (let i = feed.length - 1; i >= 0 && n < this.anchor.maxLines; i--) if (now - feed[i].time < FEED_TTL_MS) n++;
    return n;
  }

  update(now: number): void {
    const feed = this.ctx.st.killFeed;
    const a = this.anchor;
    const count = this.count(now);
    const newest = feed.length ? feed[feed.length - 1].time : -1;
    if (count === this.shownCount && newest === this.shownNewest) return;
    this.shownCount = count;
    this.shownNewest = newest;
    const ctx = this.ctx;
    let line = 0;
    for (let i = feed.length - 1; i >= 0 && line < count; i--) {
      const e = feed[i];
      if (now - e.time >= FEED_TTL_MS) continue;
      const parts = fitNames(killFeedSegments(e, (pid) => ctx.nameOf(pid), (d) => defName(d).toUpperCase()), a.w ? Math.floor((a.w + 1) / CHAR_W) : Infinity);
      this.segs.length = 0;
      for (const p of parts) this.segs.push({ text: p.text, color: p.player >= 0 ? ctx.teamInk(p.player) : e.big ? INK.accent : INK.text });
      const t = this.lines[line];
      t.visible = true;
      t.setSegments(this.segs, this.segs.map((s) => `${s.color}:${s.text}`).join('|'));
      t.position.set(a.x, a.y + line * FEED_LINE_H);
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
      t.position.set(a.x, a.y - (count - 1 - i) * FEED_LINE_H);
    }
    for (let i = count; i < this.lines.length; i++) this.lines[i].visible = false;
  }
}

/** A banner's second line, below the title's top (HUD px). */
const BANNER_SUB_Y = 13;
/** From a medal's picture to its text. */
const MEDAL_GAP = 4;
/** A medal drops in from this high up (HUD px), one px every so many ms; then the glint starts, in steps this long. */
const MEDAL_DROP = { px: 8, msPerPx: 20 };
const MEDAL_GLINT = { atMs: 350, stepMs: 35 };

/**
 * Big short messages in the middle of the view, and the player's medals while there are none. A phone's structure card
 * may be open there: they go beside it or above it (a medal without its reason, if need be), or over it on a plate where
 * there is no room.
 */
export class Banner {
  readonly view = new Container();
  private readonly plate = new Solid(P.ink);
  private readonly picture = new Sprite();
  private readonly title = new PixelText({ font: 'header', color: INK.accent, shadow: P.ink, align: 'center' });
  private readonly sub = new PixelText({ color: INK.white, shadow: P.ink, align: 'center' });
  private shown: BannerEntry | MedalEntry | null = null;
  /** How far above its place the picture still is. */
  private drop = 0;
  private at = { cx: 0, y: 0 };
  private area: Rect | null = null;
  private readonly rect: Rect = { x: 0, y: 0, w: 0, h: 0 };

  constructor(private readonly ctx: HudCtx) {
    this.view.eventMode = 'none';
    this.picture.eventMode = 'none';
    this.picture.visible = false;
    this.view.addChild(this.plate, this.picture, this.title, this.sub);
    ctx.layers.base.addChild(this.view);
  }

  /** Its usual place, and the part of the view it may move in. */
  layout(b: { cx: number; y: number }, area: Rect | null = null): void {
    this.at = b;
    this.area = area;
    this.place(null);
  }

  /** What is on screen now, or null. */
  get box(): Rect | null {
    return this.shown ? this.rect : null;
  }

  /** A box of this size in the usual place, or beside or above the card there. False: no room, it lies over the card. */
  private fit(w: number, h: number, card: Rect | null): boolean {
    const { at, area, rect: r } = this;
    r.w = w;
    r.h = h;
    r.x = at.cx - (w >> 1);
    r.y = at.y;
    if (!card || !overlaps(r, card)) return true;
    if (!area) return false;
    const from = card.x + card.w + 6;
    const right = area.x + area.w - from;
    const left = card.x - 6 - area.x;
    const above = card.y - 6 - h;
    if (Math.max(left, right) >= w) r.x = right >= left ? from + ((right - w) >> 1) : area.x + ((left - w) >> 1);
    else if (above >= area.y) r.y = above;
    else return false;
    return true;
  }

  private place(card: Rect | null): void {
    const { title, sub, picture, rect: r } = this;
    const lead = picture.visible ? MEDAL_W + MEDAL_GAP : 0;
    const name = textWidth(title.text, 'header');
    const w = lead + Math.max(name, textWidth(sub.text));
    const h = lead ? MEDAL_H : sub.text ? BANNER_SUB_Y + FONT_METRICS.body.capH : FONT_METRICS.header.capH;
    let clear = this.fit(w, h, card);
    const brief = !clear && lead > 0 && this.fit(lead + name, h, card);
    if (brief) clear = true;
    else if (!clear) this.fit(w, h, card);
    const x = r.x + (lead || w >> 1);
    title.position.set(x, r.y + (brief ? (h - FONT_METRICS.header.capH) >> 1 : 0));
    sub.position.set(x, r.y + BANNER_SUB_Y);
    sub.visible = !brief;
    picture.position.set(r.x, r.y - this.drop);
    this.plate.place(r.x - 4, r.y - 3, clear ? 0 : r.w + 8, r.h + 6);
  }

  /** `card`: the panel open over the view now, if any. */
  update(now: number, card: Rect | null = null): void {
    const { st } = this.ctx;
    const list = st.banners;
    let cur: BannerEntry | MedalEntry | null = null;
    for (let i = list.length - 1; i >= 0 && !cur; i--) if (list[i].until > now) cur = list[i];
    cur ??= medalShown(st);
    const medal = cur && 'id' in cur ? cur : null;
    if (cur !== this.shown) {
      this.shown = cur;
      this.view.visible = !!cur;
      this.picture.visible = !!medal;
      if (cur) {
        const [title, sub] = 'id' in cur ? this.medalText(cur) : [cur.text, cur.sub ?? ''];
        this.title.setAlign(medal ? 'left' : 'center');
        this.sub.setAlign(medal ? 'left' : 'center');
        this.title.setText(title.toUpperCase());
        this.sub.setText(sub.toUpperCase());
      }
    }
    if (medal) this.animate(medal, now - medal.since);
    if (cur) this.place(card);
  }

  /** Yours: what it is for. Of somebody you watch: whose it is. */
  private medalText(m: MedalEntry): [string, string] {
    const { client } = this.ctx;
    const { name, why } = MEDALS[m.id];
    return [name, m.player === client.self ? why : this.ctx.nameOf(m.player)];
  }

  private animate(m: MedalEntry, ms: number): void {
    const calm = this.ctx.st.settings.reduceFlashing;
    const glint = Math.floor((ms - MEDAL_GLINT.atMs) / MEDAL_GLINT.stepMs);
    this.drop = calm ? 0 : Math.max(0, MEDAL_DROP.px - Math.floor(ms / MEDAL_DROP.msPerPx));
    this.picture.texture = medalTexture(m.id, calm || glint < 0 || glint >= MEDAL_GLINTS ? -1 : glint);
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
        tooltip: () => {
          const a = this.alertAt(slot);
          return a && alertHasPos(a) ? { title: 'JUMP TO ALERT', lines: [{ text: 'Backspace: cycle through alerts.', color: INK.dim }] } : null;
        },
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

  /** Alerts on screen now: the newest, until they are ALERT_TTL_MS old (Backspace still cycles them all). */
  count(now: number): number {
    const list = this.ctx.st.alerts;
    let n = 0;
    while (n < this.anchor.maxItems && n < list.length && now - list[list.length - 1 - n].time <= ALERT_TTL_MS) n++;
    return n;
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
    const n = this.count(now);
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
