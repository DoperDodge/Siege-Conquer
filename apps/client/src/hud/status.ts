// The status strip and the Exile's arrow (D-CLIENT-33; rules in game/status.ts).
//
//   StatusStrip: one panel per state of yours under way (Exile §13.5, Core Relaunch §13.8, salvage §13.4), stacked
//   under the top bar in the row §18.2 gives timers: its name, the time left or the share done, a line saying what to
//   do, and a bar. A tap looks there (the nearest Derelict Core, the landing spot, the derelict). While any shows, the
//   alerts start under it (index.ts, layout.ts feedAnchors).
//   ExileArrow: an Exile has lost its base and with it the radar (§18.3), so an arrow circling the commander points to
//   the nearest open Derelict Core, with its distance in tiles, until that site comes into view.
import { PX_PER_TILE } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { Container, Sprite } from 'pixi.js';
import { commanderPos, exileTarget, statusRows, type ExileSite, type StatusRow, type StatusTone } from '../game/status';
import { firstFit } from './actions';
import type { HudCtx } from './context';
import { overlaps, type Rect, type StatusAnchor } from './layout';
import { INK, STYLE, Solid } from './panel';
import { Z_PANEL } from './regions';
import { FONT_METRICS, PixelText, fitWidth, textWidth } from './text';
import { arrowTexture } from './textures';
import { PanelBox } from './widgets';

const PAD = 4;
const TITLE_Y = 3;
const SUB_Y = TITLE_Y + FONT_METRICS.header.capH + 2;
const BAR_Y = SUB_Y + FONT_METRICS.body.capH + 2;
const BAR_H = 3;
/** One status row: title line, sub-line and bar inside the panel's 2-px border. */
export const STATUS_ROW_H = BAR_Y + BAR_H + 3;
const ROW_GAP = 1;

const toneInk = (t: StatusTone): number => (t === 'bad' ? INK.bad : t === 'warn' ? INK.warn : t === 'good' ? INK.good : INK.info);

/** HUD px `n` status rows take (0 for none). */
export function statusHeight(n: number): number {
  return n > 0 ? n * STATUS_ROW_H + (n - 1) * ROW_GAP : 0;
}

class StatusRowView {
  private readonly bg: PanelBox;
  private readonly title = new PixelText({ font: 'header' });
  private readonly value = new PixelText({ font: 'header', align: 'right' });
  private readonly sub = new PixelText({ color: INK.text });
  private readonly track = new Solid(P.ink);
  private readonly fill = new Solid(P.ink);
  private readonly parts: Container[];
  private readonly rect: Rect = { x: 0, y: 0, w: 0, h: STATUS_ROW_H };
  private look: StatusRow['look'] = null;

  constructor(ctx: HudCtx, parent: Container, slot: number) {
    this.bg = new PanelBox(ctx.regions, `status-${slot}`, STYLE.panel, Z_PANEL, {
      tap: () => this.look && ctx.emit({ t: 'PanTo', x: this.look.x, y: this.look.y }),
      tooltip: () => (this.look ? { title: 'LOOK THERE' } : null),
    });
    this.parts = [this.title, this.value, this.sub, this.track, this.fill];
    parent.addChild(this.bg.view, ...this.parts);
  }

  hide(): void {
    if (!this.title.visible) return;
    this.bg.set(null);
    for (const p of this.parts) p.visible = false;
  }

  show(r: StatusRow, x: number, y: number, w: number, blinkOff: boolean): void {
    const box = this.rect;
    box.x = x;
    box.y = y;
    box.w = w;
    this.bg.set(box);
    this.look = r.look;
    const iw = w - 2 * PAD;
    this.title.visible = this.value.visible = this.sub.visible = true;
    this.value.setText(r.value, r.urgent && !blinkOff ? INK.bad : INK.white);
    this.title.setText(fitWidth(r.title, iw - textWidth(r.value, 'header') - PAD, 'header'), toneInk(r.tone));
    this.sub.setText(firstFit([r.sub, r.brief], iw));
    this.title.position.set(x + PAD, y + TITLE_Y);
    this.value.position.set(x + w - PAD, y + TITLE_Y);
    this.sub.position.set(x + PAD, y + SUB_Y);
    this.track.place(x + PAD, y + BAR_Y, r.bar < 0 ? 0 : iw, BAR_H);
    this.fill.setColor(toneInk(r.barTone));
    this.fill.place(x + PAD, y + BAR_Y, Math.round(iw * Math.min(1, Math.max(0, r.bar))), BAR_H);
  }
}

export class StatusStrip {
  private readonly view = new Container();
  private readonly views: StatusRowView[] = [];
  private readonly rows: StatusRow[] = [];
  private anchor: StatusAnchor | null = null;
  /** HUD px the strip takes now (0 = nothing under way). */
  height = 0;

  constructor(private readonly ctx: HudCtx) {
    this.view.eventMode = 'none';
    ctx.layers.base.addChild(this.view);
  }

  /** Where the strip goes (null: nowhere, e.g. the Orbital View). */
  layout(a: StatusAnchor | null): void {
    this.anchor = a;
  }

  update(now: number): void {
    const a = this.anchor;
    const rows = statusRows(this.ctx.client, this.rows);
    const n = a ? rows.length : 0;
    while (this.views.length < n) this.views.push(new StatusRowView(this.ctx, this.view, this.views.length));
    // The Exile's last seconds blink red and white (steady red when flashing is reduced).
    const blinkOff = !this.ctx.st.settings.reduceFlashing && (Math.floor(now / 250) & 1) === 1;
    for (let i = 0; i < this.views.length; i++) {
      if (a && i < n) this.views[i].show(rows[i], a.x, a.y + i * (STATUS_ROW_H + ROW_GAP), a.w, blinkOff);
      else this.views[i].hide();
    }
    this.height = statusHeight(n);
  }
}

// ------------------------------------------------------------------------------------------ the Exile's arrow
/** Which eighth of a turn, clockwise from east with y down, the vector (dx, dy) points to. */
export function arrowDir(dx: number, dy: number): number {
  return (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
}

const inside = (a: Rect, x: number, y: number) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h;

/**
 * Where the arrow to `site` (its footprint) sits and points (HUD px): `r` px from `from` (the commander; the middle of
 * `area` when it is off screen), kept inside `area`. Null once any of the site shows in `area`: no arrow needed.
 */
export function arrowSpot(from: { x: number; y: number } | null, site: Rect, area: Rect, r: number): { x: number; y: number; dir: number } | null {
  if (overlaps(area, site)) return null;
  const to = { x: site.x + site.w / 2, y: site.y + site.h / 2 };
  const c = from && inside(area, from.x, from.y) ? from : { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  const dx = to.x - c.x;
  const dy = to.y - c.y;
  const d = Math.hypot(dx, dy) || 1;
  return {
    x: Math.min(area.x + area.w, Math.max(area.x, c.x + (dx / d) * r)),
    y: Math.min(area.y + area.h, Math.max(area.y, c.y + (dy / d) * r)),
    dir: arrowDir(dx, dy),
  };
}

export class ExileArrow {
  private readonly view = new Container();
  private readonly arrow = new Sprite();
  private readonly chip = new Solid(P.ink);
  private readonly label = new PixelText({ color: P.aquaLight, align: 'center' });
  private area: Rect | null = null;
  private readonly from = { x: 0, y: 0 };
  private readonly site: Rect = { x: 0, y: 0, w: 0, h: 0 };

  constructor(private readonly ctx: HudCtx) {
    this.view.eventMode = 'none';
    this.view.visible = false;
    this.view.addChild(this.arrow, this.chip, this.label);
    // Under every panel: it belongs to the game view.
    ctx.layers.base.addChildAt(this.view, 0);
  }

  /** The part of the game view the HUD leaves clear (null: no arrow, e.g. in the Orbital View). */
  layout(area: Rect | null): void {
    this.area = area;
  }

  /** The arrow now (tests): where it is, where it points and its label; null while hidden. */
  get shown(): { x: number; y: number; label: string } | null {
    return this.view.visible ? { x: this.arrow.x, y: this.arrow.y, label: this.label.text } : null;
  }

  /** `banner`: the banner's text on screen, if any; an arrow it would cover waits for it to go. */
  update(now: number, banner: Rect | null = null): void {
    const { client } = this.ctx;
    const t = this.area ? exileTarget(client) : null;
    const spot = t && this.spot(t.site, now);
    this.view.visible = !!spot;
    if (!t || !spot) return;
    const tex = arrowTexture(spot.dir, P.aquaLight);
    const { width: w, height: h } = tex.frame;
    const x = Math.round(spot.x - w / 2);
    const y = Math.round(spot.y - h / 2);
    this.arrow.texture = tex;
    this.arrow.position.set(x, y);
    this.label.setText(`${t.tiles}`);
    const lw = this.label.textW + 2;
    const lx = Math.round(spot.x) - (lw >> 1);
    this.chip.place(lx, y + h, lw, FONT_METRICS.body.capH + 2);
    this.label.position.set(lx + (lw >> 1), y + h + 1);
    const bx = Math.min(x, lx);
    this.view.visible = !banner || !overlaps(banner, { x: bx, y, w: Math.max(x + w, lx + lw) - bx, h: h + FONT_METRICS.body.capH + 2 });
  }

  private spot(s: ExileSite, now: number): { x: number; y: number; dir: number } | null {
    const ctx = this.ctx;
    const site = this.site;
    if (!ctx.worldToHud(s.tx * PX_PER_TILE, s.ty * PX_PER_TILE, site)) return null; // Tactical View marks the sites on the map
    site.w = s.w * PX_PER_TILE * ctx.worldScale();
    site.h = s.h * PX_PER_TILE * ctx.worldScale();
    const id = ctx.client.view?.you.commanderId ?? 0;
    const at = ctx.client.interpolatedPos(id, now, this.from) ?? commanderPos(ctx.client);
    const from = at && ctx.worldToHud(at.x, at.y, this.from);
    // Clear of the ship at any zoom; it nudges outward twice a second.
    const r = 18 + Math.round(16 * ctx.worldScale()) + (Math.floor(now / 250) & 1);
    return arrowSpot(from, site, this.area!, r);
  }
}
