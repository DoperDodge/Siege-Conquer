// Sidebar cameos (§18.3, §19.2: 56×40, one per buildable) and the scrolling cameo grid used by both
// the desktop/tablet sidebar and the phone build panel (§18.4).
//
// Cameo states (§18.3): available · producing (dithered clock wipe + %) · queued ×N badge · placing
// (yellow frame while the ghost follows the cursor) · disabled (dithered grey + tooltip reason) ·
// hotkey letter in the corner · ON HOLD when the category queue is paused · for fingers a minus while units are queued
// (D-CLIENT-55). The SPC tab's powers (Sweep, Core Relaunch; D-CLIENT-32) reuse them: a clock wipe with the time left
// while they recharge, the frame while aimed.
//
// Cells are pooled (one per visible slot); scrolling or switching tabs only re-points them.
import { MATERIAL_SHORT, type Cost, type MaterialId } from '@fallpoint/shared';
import { CAMEO_NAME, FONT_5x7, POWER_CAMEO_NAME, cameoKey, fitText } from '@fallpoint/shared/art/index';
import { P, type RampDef } from '@fallpoint/shared/data/palette';
import type { PrivateState, QueueView } from '@fallpoint/shared/net/index';
import { clock } from '../game/abilities';
import { powerDesc, powerShortName, type PowerItem } from '../game/powers';
import { lacking } from '../game/trade';
import { Container, Graphics, Sprite } from 'pixi.js';
import { getArt } from '../assets/art';
import { defDesc, defName, type HudCtx } from './context';
import { cameoModel, emptyCameo, fmtAmount, fmtInt, wipeStep, type CameoItem, type CameoModel } from './model';
import { INK, STYLE, Solid, drawOutline, drawPanel, drawRect } from './panel';
import { Region, Z_BUTTON, type HudPointerEvent, type RegionSet, type TooltipSpec } from './regions';
import { PixelText } from './text';
import { WIPE_STEPS, ditherTexture, wipeTexture } from './textures';
import { CAMEO_H, CAMEO_W, cellAt, cellRect, type GridSpec, type Rect } from './layout';

/** "$500 Cu40 Fe20" (cost in whole units). */
export function costText(c: Cost): string {
  const parts: string[] = [];
  if (c.cash) parts.push(`$${fmtInt(c.cash)}`);
  if (c.materials) for (const [k, v] of Object.entries(c.materials)) if (v) parts.push(`${MATERIAL_SHORT[k as MaterialId] ?? k}${fmtAmount(v)}`);
  return parts.length ? parts.join(' ') : 'FREE';
}

/** "AUTO-BUY Cu30 Fe20: $90": what paying this would buy right now (D-ECON-13); '' for nothing. */
export function autoBuyText(you: PrivateState, c: Cost): string {
  const { bought, cash, missing } = lacking(you, c);
  return cash && !missing.length ? `AUTO-BUY ${costText({ materials: bought })}: $${fmtInt(Math.ceil(cash / 1000))}` : '';
}

/** Tooltip / info-card lines for a buildable (§18.3 tooltip with disabled reason), or for a power. */
export function buildableTooltip(b: CameoItem, you?: PrivateState): TooltipSpec {
  if (b.kind === 'power') return powerTooltip(b, you);
  const color = b.afford ? INK.accent : INK.bad;
  const lines: { text: string; color?: number }[] = [{ text: costText(b.cost), color }];
  const buys = you && autoBuyText(you, b.cost);
  if (buys) lines.push({ text: buys, color });
  if (b.hotkey) lines.push({ text: `HOTKEY ${b.hotkey}`, color: INK.dim });
  if (b.reason) lines.push({ text: b.reason, color: INK.bad });
  const d = defDesc(b.id);
  if (d) lines.push({ text: d, color: INK.text });
  return { title: defName(b.id), lines };
}

/**
 * Tooltip / info card for a power: its cost per use, its letter, whether it's ready (or why not), what it does. A
 * Relaunch under way shows its stage and, until the pod comes down, that its landing spot can move, instead of a cost.
 */
export function powerTooltip(p: PowerItem, you?: PrivateState): TooltipSpec {
  const lines: { text: string; color?: number }[] = [];
  const color = p.afford ? INK.accent : INK.bad;
  const buys = !p.stage && you && autoBuyText(you, p.cost);
  if (p.stage) lines.push({ text: p.reason, color: INK.warn });
  else lines.push({ text: powerPaid(p) ? costText(p.cost) : 'FREE TO USE', color });
  if (buys) lines.push({ text: buys, color });
  lines.push({ text: `HOTKEY ${p.hotkey}`, color: INK.dim });
  if (p.aiming) lines.push({ text: 'PICK A SPOT (RMB / ESC: CANCEL)', color: INK.good });
  else if (p.enabled) lines.push({ text: p.stage ? 'MOVE THE LANDING: FREE' : 'READY', color: INK.good });
  else if (!p.stage) lines.push({ text: p.reason, color: p.blocked ? INK.bad : INK.warn });
  lines.push({ text: powerDesc(p.id), color: INK.text });
  return { title: p.name, lines };
}

/** Using the power costs something right now. */
function powerPaid(p: PowerItem): boolean {
  return !!p.cost.cash || Object.values(p.cost.materials ?? {}).some((v) => !!v);
}

/**
 * The phone info row's text for a power, longest first (hud/actions.ts firstFit picks one): its name, then its cost or
 * READY, else the stage of a Relaunch under way, else why it can't be used; then with its short name; then in brief.
 */
export function powerRowTexts(p: PowerItem): string[] {
  const usable = p.enabled && !p.stage;
  const status = !usable ? p.reason : powerPaid(p) ? costText(p.cost) : 'READY';
  const short = powerShortName(p.id);
  return [`${p.name}  ${status}`, `${short}  ${status}`, `${short}  ${usable ? status : p.brief}`];
}

// ------------------------------------------------------------------------------------------ cell
/** Words a cameo can show over itself (CameoModel.label), numbered for the change key. */
const LABELS = ['', 'ON HOLD', 'LAUNCH', 'IN FLIGHT'];

/** The minus that takes queued units out again where there is no right mouse button (D-CLIENT-55): under the ×N. */
const LESS: Rect = { x: 39, y: 10, w: 17, h: 18 };
/** A finger means it from here on: halfway between its middle and that of the picture beside it. */
const LESS_FROM = 34;

export class CameoCell {
  readonly view = new Container();
  private readonly base = new Sprite();
  private readonly fallback = new Graphics();
  private readonly fallbackName = new PixelText({ color: INK.text, align: 'center' });
  private readonly dim = new Sprite(ditherTexture(CAMEO_W, CAMEO_H, P.ink));
  /**
   * The name again over its strip, white while the clock wipe covers the cameo, grey while it is disabled: 5×7 letters
   * under a dither can't be read.
   */
  private readonly nameBg = new Solid(P.ink);
  private readonly name = new PixelText({ color: INK.white, align: 'center' });
  private readonly wipe = new Sprite();
  private readonly pctBg = new Solid(P.ink);
  private readonly pct = new PixelText({ color: INK.white, align: 'center' });
  private readonly holdBg = new Solid(P.ink);
  private readonly hold = new PixelText({ color: INK.warn, align: 'center' });
  private readonly hotBg = new Solid(P.ink);
  private readonly hot = new PixelText({ color: INK.accent });
  private readonly countBg = new Solid(P.ink);
  private readonly count = new PixelText({ color: INK.white, align: 'right' });
  private readonly less = new Graphics();
  private readonly frame = new Graphics();
  private def = '';
  private rampId = -2;
  private key = -1;

  constructor() {
    this.view.eventMode = 'none';
    this.view.addChild(this.fallback, this.fallbackName, this.base, this.wipe, this.dim, this.nameBg, this.name, this.pctBg, this.pct, this.holdBg, this.hold, this.hotBg, this.hot, this.countBg, this.count, this.less, this.frame);
    this.fallbackName.position.set(CAMEO_W >> 1, 16);
    this.hot.position.set(1, 1);
    this.name.position.set(CAMEO_W >> 1, CAMEO_NAME.y + 1);
    drawPanel(this.less, LESS.x, LESS.y, LESS.w, LESS.h, STYLE.button);
    drawRect(this.less, LESS.x + 5, LESS.y + 8, 7, 2, P.white);
  }

  /** `name` as on the cameo's own name strip (generated art: a def's name, a power's short one). */
  setDef(def: string, name: string, ramp: RampDef): void {
    if (def === this.def && ramp.id === this.rampId) return;
    this.def = def;
    this.rampId = ramp.id;
    this.key = -1;
    const f = getArt().frame(cameoKey(def), 'idle', 0, 0, ramp);
    this.base.visible = !!f;
    this.fallback.clear();
    if (f) {
      this.base.texture = f.texture;
      this.fallbackName.setText('');
      this.name.setText(fitText(name, CAMEO_W - 4, FONT_5x7));
    } else {
      drawPanel(this.fallback, 0, 0, CAMEO_W, CAMEO_H, STYLE.button);
      this.fallbackName.setText(name.toUpperCase().slice(0, 9));
      this.name.setText('');
    }
  }

  /** Apply a cameo model; `hover` draws the white hover frame, `less` the minus. Cheap when nothing changed. */
  apply(m: CameoModel, hover: boolean, blink: boolean, less = false): void {
    const step = m.producing ? wipeStep(m.progress, WIPE_STEPS) : -1;
    // What the wipe shows: a % (0..100), or a clock's seconds (101 + s), −1 = nothing.
    const shown = !m.producing ? -1 : m.secs >= 0 ? 101 + Math.min(m.secs, 3999) : Math.floor(m.progress / 10);
    const label = Math.max(0, LABELS.indexOf(m.label));
    // Numeric change key (no per-frame string building).
    const flags = (m.disabled ? 1 : 0) | (m.placing ? (blink ? 4 : 2) : 0) | (hover ? 8 : 0) | (m.paused ? 16 : 0) | (less ? 32 : 0);
    const key = ((((flags * 8 + label) * 64 + step + 1) * 256 + Math.min(255, m.count)) * 4200 + shown + 1) * 256 + (m.hotkey.charCodeAt(0) || 0);
    if (key === this.key) return;
    this.key = key;
    this.dim.visible = m.disabled;
    this.name.visible = (m.disabled || m.producing) && this.base.visible;
    this.name.setColor(m.disabled ? INK.off : INK.white);
    this.nameBg.place(CAMEO_NAME.x, CAMEO_NAME.y, this.name.visible ? CAMEO_NAME.w : 0, CAMEO_NAME.h);
    this.wipe.visible = m.producing;
    if (m.producing) this.wipe.texture = wipeTexture(CAMEO_W, CAMEO_H, step);
    // In the middle of the picture, or of what the minus leaves of it: room for one word.
    this.write(this.pct, this.pctBg, shown < 0 ? '' : shown > 100 ? clock(shown - 101) : `${shown}%`, less, 10);
    this.write(this.hold, this.holdBg, less && m.label ? 'HOLD' : m.label, less, 19);
    this.less.visible = less;
    // Hotkey letter on an ink chip in the top-left corner.
    this.hot.setText(m.hotkey, m.disabled ? INK.off : INK.accent);
    this.hotBg.place(0, 0, m.hotkey ? this.hot.textW + 2 : 0, 9);
    // ×N badge, top-right.
    const showCount = m.count > (m.producing ? 1 : 0);
    this.count.setText(showCount ? `\u00d7${m.count}` : '');
    this.count.position.set(CAMEO_W - 1, 1);
    this.countBg.place(CAMEO_W - this.count.textW - 2, 0, showCount ? this.count.textW + 2 : 0, 9);
    this.frame.clear();
    if (m.placing) {
      drawOutline(this.frame, 0, 0, CAMEO_W, CAMEO_H, blink ? P.white : P.yellow);
      drawOutline(this.frame, 1, 1, CAMEO_W - 2, CAMEO_H - 2, P.yellow);
    } else if (hover) drawOutline(this.frame, 0, 0, CAMEO_W, CAMEO_H, P.white);
  }

  /** A word over the picture, on an ink chip whose top is at `y`: right on it, letters are lost among its colours. */
  private write(t: PixelText, bg: Solid, text: string, less: boolean, y: number): void {
    const mid = (less ? LESS.x : CAMEO_W) >> 1;
    t.setText(text);
    t.visible = text !== '';
    t.position.set(mid, y + 1);
    bg.place(mid - (t.textW >> 1) - 1, y, text ? t.textW + 2 : 0, 9);
  }
}

// ------------------------------------------------------------------------------------------ grid
export interface CameoGridHandlers {
  /** `less`: on its minus. */
  press?(b: CameoItem, e: HudPointerEvent, less: boolean): void;
  tap?(b: CameoItem, e: HudPointerEvent): void;
  longPress?(b: CameoItem, e: HudPointerEvent): void;
  tooltip(b: CameoItem): TooltipSpec;
  /** Grid dragged by whole rows (+1 = scroll down). */
  scroll(rows: number): void;
}

export class CameoGrid {
  readonly view = new Container();
  readonly region: Region;
  private cells: CameoCell[] = [];
  private spec: GridSpec = { x: 0, y: 0, cols: 1, rows: 1, cellW: CAMEO_W, cellH: CAMEO_H, gap: 2 };
  items: CameoItem[] = [];
  scroll = 0;
  private readonly models: CameoModel[] = [];
  private dragAcc = 0;
  private hoverIndex = -1;
  /** For fingers: pictures with units queued have a minus. */
  private touch = false;
  private readonly tmp: Rect = { x: 0, y: 0, w: 0, h: 0 };
  /** Item pressed by the current gesture. */
  private pressed: CameoItem | null = null;

  constructor(
    regions: RegionSet,
    name: string,
    private readonly h: CameoGridHandlers,
  ) {
    this.view.eventMode = 'none';
    this.region = regions.add(
      new Region(name, {
        press: (e) => {
          this.dragAcc = 0;
          this.pressed = this.itemAt(e.hx, e.hy);
          if (this.pressed) this.h.press?.(this.pressed, e, this.onLess(this.pressed, e.hx));
        },
        tap: (e) => {
          // Snapshots replace the item objects, so compare ids across press → release.
          const b = this.itemAt(e.hx, e.hy);
          if (b && this.pressed && b.id === this.pressed.id) this.h.tap?.(b, e);
        },
        longPress: (e) => {
          const b = this.itemAt(e.hx, e.hy);
          if (b) this.h.longPress?.(b, e);
        },
        drag: (e, _dx, dy) => {
          // Dragged out of the grid: the input module's cameo drag places it on the map (§17.3, D-CLIENT-22).
          if (!this.contains(e.hx, e.hy)) return;
          this.dragAcc += dy;
          const pitch = this.spec.cellH + this.spec.gap;
          while (Math.abs(this.dragAcc) >= pitch) {
            const rows = this.dragAcc > 0 ? -1 : 1;
            this.dragAcc += rows * pitch;
            this.h.scroll(rows);
          }
        },
        release: () => {
          this.pressed = null;
        },
        tooltip: () => (this.hoverIndex >= 0 && this.items[this.hoverIndex] ? this.h.tooltip(this.items[this.hoverIndex]) : null),
        part: (hx, hy) => cellAt(this.spec, hx, hy, this.scroll, this.items.length),
      }),
    );
    this.region.z = Z_BUTTON;
  }

  layout(spec: GridSpec, touch: boolean): void {
    this.spec = spec;
    this.touch = touch;
    const n = spec.cols * spec.rows;
    while (this.cells.length < n) {
      const c = new CameoCell();
      this.cells.push(c);
      this.view.addChild(c.view);
    }
    for (let i = 0; i < this.cells.length; i++) this.cells[i].view.visible = false;
    this.region.set(spec.x, spec.y, spec.cols * (spec.cellW + spec.gap) - spec.gap, spec.rows * (spec.cellH + spec.gap) - spec.gap);
  }

  setVisible(on: boolean): void {
    this.view.visible = on;
    this.region.active = on;
  }

  get visibleRows(): number {
    return this.spec.rows;
  }

  get cols(): number {
    return this.spec.cols;
  }

  contains(hx: number, hy: number): boolean {
    const r = this.region;
    return hx >= r.x && hy >= r.y && hx < r.x + r.w && hy < r.y + r.h;
  }

  itemAt(hx: number, hy: number): CameoItem | null {
    const i = cellAt(this.spec, hx, hy, this.scroll, this.items.length);
    return i >= 0 ? this.items[i] : null;
  }

  private hasLess(b: CameoItem): boolean {
    return this.touch && b.kind === 'unit' && b.queued > 0;
  }

  private onLess(b: CameoItem, hx: number): boolean {
    const r = this.hasLess(b) && cellRect(this.spec, this.items.indexOf(b), this.scroll, this.tmp);
    return !!r && hx - r.x >= LESS_FROM;
  }

  /** Hovered cell (desktop pointer) for the hover frame and tooltip; pass NaN when not hovering. */
  setHover(hx: number, hy: number): void {
    this.hoverIndex = Number.isNaN(hx) ? -1 : cellAt(this.spec, hx, hy, this.scroll, this.items.length);
  }

  /** Re-point the pooled cells at `items` (scrolled) and apply their states. */
  update(items: CameoItem[], scroll: number, queues: readonly QueueView[], placingDef: string | null, ramp: RampDef, blink: boolean, setVisible = true): void {
    this.items = items;
    this.scroll = scroll;
    this.view.visible = setVisible;
    const per = this.spec.cols * this.spec.rows;
    for (let slot = 0; slot < per; slot++) {
      const cell = this.cells[slot];
      const idx = scroll * this.spec.cols + slot;
      const b = items[idx];
      const r = b ? cellRect(this.spec, idx, scroll, this.tmp) : null;
      if (!b || !r) {
        cell.view.visible = false;
        continue;
      }
      cell.view.visible = true;
      cell.view.position.set(r.x, r.y);
      cell.setDef(b.id, b.kind === 'power' ? POWER_CAMEO_NAME[b.id] : defName(b.id), ramp);
      const m = (this.models[slot] ??= emptyCameo());
      cameoModel(b, queues, placingDef, m);
      cell.apply(m, idx === this.hoverIndex, blink, this.hasLess(b));
    }
  }
}

// ------------------------------------------------------------------------------------------ gestures
/** Taps that follow each other this quickly (from lifting the finger to its next touch) and this closely are one series. */
const SERIES_MS = 500;
const SERIES_PX = 14;

/**
 * Cameo gestures shared by the sidebar and the phone build panel (§17.3, §17.4, §18.3):
 *  - press (LMB / finger) on an enabled structure → Build (placement starts at once, so the tablet
 *    "drag a cameo onto the map" gesture works: the input module places where the finger lifts);
 *  - tap a unit → queue 1 (Shift = 5), RMB → cancel 1; RMB on the placing structure → stop placing;
 *  - its minus (touch layouts, D-CLIENT-55): tap → cancel 1, long-press → cancel all of them;
 *  - long-press (touch) → info card (phone units: queue 5 instead, §17.4); a placement started by that
 *    same press is withdrawn so "long-press = info" doesn't leave a ghost behind;
 *  - touch tap on a disabled cameo → info card with the reason (no hover tooltips on touch);
 *  - drag inside the grid → scroll by whole rows (SidebarScroll);
 *  - drag a structure cameo out over the game view and release → PlacePlan there (tablet, §17.3).
 */
export function cameoGestures(ctx: HudCtx, phone: boolean, onPick?: (b: CameoItem) => void): CameoGridHandlers {
  let started: string | null = null;
  /** This press takes units out of the queue. */
  let less = false;
  /** The last tap on a unit. Quick ones on the same spot go on with it: the minus comes and goes under the finger. */
  const last = { id: '', less: false, x: 0, y: 0, until: 0 };
  const done = (b: CameoItem, e: HudPointerEvent) => {
    last.id = b.id;
    last.less = less;
    last.x = e.hx;
    last.y = e.hy;
    last.until = ctx.client.now() + SERIES_MS;
  };
  /** A power (D-CLIENT-32): a tap aims it, again (or RMB) stops aiming; a blocked one shows why on touch. */
  const tapPower = (p: PowerItem, e: HudPointerEvent) => {
    const st = ctx.st;
    const aiming = st.mode === 'aim' && st.aim?.kind === p.id;
    if (aiming || e.button === 2) {
      if (aiming) ctx.emit({ t: 'SetMode', mode: 'normal' });
      return;
    }
    if (!p.enabled) {
      if (e.touch) ctx.infoCardForDef(p.id, e.hx, e.hy);
      return;
    }
    ctx.emit(p.intent);
  };
  return {
    press(b, e, onLess) {
      started = null;
      const again = b.id === last.id && ctx.client.now() < last.until && Math.abs(e.hx - last.x) < SERIES_PX && Math.abs(e.hy - last.y) < SERIES_PX;
      less = again ? last.less : onLess;
      onPick?.(b);
      if (b.kind === 'structure' && e.button === 0 && b.enabled) {
        ctx.emit({ t: 'Build', id: b.id });
        started = b.id;
      }
    },
    tap(b, e) {
      if (b.kind === 'power') return tapPower(b, e);
      if (b.kind === 'unit') done(b, e);
      if (less) {
        if (b.queued > 0) ctx.emit({ t: 'Build', id: b.id, cancel: true, count: 1 });
        return;
      }
      if (!b.enabled && e.touch) {
        ctx.infoCardForDef(b.id, e.hx, e.hy);
        return;
      }
      if (b.kind === 'unit') {
        if (e.button === 2) ctx.emit({ t: 'Build', id: b.id, cancel: true });
        else ctx.emit({ t: 'Build', id: b.id, count: e.shift ? 5 : 1 });
      } else if (e.button === 2 && ctx.st.placement?.defId === b.id) ctx.emit({ t: 'SetMode', mode: 'normal' });
    },
    tooltip: (b) => buildableTooltip(b, ctx.client.view?.you),
    longPress(b, e) {
      if (b.kind === 'power') {
        ctx.infoCardForDef(b.id, e.hx, e.hy);
        return;
      }
      if (b.kind === 'unit') done(b, e);
      if (less) {
        if (b.queued > 0) ctx.emit({ t: 'Build', id: b.id, cancel: true, count: b.queued });
        return;
      }
      if (phone && b.kind === 'unit' && b.enabled) {
        ctx.emit({ t: 'Build', id: b.id, count: 5 });
        return;
      }
      if (started === b.id && ctx.st.placement?.defId === b.id && !ctx.st.placement.ghosts.length) ctx.emit({ t: 'SetMode', mode: 'normal' });
      started = null;
      ctx.infoCardForDef(b.id, e.hx, e.hy);
    },
    scroll(rows) {
      ctx.emit({ t: 'SidebarScroll', delta: rows });
    },
  };
}
