// HUD widgets (§18.1, §19.1 rule 11): a beveled pixel Button (label and/or icon, hotkey letter,
// toggle/disabled/warn states, a dithered cooldown clock-wipe, a corner badge) bound to a hit Region,
// and PanelBox (an opaque 9-slice panel that blocks the pointer). Widgets redraw their Graphics only
// when their visual state changes (hover / pressed / active / disabled / size), so a static HUD costs
// nothing per frame.
import { P } from '@fallpoint/shared/data/palette';
import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import type { Rect } from './layout';
import { INK, STYLE, drawPanel, type PanelStyle, type StyleName } from './panel';
import { Region, Z_BUTTON, Z_PANEL, type RegionHandlers, type RegionSet } from './regions';
import { FONT_METRICS, PixelText, type FontId } from './text';
import { WIPE_STEPS, ditherTexture, wipeTexture } from './textures';

/** Style names in a fixed order (numeric style keys, no per-frame strings). */
const STYLE_ORDER: StyleName[] = ['button', 'hover', 'pressed', 'active', 'disabled', 'warn'];

export interface ButtonOptions extends RegionHandlers {
  name: string;
  label?: string;
  font?: FontId;
  icon?: Texture | null;
  /** Integer icon scale (phone buttons draw 10×10 icons at 2×). */
  iconScale?: number;
  /** Small hotkey letter in the top-left corner. */
  hotkey?: string;
  z?: number;
}

/** Shared hover/press state written by the pointer router. */
export interface UiPointerState {
  hover: Region | null;
  pressed: Region | null;
}

export class Button {
  readonly view = new Container();
  readonly region: Region;
  private readonly bg = new Graphics();
  private readonly label: PixelText | null;
  private readonly icon: Sprite | null;
  private readonly hot: PixelText | null;
  private readonly badge: PixelText;
  /** A second line under the label. */
  private sub: PixelText | null = null;
  private subColor: number = INK.dim;
  private subY = 0;
  private readonly dim = new Sprite();
  private wipe: Sprite | null = null;
  private readonly iconScale: number;
  private r: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private styleKey = -1;
  private iconX = 0;
  private iconY = 0;
  private labelY = 0;
  active = false;
  disabled = false;
  /** Draw with the warning style (flashing alerts, low power). */
  warn = false;
  /** Dim label but still clickable (empty tab / control group). */
  muted = false;
  private cooldownStep = -1;

  constructor(regions: RegionSet, o: ButtonOptions) {
    this.region = regions.add(new Region(o.name, o));
    this.region.z = o.z ?? Z_BUTTON;
    this.view.eventMode = 'none';
    this.view.interactiveChildren = false;
    this.view.addChild(this.bg);
    this.iconScale = o.iconScale ?? 1;
    this.icon = o.icon !== undefined ? new Sprite(o.icon ?? undefined) : null;
    if (this.icon) {
      this.icon.scale.set(this.iconScale);
      this.icon.visible = !!o.icon;
      this.view.addChild(this.icon);
    }
    // Disabled: a dither over the panel and the icon, under the text (5x7 letters turn into noise in it).
    this.dim.visible = false;
    this.view.addChild(this.dim);
    this.label = o.label !== undefined ? new PixelText({ font: o.font ?? 'body', color: INK.text, align: 'center' }) : null;
    if (this.label) {
      this.label.setText(o.label ?? '');
      this.view.addChild(this.label);
    }
    this.hot = o.hotkey !== undefined ? new PixelText({ color: INK.accent }) : null;
    if (this.hot) {
      this.hot.setText(o.hotkey ?? '');
      this.view.addChild(this.hot);
    }
    this.badge = new PixelText({ color: INK.white, align: 'right', shadow: P.ink });
    this.view.addChild(this.badge);
  }

  get rect(): Rect {
    return this.r;
  }

  get visible(): boolean {
    return this.view.visible;
  }

  setRect(r: Rect): void {
    if (r.x === this.r.x && r.y === this.r.y && r.w === this.r.w && r.h === this.r.h) return;
    const resized = r.w !== this.r.w || r.h !== this.r.h;
    this.r = { x: r.x, y: r.y, w: r.w, h: r.h };
    this.view.position.set(r.x, r.y);
    this.region.setRect(r, this.view.visible);
    if (resized) {
      this.styleKey = -1;
      this.cooldownStep = -2;
      this.layoutContent();
    }
  }

  setVisible(v: boolean): void {
    if (this.view.visible !== v) this.view.visible = v;
    this.region.active = v && this.r.w > 0 && this.r.h > 0;
  }

  setLabel(text: string, color?: number): void {
    if (this.label?.setText(text, color)) this.layoutContent();
  }

  setIcon(tex: Texture | null): void {
    if (!this.icon) return;
    if (tex && this.icon.texture === tex && this.icon.visible) return;
    if (tex) this.icon.texture = tex;
    this.icon.visible = !!tex;
    this.layoutContent();
  }

  setHotkey(text: string): void {
    this.hot?.setText(text);
  }

  /** Small count/state text in the bottom-right corner ('' hides it). */
  setBadge(text: string, color: number = INK.white): void {
    this.badge.setText(text, color);
  }

  /** A second line under the label (what it costs, how much there is); '' takes it away. */
  setSub(text: string, color: number = INK.dim): void {
    if (!this.sub) {
      if (!text) return;
      this.sub = new PixelText({ align: 'center' });
      this.view.addChild(this.sub);
    }
    if (color !== this.subColor) {
      this.subColor = color;
      this.styleKey = -1;
    }
    if (this.sub.setText(text)) this.layoutContent();
  }

  /** Cooldown remaining 0..1 (0 = ready): dithered clock wipe over the button and its icon, under the text (§18.7). */
  setCooldown(remaining: number): void {
    const step = remaining <= 0 ? -1 : Math.max(0, Math.min(WIPE_STEPS - 1, Math.floor((1 - remaining) * WIPE_STEPS)));
    if (step === this.cooldownStep) return;
    this.cooldownStep = step;
    if (step < 0) {
      if (this.wipe) this.wipe.visible = false;
      return;
    }
    if (!this.wipe) {
      this.wipe = new Sprite();
      this.wipe.eventMode = 'none';
      this.view.addChildAt(this.wipe, this.view.getChildIndex(this.dim));
    }
    this.wipe.texture = wipeTexture(Math.max(1, this.r.w - 4), Math.max(1, this.r.h - 4), step);
    this.wipe.position.set(2, 2);
    this.wipe.visible = true;
  }

  private layoutContent(): void {
    const { w, h } = this.r;
    let lx = Math.floor(w / 2);
    // With a second line the first one, and the icon in it, make room for that.
    const capH = FONT_METRICS[this.label?.font ?? 'body'].capH;
    const lineH = FONT_METRICS.body.capH + 2;
    const up = this.sub?.text ? lineH : 0;
    if (this.icon && this.icon.visible) {
      const iw = this.icon.texture.width * this.iconScale;
      const ih = this.icon.texture.height * this.iconScale;
      if (this.label && this.label.text) {
        const total = iw + 2 + this.label.textW;
        const x0 = Math.floor((w - total) / 2);
        this.iconX = x0;
        lx = x0 + iw + 2 + Math.floor(this.label.textW / 2);
      } else this.iconX = Math.floor((w - iw) / 2);
      this.iconY = Math.floor((h - up - ih) / 2);
      this.icon.position.set(this.iconX, this.iconY);
    }
    if (this.label) {
      this.labelY = Math.floor((h - up - capH) / 2);
      this.label.position.set(lx, this.labelY);
    }
    this.subY = Math.floor((h - up - capH) / 2) + capH + 2;
    this.sub?.position.set(Math.floor(w / 2), this.subY);
    if (this.hot) this.hot.position.set(2, 2);
    this.badge.position.set(w - 2, h - 9);
    if (w > 2 && h > 2) {
      this.dim.texture = ditherTexture(w - 2, h - 2, P.ink);
      this.dim.position.set(1, 1);
    }
  }

  /** Redraw the panel if hover / press / active / disabled changed. Call once per frame. */
  sync(ui: UiPointerState): void {
    if (!this.view.visible) return;
    const pressed = ui.pressed === this.region && !this.disabled;
    const name: StyleName = this.disabled ? 'disabled' : pressed ? 'pressed' : this.warn ? 'warn' : this.active ? 'active' : ui.hover === this.region ? 'hover' : 'button';
    const key = STYLE_ORDER.indexOf(name) * 2 + (this.muted ? 1 : 0);
    if (key === this.styleKey) return;
    this.styleKey = key;
    this.bg.clear();
    drawPanel(this.bg, 0, 0, this.r.w, this.r.h, STYLE[name]);
    this.label?.setColor(this.disabled ? INK.off : this.active ? INK.accent : this.muted ? INK.dim : INK.text);
    this.hot?.setColor(this.disabled ? INK.off : INK.accent);
    this.sub?.setColor(this.disabled ? INK.off : this.subColor);
    this.dim.visible = this.disabled;
    // Pressed buttons shift their content down-right by one pixel (classic bevel press).
    const off = pressed ? 1 : 0;
    if (this.label) this.label.position.y = this.labelY + off;
    if (this.sub) this.sub.position.y = this.subY + off;
    if (this.icon) this.icon.position.set(this.iconX + off, this.iconY + off);
  }
}

/** An opaque 9-slice panel that blocks the pointer (Hud.hitTest is true over it). */
export class PanelBox {
  readonly view = new Graphics();
  readonly region: Region;
  private kx = NaN;
  private ky = NaN;
  private kw = NaN;
  private kh = NaN;
  private kStyle: PanelStyle | null = null;

  constructor(
    regions: RegionSet,
    name: string,
    private style: PanelStyle = STYLE.panel,
    z = Z_PANEL,
    handlers: RegionHandlers = {},
  ) {
    this.region = regions.add(new Region(name, handlers));
    this.region.z = z;
    this.view.eventMode = 'none';
  }

  /** Place (or hide with null). Redraws only when the rect or style changes. */
  set(r: Rect | null, style: PanelStyle = this.style): void {
    if (!r || r.w <= 0 || r.h <= 0) {
      this.view.visible = false;
      this.region.active = false;
      this.kStyle = null;
      return;
    }
    this.view.visible = true;
    this.region.setRect(r);
    if (r.x === this.kx && r.y === this.ky && r.w === this.kw && r.h === this.kh && style === this.kStyle) return;
    this.kx = r.x;
    this.ky = r.y;
    this.kw = r.w;
    this.kh = r.h;
    this.kStyle = style;
    this.style = style;
    this.view.clear();
    drawPanel(this.view, r.x, r.y, r.w, r.h, style);
  }
}
