// Sidebar cameos (§18.3, §19.2: 56×40, one per buildable) and the scrolling cameo grid used by both
// the desktop/tablet sidebar and the phone build panel (§18.4).
//
// Cameo states (§18.3): available · producing (dithered clock wipe + %) · queued ×N badge · placing
// (yellow frame while the ghost follows the cursor) · disabled (dithered grey + tooltip reason) ·
// hotkey letter in the corner · ON HOLD when the category queue is paused.
//
// Cells are pooled (one per visible slot); scrolling or switching tabs only re-points them.
import { MATERIAL_SHORT, type Cost, type MaterialId } from '@fallpoint/shared';
import { cameoKey } from '@fallpoint/shared/art/index';
import { P, type RampDef } from '@fallpoint/shared/data/palette';
import type { BuildableView, QueueView } from '@fallpoint/shared/net/index';
import { Container, Graphics, Sprite } from 'pixi.js';
import { getArt } from '../assets/art';
import { defDesc, defName, type HudCtx } from './context';
import { cameoModel, emptyCameo, fmtInt, wipeStep, type CameoModel } from './model';
import { INK, STYLE, Solid, drawOutline, drawPanel } from './panel';
import { Region, Z_BUTTON, type HudPointerEvent, type RegionSet, type TooltipSpec } from './regions';
import { PixelText } from './text';
import { WIPE_STEPS, ditherTexture, wipeTexture } from './textures';
import { CAMEO_H, CAMEO_W, cellAt, cellRect, type GridSpec, type Rect } from './layout';

/** "$500 Cu40 Fe20" (cost in whole units). */
export function costText(c: Cost): string {
  const parts: string[] = [];
  if (c.cash) parts.push(`$${fmtInt(c.cash)}`);
  if (c.materials) for (const [k, v] of Object.entries(c.materials)) if (v) parts.push(`${MATERIAL_SHORT[k as MaterialId] ?? k}${v}`);
  return parts.length ? parts.join(' ') : 'FREE';
}

/** Tooltip / info-card lines for a buildable (§18.3 tooltip with disabled reason). */
export function buildableTooltip(b: BuildableView): TooltipSpec {
  const lines: { text: string; color?: number }[] = [{ text: costText(b.cost), color: b.afford ? INK.accent : INK.bad }];
  if (b.hotkey) lines.push({ text: `HOTKEY ${b.hotkey}`, color: INK.dim });
  if (b.reason) lines.push({ text: b.reason, color: INK.bad });
  const d = defDesc(b.id);
  if (d) lines.push({ text: d, color: INK.text });
  return { title: defName(b.id), lines };
}

// ------------------------------------------------------------------------------------------ cell
export class CameoCell {
  readonly view = new Container();
  private readonly base = new Sprite();
  private readonly fallback = new Graphics();
  private readonly fallbackName = new PixelText({ color: INK.text, align: 'center' });
  private readonly dim = new Sprite(ditherTexture(CAMEO_W, CAMEO_H, P.ink));
  private readonly wipe = new Sprite();
  private readonly pct = new PixelText({ color: INK.white, shadow: P.ink, align: 'center' });
  private readonly hold = new PixelText({ color: INK.warn, shadow: P.ink, align: 'center' });
  private readonly hotBg = new Solid(P.ink);
  private readonly hot = new PixelText({ color: INK.accent });
  private readonly countBg = new Solid(P.ink);
  private readonly count = new PixelText({ color: INK.white, align: 'right' });
  private readonly frame = new Graphics();
  private def = '';
  private rampId = -2;
  private key = -1;

  constructor() {
    this.view.eventMode = 'none';
    this.view.addChild(this.fallback, this.fallbackName, this.base, this.wipe, this.dim, this.pct, this.hold, this.hotBg, this.hot, this.countBg, this.count, this.frame);
    this.fallbackName.position.set(CAMEO_W >> 1, 16);
    this.pct.position.set(CAMEO_W >> 1, 12);
    this.hold.position.set(CAMEO_W >> 1, 20);
    this.hot.position.set(1, 1);
    this.hold.setText('ON HOLD');
  }

  setDef(def: string, ramp: RampDef): void {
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
    } else {
      drawPanel(this.fallback, 0, 0, CAMEO_W, CAMEO_H, STYLE.button);
      this.fallbackName.setText(defName(def).toUpperCase().slice(0, 9));
    }
  }

  /** Apply a cameo model; `hover` draws the white hover frame. Cheap when nothing changed. */
  apply(m: CameoModel, hover: boolean, blink: boolean): void {
    const step = m.producing ? wipeStep(m.progress, WIPE_STEPS) : -1;
    const pctv = m.producing ? Math.floor(m.progress / 10) : -1;
    // Numeric change key (no per-frame string building).
    const flags = (m.disabled ? 1 : 0) | (m.placing ? (blink ? 4 : 2) : 0) | (hover ? 8 : 0) | (m.paused ? 16 : 0);
    const key = (((flags * 64 + step + 1) * 256 + Math.min(255, m.count)) * 128 + pctv + 1) * 256 + (m.hotkey.charCodeAt(0) || 0);
    if (key === this.key) return;
    this.key = key;
    this.dim.visible = m.disabled;
    this.wipe.visible = m.producing;
    if (m.producing) this.wipe.texture = wipeTexture(CAMEO_W, CAMEO_H, step);
    this.pct.setText(m.producing ? `${Math.floor(m.progress / 10)}%` : '');
    this.hold.visible = m.paused;
    // Hotkey letter on an ink chip in the top-left corner.
    this.hot.setText(m.hotkey, m.disabled ? INK.dim : INK.accent);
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
}

// ------------------------------------------------------------------------------------------ grid
export interface CameoGridHandlers {
  press?(b: BuildableView, e: HudPointerEvent): void;
  tap?(b: BuildableView, e: HudPointerEvent): void;
  longPress?(b: BuildableView, e: HudPointerEvent): void;
  /** Grid dragged by whole rows (+1 = scroll down). */
  scroll(rows: number): void;
}

export class CameoGrid {
  readonly view = new Container();
  readonly region: Region;
  private cells: CameoCell[] = [];
  private spec: GridSpec = { x: 0, y: 0, cols: 1, rows: 1, cellW: CAMEO_W, cellH: CAMEO_H, gap: 2 };
  items: BuildableView[] = [];
  scroll = 0;
  private readonly models: CameoModel[] = [];
  private dragAcc = 0;
  private hoverIndex = -1;
  private readonly tmp: Rect = { x: 0, y: 0, w: 0, h: 0 };
  /** Item pressed by the current gesture. */
  private pressed: BuildableView | null = null;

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
          if (this.pressed) this.h.press?.(this.pressed, e);
        },
        tap: (e) => {
          // Snapshots replace the BuildableView objects, so compare ids across press → release.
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
        tooltip: () => (this.hoverIndex >= 0 && this.items[this.hoverIndex] ? buildableTooltip(this.items[this.hoverIndex]) : null),
      }),
    );
    this.region.z = Z_BUTTON;
  }

  layout(spec: GridSpec): void {
    this.spec = spec;
    const n = spec.cols * spec.rows;
    while (this.cells.length < n) {
      const c = new CameoCell();
      this.cells.push(c);
      this.view.addChild(c.view);
    }
    for (let i = 0; i < this.cells.length; i++) this.cells[i].view.visible = false;
    this.region.set(spec.x, spec.y, spec.cols * (spec.cellW + spec.gap) - spec.gap, spec.rows * (spec.cellH + spec.gap) - spec.gap);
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

  itemAt(hx: number, hy: number): BuildableView | null {
    const i = cellAt(this.spec, hx, hy, this.scroll, this.items.length);
    return i >= 0 ? this.items[i] : null;
  }

  /** Hovered cell (desktop pointer) for the hover frame and tooltip; pass NaN when not hovering. */
  setHover(hx: number, hy: number): void {
    this.hoverIndex = Number.isNaN(hx) ? -1 : cellAt(this.spec, hx, hy, this.scroll, this.items.length);
  }

  /** Re-point the pooled cells at `items` (scrolled) and apply their states. */
  update(items: BuildableView[], scroll: number, queues: readonly QueueView[], placingDef: string | null, ramp: RampDef, blink: boolean, setVisible = true): void {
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
      cell.setDef(b.id, ramp);
      const m = (this.models[slot] ??= emptyCameo());
      cameoModel(b, queues, placingDef, m);
      cell.apply(m, idx === this.hoverIndex, blink);
    }
  }
}

// ------------------------------------------------------------------------------------------ gestures
/**
 * Cameo gestures shared by the sidebar and the phone build panel (§17.3, §17.4, §18.3):
 *  - press (LMB / finger) on an enabled structure → Build (placement starts at once, so the tablet
 *    "drag a cameo onto the map" gesture works: the input module places where the finger lifts);
 *  - tap a unit → queue 1 (Shift = 5), RMB → cancel 1; RMB on the placing structure → stop placing;
 *  - long-press (touch) → info card (phone units: queue 5 instead, §17.4); a placement started by that
 *    same press is withdrawn so "long-press = info" doesn't leave a ghost behind;
 *  - touch tap on a disabled cameo → info card with the reason (no hover tooltips on touch);
 *  - drag inside the grid → scroll by whole rows (SidebarScroll);
 *  - drag a structure cameo out over the game view and release → PlacePlan there (tablet, §17.3).
 */
export function cameoGestures(ctx: HudCtx, phone: boolean, onPick?: (b: BuildableView) => void): CameoGridHandlers {
  let started: string | null = null;
  return {
    press(b, e) {
      started = null;
      onPick?.(b);
      if (b.kind === 'structure' && e.button === 0 && b.enabled) {
        ctx.emit({ t: 'Build', id: b.id });
        started = b.id;
      }
    },
    tap(b, e) {
      if (!b.enabled && e.touch) {
        ctx.infoCardForDef(b.id, e.hx, e.hy);
        return;
      }
      if (b.kind === 'unit') {
        if (e.button === 2) ctx.emit({ t: 'Build', id: b.id, cancel: true });
        else ctx.emit({ t: 'Build', id: b.id, count: e.shift ? 5 : 1 });
      } else if (e.button === 2 && ctx.st.placement?.defId === b.id) ctx.emit({ t: 'SetMode', mode: 'normal' });
    },
    longPress(b, e) {
      // Touch only: a slow mouse click must not swap a placement for the info card (desktop has tooltips).
      if (!e.touch) return;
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
