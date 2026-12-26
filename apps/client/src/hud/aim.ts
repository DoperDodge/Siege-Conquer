// The aim strip and the player picker (D-CLIENT-29; §13.3 relics, §9.2 Sweep, §13.8 Core Relaunch).
//
//   AimBar: while a power is aimed (state.aim), its name and one status line: why it can't go where the reticle is
//   (or can't go at all yet) in red, else what it will do there in green. Desktop: a strip above the commander /
//   relic buttons with the mouse help line and a ✗. Tablet: the same strip with ✗ and USE. Phone: a card over the
//   build panel with big CANCEL and USE buttons and the touch help line. A refused fire flashes it with the reticle.
//   PlayerPicker: the Signal Scrambler's targets (state.picker), one button per enemy you hold a Locator ping on.
//
// Text is rebuilt only when what it says changes (the rules recompute the preview every frame; the strip doesn't).
import { relicDef } from '@fallpoint/shared';
import { paletteRGB } from '@fallpoint/shared/data/palette';
import { Container, Graphics } from 'pixi.js';
import { aimStatus, aimTitle, deniedFlash, scramblerTargets, type AimState, type AimTone } from '../game/aim';
import type { HudCtx } from './context';
import type { Rect } from './layout';
import { INK, STYLE } from './panel';
import { Z_POPUP, Z_POPUP_BUTTON } from './regions';
import { FONT_METRICS, PixelText, fitWidth, wrapWidth } from './text';
import { hudIcon } from './textures';
import { PanelBox, type Button } from './widgets';

/** mouse: desktop strip · touch: tablet strip with ✗ / USE · card: the phone card over the build panel. */
export type AimStyle = 'mouse' | 'touch' | 'card';

const PAD = 4;
const HEAD_H = FONT_METRICS.header.capH;
const BODY_H = FONT_METRICS.body.capH;
const BODY_LINE = BODY_H + 2;
/** Tablet strip height and its button sizes. */
const TOUCH_H = 34;
const TOUCH_BTN = 28;
const TOUCH_USE_W = 46;
/** Desktop ✗ size. */
const MOUSE_X = 14;
/** Phone card buttons. */
const CARD_BTN_H = 28;

export const AIM_HELP_MOUSE = 'CLICK: FIRE   RMB / ESC: CANCEL';
/** While its key is held down (D-CLIENT-56). */
export const AIM_HELP_HELD = 'LET GO: FIRE   RMB / ESC: CANCEL';
export const AIM_HELP_TOUCH = 'TAP OR DRAG THE MAP TO MOVE THE RETICLE';
/** Abilities and contraband go off where you tap (D-CLIENT-51). */
export const AIM_HELP_TAP = 'TAP THE MAP TO USE IT THERE';

/** The strip doesn't flash up for a key that is only tapped (ms). */
const TAP_MS = 180;

const toneInk = (t: AimTone): number => (t === 'bad' ? INK.bad : t === 'good' ? INK.good : INK.text);

/** Up to `max` lines of `text` wrapped to `w` px; when it runs longer, the last line ends in '.' (cut to fit). */
export function wrapLines(text: string, w: number, max: number): string[] {
  const lines = wrapWidth(text, w).map((l) => fitWidth(l, w));
  if (lines.length <= max) return lines;
  const out = lines.slice(0, Math.max(1, max));
  out[out.length - 1] = fitWidth(out[out.length - 1] + '.', w);
  return out;
}

/**
 * Touch aiming: the reticle stays where it was put (state.aim.at), so a minimap tap or drag moves it along with the
 * camera (the mouse reticle follows the cursor instead).
 */
export function touchAiming(ctx: HudCtx): boolean {
  const st = ctx.st;
  return st.mode === 'aim' && !!st.aim?.at;
}

export class AimBar {
  private readonly view = new Container();
  private readonly bg: PanelBox;
  private readonly title = new PixelText({ font: 'header', color: INK.accent });
  private readonly status = new PixelText({ color: INK.text });
  private readonly help = new PixelText({ color: INK.dim });
  private readonly close: Button;
  private readonly use: Button;
  private anchor: Rect | null = null;
  private style: AimStyle = 'mouse';
  private mirrored = false;
  private readonly r: Rect = { x: 0, y: 0, w: 0, h: 0 };
  // What the strip shows now (re-laid out when any of it changes).
  private kAim: AimState | null = null;
  private kText = '';
  private kTone: AimTone = 'text';
  private kFlash = false;
  private kOk = false;
  private kMoving = false;
  private kHeld: AimState['held'] = null;
  private dirty = true;

  constructor(private readonly ctx: HudCtx) {
    this.bg = new PanelBox(ctx.regions, 'aim-bar', STYLE.panel, Z_POPUP);
    this.view.eventMode = 'none';
    this.view.visible = false;
    this.view.addChild(this.bg.view, this.title, this.status, this.help);
    ctx.layers.popup.addChild(this.view);
    this.close = ctx.button(this.view, {
      name: 'aim-cancel',
      icon: hudIcon('cross'),
      label: '',
      z: Z_POPUP_BUTTON,
      tap: () => ctx.emit({ t: 'Cancel' }),
      tooltip: () => ({ title: 'CANCEL (RMB / ESC)' }),
    });
    this.use = ctx.button(this.view, {
      name: 'aim-use',
      icon: hudIcon('check'),
      label: 'USE',
      font: 'header',
      z: Z_POPUP_BUTTON,
      tap: () => ctx.emit({ t: 'AimFire' }),
    });
    this.close.setVisible(false);
    this.use.setVisible(false);
  }

  /** Where the strip may go (null: nowhere, e.g. the Orbital View) and how it looks. */
  layout(anchor: Rect | null, style: AimStyle, mirrored = false): void {
    this.anchor = anchor;
    this.style = style;
    this.mirrored = mirrored;
    this.dirty = true;
  }

  /** The strip's rect while shown (tests, browser checks). */
  get rect(): Rect | null {
    return this.view.visible ? this.r : null;
  }

  update(now: number): void {
    const st = this.ctx.st;
    const a = st.mode === 'aim' ? st.aim : null;
    if (!a || !this.anchor || (a.held && now - a.since < TAP_MS)) {
      if (this.view.visible) this.hide();
      return;
    }
    const s = aimStatus(a, this.ctx.client.view);
    const flash = deniedFlash(a, now);
    const ok = a.preview.ok;
    const same = a === this.kAim && s.text === this.kText && s.tone === this.kTone && flash === this.kFlash && ok === this.kOk && a.moving === this.kMoving && a.held === this.kHeld;
    if (!this.dirty && this.view.visible && same) return;
    this.dirty = false;
    this.kAim = a;
    this.kText = s.text;
    this.kTone = s.tone;
    this.kFlash = flash;
    this.kOk = ok;
    this.kMoving = a.moving;
    this.kHeld = a.held;
    this.view.visible = true;
    // A refused fire: the panel flashes red and the status turns white on it.
    const ink = flash ? INK.white : toneInk(s.tone);
    if (this.style === 'card') this.layoutCard(this.anchor, a, s.text, ink, flash);
    else if (this.style === 'touch') this.layoutTouch(this.anchor, a, s.text, ink, flash);
    else this.layoutMouse(this.anchor, a, s.text, ink, flash);
    this.use.disabled = !ok;
  }

  private hide(): void {
    this.view.visible = false;
    this.bg.set(null);
    this.close.setVisible(false);
    this.use.setVisible(false);
    this.kAim = null;
  }

  private place(x: number, y: number, w: number, h: number, flash: boolean): Rect {
    const r = this.r;
    r.x = x;
    r.y = y;
    r.w = w;
    r.h = h;
    this.bg.set(r, flash ? STYLE.warn : STYLE.panel);
    return r;
  }

  /** Desktop: title (✗ on its right), status (two lines at most), the mouse help line; grows up from the anchor's bottom. */
  private layoutMouse(an: Rect, a: AimState, text: string, ink: number, flash: boolean): void {
    const iw = an.w - 2 * PAD;
    const lines = wrapLines(text, iw, 2);
    const h = PAD + HEAD_H + 3 + lines.length * BODY_LINE - 2 + 3 + BODY_H + PAD;
    const r = this.place(an.x, an.y + an.h - h, an.w, h, flash);
    this.title.setText(fitWidth(aimTitle(a, a.moving), iw - MOUSE_X - 3, 'header'));
    this.title.position.set(r.x + PAD, r.y + PAD);
    this.status.setText(lines.join('\n'), ink);
    this.status.position.set(r.x + PAD, r.y + PAD + HEAD_H + 3);
    this.help.setText(fitWidth(a.held ? AIM_HELP_HELD : AIM_HELP_MOUSE, iw), flash ? INK.white : INK.dim);
    this.help.position.set(r.x + PAD, r.y + h - PAD - BODY_H);
    this.close.setLabel('');
    this.close.setRect({ x: r.x + r.w - 3 - MOUSE_X, y: r.y + 3, w: MOUSE_X, h: MOUSE_X });
    this.close.setVisible(true);
    this.use.setVisible(false);
  }

  /** Tablet: [✗] title / status [USE], one fixed-height strip at the anchor's bottom. */
  private layoutTouch(an: Rect, a: AimState, text: string, ink: number, flash: boolean): void {
    const r = this.place(an.x, an.y + an.h - TOUCH_H, an.w, TOUCH_H, flash);
    const by = r.y + Math.floor((TOUCH_H - TOUCH_BTN) / 2);
    const left = { x: r.x + 3, y: by, w: TOUCH_BTN, h: TOUCH_BTN };
    const right = { x: r.x + r.w - 3 - TOUCH_USE_W, y: by, w: TOUCH_USE_W, h: TOUCH_BTN };
    this.close.setLabel('');
    this.close.setRect(left);
    this.close.setVisible(true);
    this.use.setRect(right);
    this.use.setVisible(true);
    const x0 = left.x + left.w + 4;
    const tw = right.x - 4 - x0;
    const lines = wrapLines(text, tw, 2);
    this.title.setText(fitWidth(aimTitle(a, a.moving), tw, 'header'));
    this.title.position.set(x0, r.y + 3);
    this.status.setText(lines.join('\n'), ink);
    // One status line sits in the middle of the room under the title; two fill it.
    const free = TOUCH_H - 3 - HEAD_H - 2;
    const sh = lines.length * BODY_LINE - 2;
    this.status.position.set(x0, r.y + 3 + HEAD_H + 2 + Math.max(0, Math.floor((free - sh) / 2)));
    this.help.setText('');
  }

  /** Phone: the build panel's place: title, status (three lines at most), touch help, then [CANCEL] [USE]. */
  private layoutCard(an: Rect, a: AimState, text: string, ink: number, flash: boolean): void {
    const r = this.place(an.x, an.y, an.w, an.h, flash);
    const iw = r.w - 2 * PAD;
    this.title.setText(fitWidth(aimTitle(a, a.moving), iw, 'header'));
    this.title.position.set(r.x + PAD, r.y + PAD);
    const by = r.y + r.h - 3 - CARD_BTN_H;
    // Lines that fit between the title and the buttons (n lines take n * BODY_LINE - 2 px): the status first, then
    // as much of the help as is left.
    const fit = (top: number) => Math.floor((by - 3 - top + 2) / BODY_LINE);
    const sy = r.y + PAD + HEAD_H + 4;
    const lines = wrapLines(text, iw, Math.max(1, Math.min(3, fit(sy))));
    this.status.setText(lines.join('\n'), ink);
    this.status.position.set(r.x + PAD, sy);
    const hy = sy + lines.length * BODY_LINE + 3;
    const helpRoom = Math.min(2, fit(hy));
    this.help.setText(helpRoom > 0 ? wrapLines(a.ability ? AIM_HELP_TAP : AIM_HELP_TOUCH, iw, helpRoom).join('\n') : '', flash ? INK.white : INK.dim);
    this.help.position.set(r.x + PAD, hy);
    // USE on the thumb's side: the outer half (right, or left when mirrored for left hands).
    const bw = Math.floor((r.w - 9) / 2);
    const inner = { x: r.x + 3, y: by, w: bw, h: CARD_BTN_H };
    const outer = { x: r.x + r.w - 3 - bw, y: by, w: bw, h: CARD_BTN_H };
    this.close.setLabel('CANCEL');
    this.close.setRect(this.mirrored ? outer : inner);
    this.close.setVisible(true);
    this.use.setRect(this.mirrored ? inner : outer);
    this.use.setVisible(true);
  }
}

// ------------------------------------------------------------------------------------------ player picker
const PICK_ROWS = 8;

/** The Signal Scrambler's targets (§13.3): the enemies you hold a Locator ping on; refreshed 4× a second. */
export class PlayerPicker {
  private readonly view = new Container();
  private readonly bg: PanelBox;
  private readonly title = new PixelText({ font: 'header', color: INK.accent });
  private readonly note = new PixelText({ color: INK.dim });
  private readonly swatches = new Graphics();
  private readonly close: Button;
  private readonly rows: Button[] = [];
  private readonly rowPid: number[] = [];
  private readonly targets: number[] = [];
  private area: Rect = { x: 0, y: 0, w: 640, h: 360 };
  private touch = false;
  private readonly r: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private shown: object | null = null;
  private refreshAt = 0;
  private key = '';

  constructor(private readonly ctx: HudCtx) {
    this.bg = new PanelBox(ctx.regions, 'player-picker', STYLE.panel, Z_POPUP);
    this.view.eventMode = 'none';
    this.view.visible = false;
    this.view.addChild(this.bg.view, this.title, this.note, this.swatches);
    ctx.layers.popup.addChild(this.view);
    this.close = ctx.button(this.view, { name: 'picker-close', icon: hudIcon('cross'), z: Z_POPUP_BUTTON, tap: () => ctx.emit({ t: 'Cancel' }) });
    this.close.setVisible(false);
    for (let i = 0; i < PICK_ROWS; i++) {
      const b = ctx.button(this.view, {
        name: `picker-${i}`,
        label: '',
        z: Z_POPUP_BUTTON,
        tap: () => {
          const pk = ctx.st.picker;
          const pid = this.rowPid[i];
          if (pk && pid !== undefined && pid >= 0) ctx.emit({ t: 'Relic', slot: pk.slot, player: pid });
        },
      });
      b.setVisible(false);
      this.rows.push(b);
      this.rowPid.push(-1);
    }
    // The team swatches sit on top of the row buttons.
    this.view.addChild(this.swatches);
  }

  layout(area: Rect, touch: boolean): void {
    this.area = area;
    this.touch = touch;
    this.key = '';
    this.refreshAt = 0;
  }

  /** The players listed now (tests). */
  get listed(): readonly number[] {
    return this.view.visible ? this.rowPid.filter((p) => p >= 0) : [];
  }

  update(now: number): void {
    const pk = this.ctx.st.picker;
    if (!pk) {
      if (this.view.visible) this.hide();
      return;
    }
    if (pk === this.shown && now < this.refreshAt) return;
    this.shown = pk;
    this.refreshAt = now + 250;
    const c = this.ctx.client;
    const t = scramblerTargets(c, this.targets);
    const n = Math.min(PICK_ROWS, t.length);
    const key = `${pk.slot}|${pk.relic}|${t.slice(0, n).join(',')}`;
    if (key === this.key && this.view.visible) return;
    this.key = key;
    this.view.visible = true;
    const rowH = this.touch ? 24 : 16;
    const w = Math.min(this.area.w, this.touch ? 200 : 176);
    const noteLines = wrapLines(n ? (relicDef(pk.relic)?.desc ?? '').toUpperCase() : 'NO PINGED ENEMIES YET: A LOCATOR PING MARKS A PLAYER.', w - 2 * PAD, 3);
    const cs = this.touch ? 20 : 12;
    // The note starts below the close button so its first line never runs under it.
    const noteY = Math.max(PAD + HEAD_H + 4, 3 + cs + 3);
    const top = noteY + noteLines.length * BODY_LINE + 2;
    const h = top + Math.max(1, n) * (rowH + 2) + PAD - (n ? 2 : rowH + 2);
    const a = this.area;
    const r = this.r;
    r.w = w;
    r.h = Math.min(h, a.h);
    r.x = a.x + Math.floor((a.w - w) / 2);
    r.y = a.y + Math.max(0, Math.floor((a.h - r.h) / 3));
    this.bg.set(r);
    this.close.setRect({ x: r.x + r.w - 3 - cs, y: r.y + 3, w: cs, h: cs });
    this.close.setVisible(true);
    this.title.setText(fitWidth((relicDef(pk.relic)?.name ?? 'Relic').toUpperCase(), w - 2 * PAD - cs - 3, 'header'));
    this.title.position.set(r.x + PAD, r.y + PAD);
    this.note.setText(noteLines.join('\n'), INK.dim);
    this.note.position.set(r.x + PAD, r.y + noteY);
    const g = this.swatches;
    g.clear();
    for (let i = 0; i < PICK_ROWS; i++) {
      const b = this.rows[i];
      if (i >= n) {
        this.rowPid[i] = -1;
        b.setVisible(false);
        continue;
      }
      const pid = t[i];
      this.rowPid[i] = pid;
      const y = r.y + top + i * (rowH + 2);
      b.setRect({ x: r.x + PAD, y, w: w - 2 * PAD, h: rowH });
      // Team colour swatch at the row's left (button labels take the button's ink); the centred name clears it.
      const sw = this.touch ? 8 : 6;
      b.setLabel(fitWidth(this.ctx.nameOf(pid), w - 2 * PAD - 2 * (sw + 8)));
      b.setVisible(true);
      g.rect(r.x + PAD + 4, y + Math.floor((rowH - sw) / 2), sw, sw).fill(paletteRGB(this.ctx.rampOf(pid).indices[2]));
    }
  }

  private hide(): void {
    this.view.visible = false;
    this.bg.set(null);
    this.close.setVisible(false);
    for (const b of this.rows) b.setVisible(false);
    this.rowPid.fill(-1);
    this.shown = null;
    this.key = '';
  }
}
