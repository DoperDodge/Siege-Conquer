// Popups and overlays (§17.3, §18.1, §18.3, §18.7): the desktop hover tooltip (with disabled reasons),
// the long-press info card (unit / structure / cameo, state.infoCard), the floating virtual joystick
// (state.joystick, touch flight §17.3) and the scoreboard (Tab, state.overlays.scoreboard).
//
// All drawn in HUD px with bitmap fonts and 9-slice panels (§19.1). Text is rebuilt at most a few times
// a second (tooltips / info card at 4 Hz, scoreboard at 2 Hz), never per frame.
import { factionDef, hasStructureDef, hasUnitDef, relicDef, structureDef, unitDef } from '@fallpoint/shared';
import { SF, sideOf, type StructureView, type UnitView } from '@fallpoint/shared/net/index';
import { Container, Graphics, Sprite } from 'pixi.js';
import { cutOff } from '../game/drivers';
import { pct } from '../game/postmatch';
import { isPowerId, spcPowers } from '../game/powers';
import type { ClientState } from '../game/state';
import { territoryOf } from '../game/territory';
import { buildableTooltip, powerTooltip } from './cameos';
import { defDesc, defName, type HudCtx } from './context';
import { toHud, type Rect } from './layout';
import { fmtInt } from './model';
import { batteryNote, boostNote, buildingNote, holdingsText, menNote } from './notes';
import { INK, STYLE, drawPanel } from './panel';
import { Z_POPUP, type Region, type TooltipSpec } from './regions';
import { FONT_METRICS, PixelText, fitWidth, wrapWidth } from './text';
import { joystickBase, joystickKnob } from './textures';
import { PanelBox } from './widgets';

const PAD = 4;
const BODY_LINE = FONT_METRICS.body.capH + 2;
const HEAD_LINE = FONT_METRICS.header.capH + 3;

/** Title (header font) + wrapped body lines; pooled glyph containers. */
class TextCard {
  readonly view = new Container();
  readonly title = new PixelText({ font: 'header', color: INK.white });
  private readonly lines: PixelText[] = [];
  private used = 0;
  w = 0;
  h = 0;

  constructor() {
    this.view.eventMode = 'none';
    this.view.addChild(this.title);
  }

  /** Lay out a spec wrapped to `maxW`; returns the content size (without padding). */
  set(spec: TooltipSpec, maxW: number): void {
    this.title.setText(spec.title.toUpperCase());
    let w = this.title.textW;
    let y = HEAD_LINE;
    let n = 0;
    for (const l of spec.lines ?? []) {
      for (const part of wrapWidth(l.text, maxW)) {
        let t = this.lines[n];
        if (!t) {
          t = new PixelText({ color: INK.text });
          this.lines.push(t);
          this.view.addChild(t);
        }
        t.visible = true;
        t.setText(part, l.color ?? INK.text);
        t.position.set(0, y);
        if (t.textW > w) w = t.textW;
        y += BODY_LINE;
        n++;
      }
    }
    for (let i = n; i < this.used; i++) this.lines[i].visible = false;
    this.used = n;
    this.w = Math.min(maxW, w);
    this.h = n ? y - 2 : FONT_METRICS.header.capH;
  }
}

// ------------------------------------------------------------------------------------------ tooltip
/** Desktop hover tooltip: appears after TOOLTIP_DELAY_MS over a region with a `tooltip` handler. */
export class Tooltip {
  private readonly view = new Container();
  private readonly bg = new Graphics();
  private readonly card = new TextCard();
  private region: Region | null = null;
  private refreshAt = 0;
  private bw = 0;
  private bh = 0;

  constructor(private readonly ctx: HudCtx) {
    this.view.eventMode = 'none';
    this.view.visible = false;
    this.view.addChild(this.bg, this.card.view);
    this.card.view.position.set(PAD, PAD);
    ctx.layers.overlay.addChild(this.view);
  }

  hide(): void {
    this.view.visible = false;
    this.region = null;
  }

  /** `region` is the hovered region when its tooltip is due, else null. */
  update(now: number, region: Region | null, hx: number, hy: number): void {
    if (!region || !region.tooltip || Number.isNaN(hx)) {
      this.hide();
      return;
    }
    if (region !== this.region || now >= this.refreshAt) {
      this.region = region;
      this.refreshAt = now + 250;
      const spec = region.tooltip();
      if (!spec) {
        this.view.visible = false;
        return;
      }
      this.card.set(spec, 150);
      const w = this.card.w + 2 * PAD;
      const h = this.card.h + 2 * PAD;
      if (w !== this.bw || h !== this.bh) {
        this.bw = w;
        this.bh = h;
        this.bg.clear();
        drawPanel(this.bg, 0, 0, w, h, STYLE.tooltip);
      }
    }
    if (!this.view.visible && this.bw === 0) return;
    this.view.visible = true;
    // Below-right of the pointer, flipped to stay inside the HUD canvas.
    const g = this.ctx.geom;
    let x = Math.floor(hx) + 8;
    let y = Math.floor(hy) + 12;
    if (x + this.bw > g.W - 2) x = Math.floor(hx) - this.bw - 4;
    if (y + this.bh > g.H - 2) y = Math.floor(hy) - this.bh - 4;
    this.view.position.set(Math.max(2, x), Math.max(2, y));
  }
}

// ------------------------------------------------------------------------------------------ info card
/**
 * Long-press info card (§17.3 "long-press = info"): for a cameo (defId: cost, hotkey, description,
 * disabled reason), an entity (id: owner, HP, state, description) or anything with a tooltip. Anchored above the finger,
 * clamped to the canvas; any pointerdown dismisses it (index.ts). It blocks the pointer while shown.
 */
export class InfoCard {
  private readonly view = new Container();
  private readonly bg: PanelBox;
  private readonly card = new TextCard();
  private shown: object | null = null;
  private refreshAt = 0;
  private readonly r: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private readonly pt = { x: 0, y: 0 };

  constructor(private readonly ctx: HudCtx) {
    this.bg = new PanelBox(ctx.regions, 'info-card', STYLE.tooltip, Z_POPUP);
    this.view.eventMode = 'none';
    this.view.addChild(this.bg.view, this.card.view);
    ctx.layers.overlay.addChild(this.view);
  }

  update(now: number): void {
    const card = this.ctx.st.infoCard;
    if (!card) {
      if (this.shown) {
        this.shown = null;
        this.view.visible = false;
        this.bg.set(null);
      }
      return;
    }
    if (card === this.shown && now < this.refreshAt) return;
    this.shown = card;
    this.refreshAt = now + 250;
    const spec = this.spec(card);
    if (!spec) {
      // The entity is gone (or the def unknown): dismiss.
      this.ctx.st.infoCard = null;
      return;
    }
    this.card.set(spec, 140);
    const g = this.ctx.geom;
    const a = toHud(g, card.sx, card.sy, this.pt);
    const w = this.card.w + 2 * PAD;
    const h = this.card.h + 2 * PAD;
    let x = Math.round(a.x - w / 2);
    let y = Math.round(a.y) - h - 14; // above the finger
    if (y < 2) y = Math.round(a.y) + 18;
    x = Math.max(2, Math.min(g.W - w - 2, x));
    y = Math.max(2, Math.min(g.H - h - 2, y));
    const r = this.r;
    r.x = x;
    r.y = y;
    r.w = w;
    r.h = h;
    this.bg.set(r);
    this.card.view.position.set(x + PAD, y + PAD);
    this.view.visible = true;
  }

  private spec(card: Omit<NonNullable<ClientState['infoCard']>, 'sx' | 'sy'>): TooltipSpec | null {
    const c = this.ctx.client;
    if (card.tip) return card.tip();
    if (card.defId) {
      if (isPowerId(card.defId)) {
        const p = spcPowers(c, this.ctx.st.aim?.kind ?? null).find((x) => x.id === card.defId);
        return p ? powerTooltip(p, c.view?.you) : null;
      }
      const b = c.view?.you.buildables.find((x) => x.id === card.defId);
      if (b) return buildableTooltip(b, c.view!.you);
      const relic = relicDef(card.defId);
      if (relic) return { title: relic.name, lines: [{ text: relic.desc }, { text: `TARGET: ${relic.targeting.toUpperCase()}`, color: INK.dim }] };
      if (!hasUnitDef(card.defId) && !hasStructureDef(card.defId)) return null;
      const d = defDesc(card.defId);
      return { title: defName(card.defId), lines: d ? [{ text: d }] : [] };
    }
    if (card.id === undefined) return null;
    const u = c.units.get(card.id);
    const s = u ? undefined : c.structures.get(card.id);
    const x = u ?? s;
    if (!x) return null;
    return entitySpec(this.ctx, x, !!u);
  }
}

/** Info-card lines for a unit or structure. */
export function entitySpec(ctx: HudCtx, x: UnitView | StructureView, isUnit: boolean): TooltipSpec {
  const c = ctx.client;
  const own = x.owner === c.me;
  const lines: { text: string; color?: number }[] = [];
  // One that is nobody's belongs to whoever is in it, as long as they are (§11.9).
  const side = isUnit ? x.owner : sideOf(x as StructureView);
  const rel = side < 0 ? 'NEUTRAL' : own ? 'YOURS' : side === c.me ? 'YOU' : `${c.relation(side) === 'ally' ? 'ALLY' : 'ENEMY'} ${ctx.nameOf(side)}`;
  lines.push({ text: side === x.owner ? rel : `HELD BY ${rel}`, color: side < 0 ? INK.dim : side === c.me ? INK.good : ctx.teamInk(side) });
  lines.push({ text: `HP ${fmtInt(Math.ceil(x.hp))}/${fmtInt(x.maxHp)}`, color: INK.text });
  const men = menNote(c, x);
  if (men) lines.push(men);
  if (isUnit) {
    const u = x as UnitView;
    if (u.rank > 0) lines.push({ text: `VETERAN RANK ${u.rank}`, color: INK.accent });
    for (const n of [batteryNote(c, u), boostNote(c, u)]) if (n) lines.push({ text: n.full, color: n.color });
  } else {
    const s = x as StructureView;
    if (s.state === 'plan') lines.push({ text: 'PLAN', color: INK.info });
    else if (s.state === 'building') lines.push({ text: `BUILDING ${Math.floor(s.progress / 10)}%`, color: INK.info });
    else if (s.state === 'selling') lines.push({ text: 'SELLING', color: INK.warn });
    if (own && s.flags & SF.LOW_POWER) lines.push({ text: 'LOW POWER', color: INK.warn });
    if (own && cutOff(s)) lines.push({ text: 'ISOLATED FROM THE GRID', color: INK.warn });
    const note = buildingNote(c, s);
    if (note) lines.push({ text: note.full, color: note.color });
    const holds = holdingsText(c, s);
    if (holds) lines.push({ text: holds, color: INK.text });
    if (own && hasStructureDef(s.def) && structureDef(s.def).produces?.length) lines.push({ text: 'Long-press, then tap the map: rally point.', color: INK.dim });
  }
  const d = defDesc(x.def);
  if (d) lines.push({ text: d, color: INK.text });
  if (isUnit && hasUnitDef(x.def)) {
    for (const a of unitDef(x.def).abilities) lines.push({ text: `${a.hotkeySlot ?? ''} ${(a.name ?? a.id).toUpperCase()}`.trim(), color: INK.info });
  }
  return { title: defName(x.def), lines };
}

// ------------------------------------------------------------------------------------------ joystick
/** Base radius / knob radius of the floating joystick, HUD px. */
export const JOY_R = 30;
export const KNOB_R = 11;

/** Floating virtual joystick (touch flight, §17.3): drawn where the input module put it. */
export class Joystick {
  private readonly base = new Sprite(joystickBase(JOY_R));
  private readonly knob = new Sprite(joystickKnob(KNOB_R));
  private readonly c = { x: 0, y: 0 };
  private readonly k = { x: 0, y: 0 };

  constructor(private readonly ctx: HudCtx) {
    this.base.eventMode = 'none';
    this.knob.eventMode = 'none';
    this.base.visible = this.knob.visible = false;
    ctx.layers.overlay.addChild(this.base, this.knob);
  }

  update(): void {
    const j = this.ctx.st.joystick;
    if (!j) {
      this.base.visible = this.knob.visible = false;
      return;
    }
    const g = this.ctx.geom;
    const c = toHud(g, j.cx, j.cy, this.c);
    const k = toHud(g, j.x, j.y, this.k);
    const cx = Math.round(c.x);
    const cy = Math.round(c.y);
    let dx = k.x - c.x;
    let dy = k.y - c.y;
    const d = Math.hypot(dx, dy);
    const max = JOY_R - KNOB_R + 2;
    if (d > max) {
      dx = (dx / d) * max;
      dy = (dy / d) * max;
    }
    this.base.position.set(cx - JOY_R, cy - JOY_R);
    this.knob.position.set(cx + Math.round(dx) - KNOB_R, cy + Math.round(dy) - KNOB_R);
    this.base.visible = this.knob.visible = true;
  }
}

// ------------------------------------------------------------------------------------------ scoreboard
const SB_W = 312;
const SB_ROW = 10;
/** Column x offsets: player, faction, team, status. */
const COLS = [0, 136, 218, 246];

/** Scoreboard (Tab, §18.5 players alive / placements; the stats and the share of the map, §13.1, are yours, or those of whoever you watch, §13.10). */
export class Scoreboard {
  private readonly view = new Container();
  private readonly bg: PanelBox;
  private readonly title = new PixelText({ font: 'header', color: INK.white });
  private readonly heads = ['PLAYER', 'FACTION', 'TEAM', 'STATUS'].map((t) => {
    const x = new PixelText({ color: INK.dim });
    x.setText(t);
    return x;
  });
  private readonly rows: { name: PixelText; faction: PixelText; team: PixelText; status: PixelText }[] = [];
  private readonly stats = new PixelText({ color: INK.text });
  private refreshAt = 0;
  private area: Rect = { x: 0, y: 0, w: 640, h: 360 };
  private readonly r: Rect = { x: 0, y: 0, w: 0, h: 0 };

  constructor(private readonly ctx: HudCtx) {
    this.bg = new PanelBox(ctx.regions, 'scoreboard', STYLE.panel, Z_POPUP);
    this.view.eventMode = 'none';
    this.view.visible = false;
    this.view.addChild(this.bg.view, this.title, ...this.heads, this.stats);
    this.title.setText('SCOREBOARD');
    ctx.layers.popup.addChild(this.view);
  }

  layout(area: Rect): void {
    this.area = area;
    this.refreshAt = 0;
  }

  update(now: number): void {
    const c = this.ctx.client;
    const on = this.ctx.st.overlays.scoreboard && !!c.view && !!c.info;
    if (!on) {
      if (this.view.visible) {
        this.view.visible = false;
        this.bg.set(null);
      }
      return;
    }
    this.view.visible = true;
    if (now < this.refreshAt) return;
    this.refreshAt = now + 500;
    const v = c.view!;
    const players = c.info!.players;
    const n = players.length;
    const h = 8 + HEAD_LINE + SB_ROW + n * SB_ROW + 4 + SB_ROW * 3 + 2;
    const a = this.area;
    const w = Math.min(SB_W, a.w);
    const r = this.r;
    r.w = w;
    r.h = Math.min(h, a.h);
    r.x = a.x + Math.floor((a.w - w) / 2);
    r.y = a.y + Math.max(0, Math.floor((a.h - r.h) / 3));
    this.bg.set(r);
    const x0 = r.x + 6;
    this.title.position.set(x0, r.y + 5);
    let y = r.y + 5 + HEAD_LINE;
    for (let i = 0; i < 4; i++) this.heads[i].position.set(x0 + COLS[i], y);
    y += SB_ROW;
    for (let i = 0; i < n; i++) {
      const p = players[i];
      let row = this.rows[i];
      if (!row) {
        row = { name: new PixelText(), faction: new PixelText({ color: INK.text }), team: new PixelText({ color: INK.text }), status: new PixelText() };
        this.rows.push(row);
        this.view.addChild(row.name, row.faction, row.team, row.status);
      }
      const ps = v.players.find((q) => q.id === p.id);
      const you = p.id === c.self;
      const bot = p.isBot && !/\((AI|BOT)\)/i.test(p.name) ? ' (BOT)' : '';
      row.name.setText(`${you ? '> ' : ''}${p.name.toUpperCase()}${bot}`.slice(0, 22), this.ctx.teamInk(p.id));
      row.faction.setText(factionDef(p.faction)?.name.toUpperCase().slice(0, 14) ?? p.faction, INK.text);
      row.team.setText(String(p.team + 1));
      const status = !ps ? '?' : !ps.connected ? 'LINK LOST' : ps.alive ? 'ALIVE' : ps.placement > 0 ? `OUT #${ps.placement}` : 'OUT';
      row.status.setText(status, !ps ? INK.dim : !ps.connected ? INK.warn : ps.alive ? INK.good : INK.bad);
      row.name.position.set(x0 + COLS[0], y);
      row.faction.position.set(x0 + COLS[1], y);
      row.team.position.set(x0 + COLS[2], y);
      row.status.position.set(x0 + COLS[3], y);
      for (const t of [row.name, row.faction, row.team, row.status]) t.visible = true;
      y += SB_ROW;
    }
    for (let i = n; i < this.rows.length; i++) for (const t of Object.values(this.rows[i])) t.visible = false;
    const s = v.you.stats;
    const whose = c.me === c.self ? '' : `${fitWidth(this.ctx.nameOf(c.me), 100)}: `;
    this.stats.setText(
      `${whose}KILLS ${fmtInt(s.kills)}  UNITS LOST ${fmtInt(s.unitsLost)}\nSTRUCTURES KILLED ${fmtInt(s.structuresKilled)}  LOST ${fmtInt(s.structuresLost)}  EARNED $${fmtInt(Math.floor(s.cashEarned / 1000))}\nMAP CONTROL ${pct(territoryOf(c).share * 100)}`,
      INK.text,
    );
    this.stats.position.set(x0, y + 4);
  }
}
