// Selection actions in the HUD (D-CLIENT-30): tooltip and status text shared by the desktop / tablet selection
// panel, and the phone's structure card. Phones have no selection panel (§17.4), so tapping one of your structures
// that has something to offer (the Core upgrade, research, trade, Coolant / Water Boost, Discharge, a garrison to empty) shows this
// card in the command card's spot: a title, then one row per action with a big labelled button and its cost or state.
import { Container } from 'pixi.js';
import { P } from '@fallpoint/shared/data/palette';
import { UF, type PrivateState } from '@fallpoint/shared/net/index';
import { selectionActions, type SelAction } from '../game/actions';
import { mapStill } from '../game/state';
import { autoBuyText, costText } from './cameos';
import { defName, type HudCtx } from './context';
import { fmtInt } from './model';
import { overlaps, type Rect } from './layout';
import { INK, STYLE, Solid } from './panel';
import type { TooltipSpec } from './regions';
import { PixelText, fitWidth, textWidth, wrapWidth } from './text';
import { PanelBox, type Button } from './widgets';

/** Desktop tooltip for an action button. */
export function actionTooltip(a: SelAction, hotkey = '', you?: PrivateState): TooltipSpec {
  const lines: { text: string; color?: number }[] = [];
  const l = actionLine(a);
  lines.push(l);
  if (a.cost && a.kind !== 'core' && a.kind !== 'research') lines.push({ text: costText(a.cost), color: INK.accent });
  if (a.cost && a.reason) lines.push({ text: costText(a.cost), color: INK.dim });
  const buys = a.cost && !a.reason && you && autoBuyText(you, a.cost);
  if (buys) lines.push({ text: buys, color: INK.accent });
  if (a.desc) lines.push({ text: a.desc, color: INK.text });
  if (a.ability) lines.push({ text: `COOLDOWN ${a.ability.cooldownSec}S`, color: INK.dim });
  // Toggles: the hint and what to do about it (no water: build a pump); others: the hint.
  if (a.note) lines.push({ text: a.kind === 'coolant' || a.kind === 'water' ? `${a.note}: ${a.brief}` : a.note, color: INK.warn });
  if (a.kind === 'coolant' || a.kind === 'water') lines.push({ text: a.on ? 'Click to turn it off.' : 'Click to turn it on.', color: INK.dim });
  if (a.kind === 'power') lines.push({ text: a.on ? 'Click to shut it down.' : 'Click to turn it back on.', color: INK.dim });
  if (a.kind === 'priority' || a.kind === 'targeting') lines.push({ text: `Click for ${a.next}.`, color: INK.dim });
  const key = hotkey || a.ability?.hotkeySlot;
  return { title: key ? `${a.title} (${key})` : a.title, lines };
}

/**
 * The action's state in one short line: cost or why not, progress, who's inside, on / off. A setting's line starts with
 * its name; `short` is the state alone, for a narrow place beside a button with that name.
 */
export function actionLine(a: SelAction): { text: string; color: number; short?: string } {
  switch (a.kind) {
    case 'core':
      return a.reason ? { text: `T${a.tier}: ${a.reason}`, color: INK.bad } : { text: `T${a.tier}: ${costText(a.cost!)}`, color: INK.accent };
    case 'core_cancel':
      return { text: `UPGRADING TO T${a.tier}: ${Math.floor(a.progress * 100)}%`, color: INK.info };
    case 'unload': {
      const n = a.capacity ? `${a.count}/${a.capacity}` : String(a.count);
      return { text: `${n} ${a.transport ? 'ABOARD' : 'INSIDE'}`, color: a.count ? INK.text : INK.dim };
    }
    case 'ability':
      return { text: `${a.label}: ${a.reason || a.value}`, color: !a.reason ? INK.good : a.cooldown ? INK.dim : INK.bad };
    case 'research':
      return a.reason ? { text: `${a.label}: ${a.reason}`, color: INK.bad } : { text: `${a.label}: ${costText(a.cost!)}`, color: INK.accent };
    case 'trade':
      return a.reason ? { text: a.reason, color: INK.bad } : { text: 'SELL AND BUY MATERIALS', color: INK.text };
    case 'coolant':
    case 'water': {
      const name = a.kind === 'coolant' ? 'COOLANT' : 'WATER BOOST';
      const short = a.on ? `ON: ${a.note || a.effect}` : 'OFF';
      return { text: `${name} ${short}`, color: !a.on ? INK.dim : a.note ? INK.warn : INK.good, short };
    }
    case 'power':
      return a.on ? { text: 'POWER ON', color: INK.good, short: 'ON' } : { text: 'SHUT DOWN', color: INK.warn, short: 'OFF' };
    case 'priority':
      return { text: `PRIORITY: ${a.value}`, color: a.value === 'HIGH' ? INK.good : a.value === 'LOW' ? INK.dim : INK.text, short: a.value };
    case 'targeting':
      return { text: `TARGET: ${a.value}`, color: INK.text, short: a.value };
  }
}

export interface LeadLines {
  /** One or two lines, each with its colour. */
  lines: { text: string; color: number }[];
  /** The Core upgrade's progress 0..1 (a bar after the first line), else −1. */
  progress: number;
}

/**
 * The selection panel's detail text for a structure's actions: the Core upgrade first, then a garrison, what it can do
 * itself, research (one line per option, or the one reason they share), the Exchange, else its settings (toggles and cycles, one line each,
 * two at most).
 */
export function leadLine(actions: readonly SelAction[]): LeadLines | null {
  const core = actions.find((a) => a.kind === 'core' || a.kind === 'core_cancel');
  if (core) return { lines: [actionLine(core)], progress: core.progress };
  const un = actions.find((a) => a.kind === 'unload');
  if (un) return { lines: [actionLine(un)], progress: -1 };
  const does = actions.find((a) => a.kind === 'ability');
  if (does) return { lines: [actionLine(does)], progress: -1 };
  const rs = actions.filter((a) => a.kind === 'research');
  if (rs.length) {
    if (rs.every((a) => a.reason === rs[0].reason) && rs[0].reason) return { lines: [{ text: rs[0].reason, color: INK.bad }], progress: -1 };
    return { lines: rs.slice(0, 2).map((a) => ({ text: `${a.label}: ${a.reason || costText(a.cost!)}`, color: a.reason ? INK.bad : INK.accent })), progress: -1 };
  }
  const trade = actions.find((a) => a.kind === 'trade');
  if (trade) return { lines: [actionLine(trade)], progress: -1 };
  const settings = actions.filter((a) => SETTINGS.has(a.kind)).slice(0, 2);
  return settings.length ? { lines: settings.map(actionLine), progress: -1 } : null;
}

const SETTINGS: ReadonlySet<SelAction['kind']> = new Set(['coolant', 'water', 'targeting', 'power', 'priority']);

// ------------------------------------------------------------------------------------------ phone structure card
const MAX_ROWS = 4;
const PAD = 4;
const ROW_H = 24;
const BTN_W = 64;
const TITLE_H = 9;
const LINE = 9;
const COL_GAP = 6;

/** The phone card's first line: actionLine without the prefixes its title and button already give (T2:, SWEEP:). */
export function cardLine(a: SelAction): { text: string; color: number; short?: string } {
  if (a.kind === 'ability') return { text: a.capacity ? `${fmtInt(a.count)}/${fmtInt(a.capacity)} PU` : a.value, color: actionLine(a).color };
  if (a.kind === 'core' || a.kind === 'research') return a.reason ? { text: a.reason, color: INK.bad } : { text: costText(a.cost!), color: INK.accent };
  return actionLine(a);
}

export interface CardMode {
  cols: 1 | 2;
  title: boolean;
  pad: number;
  /** Text lines per row (3 = the brief may wrap). */
  maxLines: number;
}

/**
 * Tried in order: the first that shows every row within the card area's height is used; failing that, the one that
 * shows the most rows (a short landscape area takes four settings only as two columns without the title).
 */
const CARD_MODES: readonly CardMode[] = [
  { cols: 1, title: true, pad: PAD, maxLines: 3 },
  { cols: 1, title: true, pad: PAD, maxLines: 2 },
  { cols: 1, title: false, pad: 3, maxLines: 2 },
  { cols: 2, title: true, pad: PAD, maxLines: 2 },
  { cols: 2, title: false, pad: 3, maxLines: 2 },
];

/** A row's text: its state, that again without the name on its button (settings), and what a press does. */
export interface CardText {
  line: string;
  short?: string;
  brief: string;
}

/** The card plan for these rows: the first mode that shows them all and fits, else the one showing the most. */
export function pickPlan(texts: readonly CardText[], need: number, area: Rect, rows: number, titleW: number): CardPlan {
  let best: CardPlan | null = null;
  for (const m of CARD_MODES) {
    const p = planCard(m, texts, need, area, rows, titleW);
    if (p.h > area.h) continue;
    if (p.shown === rows) return p;
    if (!best || p.shown > best.shown) best = p;
  }
  return best ?? planCard(CARD_MODES[CARD_MODES.length - 1], texts, need, area, rows, titleW);
}

export interface CardPlan {
  mode: CardMode;
  colW: number;
  w: number;
  h: number;
  /** Rows on show (two columns can't always show all four). */
  shown: number;
  /** Per row: its column, y below the title, height and text lines. */
  cells: { col: number; y: number; h: number; lines: string[] }[];
}

/** One mode's layout: column width from the longest text (within the area), row heights from their lines. */
function planCard(mode: CardMode, texts: readonly CardText[], need: number, area: Rect, rows: number, titleW: number): CardPlan {
  const cols = Math.min(mode.cols, rows);
  const colMax = Math.floor((area.w - 2 * mode.pad - (cols - 1) * COL_GAP) / cols);
  const colW = Math.max(BTN_W + 4 + 24, Math.min(colMax, BTN_W + 4 + need));
  const textW = colW - BTN_W - 4;
  const header = mode.pad + (mode.title ? TITLE_H + 3 : 0);
  const perCol = cols === 1 ? rows : Math.max(1, Math.min(Math.ceil(rows / cols), Math.floor((area.h - header - mode.pad + 2) / (ROW_H + 2))));
  const shown = Math.min(rows, perCol * cols);
  const cells: CardPlan['cells'] = [];
  const colH = [0, 0];
  for (let i = 0; i < shown; i++) {
    const col = Math.floor(i / perCol);
    const lines = cardLines(texts[i], textW, mode.maxLines);
    const h = Math.max(ROW_H, lines.length * LINE + 2);
    cells.push({ col, y: colH[col], h, lines });
    colH[col] += h + 2;
  }
  const w = Math.max(2 * mode.pad + cols * colW + (cols - 1) * COL_GAP, mode.title ? titleW + 2 * mode.pad : 0);
  return { mode, colW, w, h: header + Math.max(colH[0], colH[1]) - 2 + mode.pad, shown, cells };
}

/**
 * Up to `max` lines: the state line (its short form where it doesn't fit; without one, wrapped when there's room for
 * three lines), then the brief; a cut ends in '.'.
 */
function cardLines({ line, short, brief }: CardText, w: number, max: number): string[] {
  const head = textWidth(line) <= w ? [line] : short ? [short] : max >= 3 ? wrapWidth(line, w).slice(0, 2) : [line];
  const out = head.map((l) => fitWords(l, w));
  const room = max - out.length;
  if (!brief || room <= 0) return out;
  const b = wrapWidth(brief, w);
  if (b.length <= room) out.push(...b.map((l) => fitWords(l, w)));
  else out.push(...b.slice(0, room - 1), fitWords(b.slice(room - 1).join(' '), w));
  return out;
}

/** Words a cut line shouldn't end on. */
const DANGLING = new Set(['A', 'AN', 'THE', 'AND', 'OR', 'FOR', 'TO', 'OF', 'IN', 'ON', 'AT', 'BY', 'AS', 'WITH', 'WITHIN', 'WHILE']);

/** The first of `texts` (longest first) that fits `w` px, else the last cut at a word (fitWords). */
export function firstFit(texts: readonly string[], w: number): string {
  for (let i = 0; i < texts.length; i++) if (textWidth(texts[i]) <= w) return texts[i];
  return fitWords(texts[texts.length - 1], w);
}

/**
 * `text` cut to `w` px at a word boundary, ending in '.'. A number cut off from its unit goes too, then a label cut
 * off from its number, then any connecting words left at the end ('+30% FIRE RATE.' rather than
 * '+30% FIRE RATE, 0.5.'; 'T2: 12,000 HP.' rather than 'T2: 12,000 HP, SUPPLY.'; 'BUILD A PUMP.' rather than
 * 'BUILD A PUMP OR.'). Mid-word only when not even the first word fits.
 */
export function fitWords(text: string, w: number): string {
  if (textWidth(text) <= w) return text;
  const words = text.split(' ');
  const cut = (n: number) => `${words.slice(0, n).join(' ').replace(/[,;:]$/, '')}.`;
  let n = 0;
  while (n < words.length && textWidth(cut(n + 1)) <= w) n++;
  if (n >= 2 && n < words.length && /\d$/.test(words[n - 1])) n--;
  if (n >= 2 && n < words.length && /^[$+-]?\d/.test(words[n]) && !/[,;:]$/.test(words[n - 1])) n--;
  while (n >= 2 && n < words.length && DANGLING.has(words[n - 1].toUpperCase())) n--;
  return n ? cut(n) : fitWidth(text, w);
}

export class StructCard {
  private readonly view = new Container();
  private readonly bg: PanelBox;
  private readonly title = new PixelText({ color: INK.white });
  private readonly lines: PixelText[] = [];
  private readonly buttons: Button[] = [];
  private readonly barBg: Solid[] = [];
  private readonly bar: Solid[] = [];
  private actions: SelAction[] = [];
  private anchor: Rect | null = null;
  private area: Rect | null = null;
  private mirrored = false;
  /** Over the whole map: the card may go to its top, chosen once per selection (D-CLIENT-46). */
  private overMap = false;
  private onTop = false;
  private choseFor = -1;
  private builtFor: unknown = null;
  private builtVersion = -1;
  private key = '';
  private shownRect: Rect | null = null;

  constructor(private readonly ctx: HudCtx, parent: Container) {
    this.bg = new PanelBox(ctx.regions, 'struct-card', STYLE.panel);
    parent.addChild(this.view);
    this.view.addChild(this.bg.view, this.title);
    this.view.visible = false;
    for (let i = 0; i < MAX_ROWS; i++) {
      const b = ctx.button(this.view, {
        name: `struct-action-${i}`,
        label: '',
        tap: () => {
          const a = this.actions[i];
          if (a && !a.reason) ctx.emit(a.intent);
        },
      });
      b.setVisible(false);
      this.buttons.push(b);
      const t = new PixelText({ color: INK.text });
      const bb = new Solid(P.ink);
      const bf = new Solid(P.sky);
      bb.visible = bf.visible = false;
      this.view.addChild(t, bb, bf);
      this.lines.push(t);
      this.barBg.push(bb);
      this.bar.push(bf);
    }
  }

  /**
   * Bottom-anchored on the command card's spot (`anchor`), growing up and across within `area` (PhoneLayout.cardArea).
   * `overMap`: that is over the whole map, where the camera can't show what the card hides.
   */
  layout(anchor: Rect, area: Rect, mirrored: boolean, overMap = false): void {
    this.anchor = anchor;
    this.area = area;
    this.mirrored = mirrored;
    this.overMap = overMap;
    this.choseFor = -1;
    this.key = '';
    this.builtFor = null;
  }

  /** The card's rect while it shows (tests), else null. */
  get rect(): Rect | null {
    return this.shownRect;
  }

  /** At the top of the whole map: how far down the card reaches, else 0. The lists that start there go under it. */
  get reach(): number {
    return this.shownRect && this.onTop ? this.shownRect.y + this.shownRect.h : 0;
  }

  /** The actions on show (tests). */
  get shown(): readonly SelAction[] {
    return this.shownRect ? this.actions : [];
  }

  update(): void {
    const c = this.ctx.client;
    const st = this.ctx.st;
    const v = c.view;
    if (!this.anchor || !this.area || !v) return this.hide();
    if (this.builtFor !== v || this.builtVersion !== st.selectionVersion) {
      this.builtFor = v;
      this.builtVersion = st.selectionVersion;
      // Units go to the compact command card (its own Unload button); this card is for structures only.
      let units = false;
      for (const id of st.selection) {
        const u = c.units.get(id);
        if (u && u.owner === c.me && u.flags & UF.SELECTABLE) units = true;
      }
      this.actions = units ? [] : selectionActions(c, st.selection, this.actions);
    }
    const acts = this.actions;
    if (!acts.length || st.mode === 'command' || st.mode === 'attack_move') return this.hide();
    let title = '';
    let n = 0;
    for (const id of st.selection) {
      const s = c.structures.get(id);
      if (!s) continue;
      n++;
      if (n === 1) title = defName(s.def).toUpperCase() + (s.id === v.you.coreId ? ` T${v.you.coreTier}` : '');
    }
    if (n > 1) title = `${n} STRUCTURES`;
    // Rebuild the text and buttons only when something shown changed, or the card may have to move.
    let key = `${title}|${n}|${this.overMap ? st.selectionVersion : ''}`;
    for (const a of acts) key += `|${a.key}:${a.label}:${a.on ? 1 : 0}:${a.reason}:${a.note}:${a.brief}:${a.value}:${a.count}:${Math.floor(a.progress * 100)}`;
    if (key === this.key) return;
    this.key = key;
    // Rows stack upward from the command card's bottom, in the first layout that shows them all within the area: one
    // column with three-line rows (the brief wraps), with two-line rows, the same without the title, then two columns
    // with and without it (pickPlan).
    const an = this.anchor;
    const area = this.area;
    const rows = Math.min(MAX_ROWS, acts.length);
    const texts: (CardText & { color: number })[] = [];
    let need = 0;
    for (let i = 0; i < rows; i++) {
      const a = acts[i];
      const l = cardLine(a);
      const brief = a.progress >= 0 ? '' : a.brief;
      texts.push({ line: l.text, short: l.short, color: l.color, brief });
      need = Math.max(need, textWidth(l.text), textWidth(brief));
    }
    const p = pickPlan(texts, need, area, rows, textWidth(title));
    const w = Math.min(area.w, Math.max(Math.min(an.w, area.w), p.w));
    const r = { x: this.mirrored ? area.x + area.w - w : area.x, y: an.y + an.h - p.h, w, h: p.h };
    if (this.choseFor !== st.selectionVersion) {
      this.choseFor = st.selectionVersion;
      this.onTop = this.overMap && mapStill(st) && this.hides({ ...r, y: area.y }) < this.hides(r);
    }
    if (this.onTop) r.y = area.y;
    this.shownRect = r;
    this.view.visible = true;
    this.bg.set(r);
    const shownTitle = p.mode.title ? fitWidth(title, w - 2 * p.mode.pad) : '';
    this.title.setText(shownTitle, INK.white);
    this.title.visible = p.mode.title;
    this.title.position.set(this.mirrored ? r.x + r.w - p.mode.pad - textWidth(shownTitle) : r.x + p.mode.pad, r.y + p.mode.pad);
    const textW = p.colW - BTN_W - 4;
    const top = r.y + p.mode.pad + (p.mode.title ? TITLE_H + 3 : 0);
    for (let i = 0; i < MAX_ROWS; i++) {
      const b = this.buttons[i];
      const t = this.lines[i];
      const a = i < p.shown ? acts[i] : undefined;
      this.barBg[i].visible = this.bar[i].visible = false;
      if (!a) {
        b.setVisible(false);
        t.visible = false;
        continue;
      }
      const cell = p.cells[i];
      const col = cell.col;
      const y = top + cell.y;
      // Columns fill from the card's anchored side; the button sits on the outer edge of its column.
      const cx = this.mirrored ? r.x + r.w - p.mode.pad - (col + 1) * p.colW - col * COL_GAP : r.x + p.mode.pad + col * (p.colW + COL_GAP);
      const bx = this.mirrored ? cx + p.colW - BTN_W : cx;
      const tx = this.mirrored ? cx : cx + BTN_W + 4;
      b.setRect({ x: bx, y, w: BTN_W, h: cell.h });
      b.setLabel(fitWidth(a.label, BTN_W - 4));
      b.setBadge(a.kind === 'unload' && a.count ? String(a.count) : '', INK.accent);
      b.active = a.on;
      b.disabled = !!a.reason && !a.cooldown;
      b.setCooldown(a.cooldown);
      b.setVisible(true);
      t.setText(cell.lines.join('\n'), texts[i].color);
      t.visible = true;
      t.position.set(tx, y + Math.max(0, Math.floor((cell.h - cell.lines.length * LINE + 2) / 2)));
      if (a.progress >= 0) {
        // The Core upgrade: a progress bar under its line.
        const by = y + cell.h - 6;
        this.barBg[i].place(tx, by, textW, 3);
        this.bar[i].place(tx, by, Math.round(textW * a.progress), 3);
        this.barBg[i].visible = true;
        this.bar[i].visible = a.progress > 0;
      }
    }
  }

  /** How much of your base a card at `r` hides on the whole map: one for each building, far more for the selected ones. */
  private hides(r: Rect): number {
    const { client, geom, st } = this.ctx;
    const { x, y, k } = st.camera.map!;
    let n = 0;
    for (const s of client.view!.structures) {
      if (s.owner !== client.me || s.state === 'packed') continue;
      const on: Rect = { x: (x + s.tx * k - geom.ox) / geom.scale, y: (y + s.ty * k - geom.oy) / geom.scale, w: (s.w * k) / geom.scale, h: (s.h * k) / geom.scale };
      if (overlaps(on, r)) n += st.selection.has(s.id) ? 1000 : 1;
    }
    return n;
  }

  private hide(): void {
    if (!this.view.visible && !this.shownRect) return;
    this.view.visible = false;
    this.shownRect = null;
    this.key = '';
    this.bg.set(null);
    for (const b of this.buttons) b.setVisible(false);
  }
}
