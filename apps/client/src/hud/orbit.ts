// Drop-phase HUD (§4.1 Orbital View) and the landing letterbox (§4.4). HudImpl builds it in place of the normal
// HUD while orbitPhase(view) is set, like a layout kind of its own.
//
// Drop: one opaque panel (a column right of the map on wide canvases, a strip under it on tall ones; layout.ts
// orbitLayout) with SELECT LANDING ZONE, the countdown at 2× (red for the last 5 s), the pick status, RANDOM SPOT
// and LOCK IN (R / Space on a keyboard), a legend for the map's overlay and a hint; pause / speed / menu in a
// corner. The map is the renderer's Orbital View (render/orbit.ts), which the controller fits into the rest of the
// canvas.
// Landing: the panel goes; ink letterbox bars with a dithered inner edge slide in and frame the pod's fall like a
// short cutscene, captioned LANDING, or CONTESTED DROP — REROUTED in red when the resolution moved your pick (§4.3).
import { P, paletteRGB } from '@fallpoint/shared/data/palette';
import { Container, Graphics, Sprite } from 'pixi.js';
import { orbitPhase, shownPick, type ShownPick } from '../game/drop';
import type { HudCtx } from './context';
import type { OrbitLayout } from './layout';
import { fmtClock, secondsUntil } from './model';
import { INK, STYLE } from './panel';
import { FONT_METRICS, PixelText, textWidth, wrapWidth, type TextSegment } from './text';
import { ditherTexture } from './textures';
import { ClockControls } from './topbar';
import { PanelBox, type Button } from './widgets';

/** The countdown turns red for the last few seconds (§4.1). */
export const ORBIT_URGENT_SEC = 5;
/** Letterbox slide-in at the start of the landing (ms). */
export const LETTERBOX_IN_MS = 250;
/** Legend swatch size (HUD px). */
const SWATCH = 7;

/** Pick status line (§4.1). */
export function orbitStatus(pick: ShownPick | null): TextSegment {
  if (!pick) return { text: 'NO SPOT PICKED', color: INK.dim };
  return pick.locked ? { text: 'LOCKED IN', color: INK.good } : { text: 'SPOT PICKED', color: INK.info };
}

/** Landing caption (§4.4; a rerouted pick in red, §4.3 rule 4). */
export function landingCaption(rerouted: boolean): TextSegment {
  return rerouted ? { text: 'CONTESTED DROP \u2014 REROUTED', color: INK.bad } : { text: 'LANDING', color: INK.white };
}

/**
 * The drop panel's hint: the fullest wording that fits `lines` lines of `w` HUD px (§4.3: locked picks are placed
 * first, earliest lock first; no pick at all lands as far from everyone as the map allows).
 */
export function orbitHint(touch: boolean, w: number, lines: number): string[] {
  if (lines <= 0 || w <= 0) return [];
  const act = touch ? 'TAP' : 'CLICK';
  const keys = touch ? '' : ' SPACE: LOCK IN. R: RANDOM.';
  const variants = [
    `${act} THE MAP TO PICK WHERE YOUR CORE LANDS.${keys} LOCKED PICKS ARE PLACED FIRST, EARLIEST FIRST. NO PICK: YOU LAND FAR FROM EVERYONE.`,
    `${act} THE MAP TO PICK A SPOT.${keys} LOCKED PICKS ARE PLACED FIRST.`,
    `${act} THE MAP TO PICK A SPOT.${keys}`,
    `${act} THE MAP TO PICK A SPOT.`,
    `${act} THE MAP.`,
  ];
  for (const v of variants) {
    const out = wrapWidth(v, w);
    if (out.length <= lines) return out;
  }
  return wrapWidth(variants[variants.length - 1], w).slice(0, lines);
}

/** Letterbox bar height at `ageMs` into the landing (slides in, then holds). */
export function letterboxH(barH: number, ageMs: number): number {
  if (ageMs <= 0) return 0;
  const t = Math.min(1, ageMs / LETTERBOX_IN_MS);
  return Math.round(barH * (1 - (1 - t) * (1 - t)));
}

export class OrbitHud {
  private readonly root = new Container();
  private readonly drop = new Container();
  private readonly bars = new Graphics();
  private readonly barEdgeTop = new Sprite();
  private readonly barEdgeBottom = new Sprite();
  private readonly panel: PanelBox;
  private readonly title = new PixelText({ color: INK.accent });
  private readonly timerBox = new Container();
  private readonly timer = new PixelText({ font: 'header', color: INK.white });
  private readonly status = new PixelText({ color: INK.dim });
  private readonly legend = new Container();
  private readonly legendSwatches = new Graphics();
  private readonly legendOk = new PixelText({ color: INK.text });
  private readonly legendBad = new PixelText({ color: INK.text });
  private readonly hint = new PixelText({ color: INK.dim });
  private readonly random: Button;
  private readonly lock: Button;
  private readonly controls: ClockControls;
  private readonly captionBig = new PixelText({ font: 'header', color: INK.white, shadow: P.ink, align: 'center' });
  private readonly captionSmall = new PixelText({ color: INK.white, shadow: P.ink, align: 'center' });
  private readonly pick: ShownPick = { x: 0, y: 0, locked: false };
  private l: OrbitLayout | null = null;
  /** When the landing began here (ms; −1 = not landing). */
  private landT0 = -1;
  private barKey = -1;
  private secs = -2;
  private captionKey = '';

  constructor(private readonly ctx: HudCtx) {
    const base = ctx.layers.base;
    this.root.eventMode = 'none';
    this.drop.eventMode = 'none';
    this.panel = new PanelBox(ctx.regions, 'orbit-panel', STYLE.panel);
    this.root.addChild(this.bars, this.barEdgeTop, this.barEdgeBottom, this.panel.view, this.drop);
    base.addChild(this.root);
    this.timerBox.scale.set(2);
    this.timerBox.addChild(this.timer);
    this.legend.addChild(this.legendSwatches, this.legendOk, this.legendBad);
    this.legendOk.setText('CAN LAND');
    this.legendBad.setText('NO LANDING');
    this.title.setText('SELECT LANDING ZONE');
    this.drop.addChild(this.title, this.timerBox, this.status, this.legend, this.hint);
    this.random = ctx.button(this.drop, {
      name: 'orbit-random',
      label: 'RANDOM SPOT',
      hotkey: '',
      tap: () => {
        if (!this.random.disabled) ctx.emit({ t: 'DropRandom' });
      },
      tooltip: () => ({ title: 'RANDOM SPOT', lines: [{ text: 'Any spot where your Core may land.', color: INK.dim }] }),
    });
    this.lock = ctx.button(this.drop, {
      name: 'orbit-lock',
      label: 'LOCK IN',
      hotkey: '',
      tap: () => {
        // Button.disabled is only a look; LOCKED (active) is final.
        if (!this.lock.disabled && !this.lock.active) ctx.emit({ t: 'DropLock' });
      },
      tooltip: () => ({ title: 'LOCK IN', lines: [{ text: 'Locked picks are placed first, earliest first.', color: INK.dim }] }),
    });
    this.controls = new ClockControls(ctx, base, true);
    base.addChild(this.captionBig, this.captionSmall);
    this.barEdgeTop.eventMode = 'none';
    this.barEdgeBottom.eventMode = 'none';
  }

  layout(l: OrbitLayout): void {
    this.l = l;
    this.panel.set(l.panel);
    this.title.setAlign(l.title.align);
    this.title.position.set(l.title.x, l.title.y);
    this.timer.setAlign(l.timer.align);
    this.timerBox.position.set(l.timer.x, l.timer.y);
    this.status.setAlign(l.status.align);
    this.status.position.set(l.status.x, l.status.y);
    this.random.setRect(l.random);
    this.lock.setRect(l.lock);
    this.random.setHotkey(l.touch ? '' : 'R');
    this.lock.setHotkey(l.touch ? '' : 'SPACE');
    this.layoutLegend(l);
    this.hint.setAlign(l.hint.align);
    this.hint.setText(orbitHint(l.touch, l.hint.w, l.hint.lines).join('\n'));
    this.hint.position.set(l.hint.x, l.hint.y);
    this.controls.layout(l.controls);
    this.barKey = -1;
    this.captionKey = '';
  }

  /** Swatches drawn like the map's overlay: a sky checker (may land) and a red hatch (may not). */
  private layoutLegend(l: OrbitLayout): void {
    const g = this.legendSwatches;
    g.clear();
    const lh = FONT_METRICS.body.lineH;
    const okW = SWATCH + 3 + textWidth('CAN LAND');
    const badW = SWATCH + 3 + textWidth('NO LANDING');
    let ox: number;
    let oy: number;
    let bx: number;
    let by: number;
    if (l.legend.lines >= 2) {
      // Two lines, centred as a block.
      const w = Math.max(okW, badW);
      ox = l.legend.align === 'center' ? l.legend.x - Math.floor(w / 2) : l.legend.x;
      oy = l.legend.y;
      bx = ox;
      by = oy + lh + 2;
    } else {
      ox = l.legend.align === 'center' ? l.legend.x - Math.floor((okW + 10 + badW) / 2) : l.legend.x;
      oy = l.legend.y;
      bx = ox + okW + 10;
      by = oy;
    }
    const sy = -1; // swatches sit one pixel above the cap line (7-px glyphs, 7-px swatch)
    this.swatch(g, ox, oy + sy, true);
    this.swatch(g, bx, by + sy, false);
    this.legendOk.position.set(ox + SWATCH + 3, oy);
    this.legendBad.position.set(bx + SWATCH + 3, by);
  }

  private swatch(g: Graphics, x: number, y: number, ok: boolean): void {
    // Ground (slate), with the map's patterns: sparse sky checker / darkened ground under a red hatch.
    g.rect(x, y, SWATCH, SWATCH).fill(paletteRGB(ok ? P.slate : P.night));
    const lit = paletteRGB(ok ? P.sky : P.red);
    for (let py = 0; py < SWATCH; py++) {
      for (let px = 0; px < SWATCH; px++) {
        const on = ok ? (py & 1) === 0 && ((px + (py >> 1)) & 1) === 0 : (px + py) % 3 === 0;
        if (on) g.rect(x + px, y + py, 1, 1).fill(lit);
      }
    }
  }

  update(now: number): void {
    const l = this.l;
    const c = this.ctx.client;
    const v = c.view;
    const phase = orbitPhase(v);
    if (!l || !v || !phase) return;
    const drop = v.you.drop!;
    const dropping = phase === 'drop';
    this.drop.visible = dropping;
    if (!dropping && this.panel.view.visible) this.panel.set(null);
    else if (dropping && !this.panel.view.visible) this.panel.set(l.panel);
    this.random.setVisible(dropping);
    this.lock.setVisible(dropping);
    this.controls.update();

    if (dropping) {
      this.landT0 = -1;
      this.setBars(0);
      this.captionBig.visible = false;
      this.captionSmall.visible = false;
      const secs = secondsUntil(drop.endTick, v.tick);
      if (secs !== this.secs) {
        this.secs = secs;
        this.timer.setText(fmtClock(Math.max(0, secs)), secs <= ORBIT_URGENT_SEC ? INK.bad : INK.white);
      }
      const pick = shownPick(this.ctx.st.drop, drop, this.pick);
      const s = orbitStatus(pick);
      this.status.setText(s.text, s.color);
      const locked = !!pick && pick.locked;
      this.lock.disabled = !pick;
      this.lock.active = locked;
      this.lock.setLabel(locked ? 'LOCKED' : 'LOCK IN');
      this.random.disabled = locked;
      return;
    }

    // Landing: letterbox + caption.
    if (this.landT0 < 0) this.landT0 = now;
    const h = letterboxH(l.barH, now - this.landT0);
    this.setBars(h);
    const cap = landingCaption(!!drop.land?.rerouted);
    const big = textWidth(cap.text, 'header') <= l.canvas.W - 12;
    const key = `${cap.text}|${big}|${h}`;
    if (key !== this.captionKey) {
      this.captionKey = key;
      const t = big ? this.captionBig : this.captionSmall;
      const other = big ? this.captionSmall : this.captionBig;
      other.visible = false;
      t.setText(cap.text, cap.color);
      const capH = FONT_METRICS[t.font].capH;
      t.position.set(Math.floor(l.canvas.W / 2), l.canvas.H - h + Math.floor((h - capH) / 2));
      t.visible = h >= capH + 2;
    }
  }

  /** Letterbox bars of height h (0 hides them), with a one-row dithered inner edge. */
  private setBars(h: number): void {
    const l = this.l!;
    if (h === this.barKey) return; // layout() resets the key
    this.barKey = h;
    const g = this.bars;
    g.clear();
    const on = h > 0;
    this.barEdgeTop.visible = on;
    this.barEdgeBottom.visible = on;
    if (!on) return;
    const { W, H } = l.canvas;
    const ink = paletteRGB(P.ink);
    g.rect(0, 0, W, h).fill(ink);
    g.rect(0, H - h, W, h).fill(ink);
    const edge = ditherTexture(W, 1, P.ink);
    this.barEdgeTop.texture = edge;
    this.barEdgeTop.position.set(0, h);
    this.barEdgeBottom.texture = edge;
    this.barEdgeBottom.position.set(0, H - h - 1);
  }

  destroy(): void {
    this.root.destroy({ children: true });
    this.captionBig.destroy({ children: true });
    this.captionSmall.destroy({ children: true });
  }
}
