// Selection panel & command card (§18.7, bottom-left on desktop/tablet), the control-group strip 1–9
// (§17.3) and the commander Q/E + relic slots (§18.2, §13.3).
//
//  - One entity: portrait cameo, HP bar + numbers, veterancy, status icons (§11.7), stance buttons;
//    own units get the command card [V][H][G][P] stop / hold / guard / patrol (tablet adds A-Move, Force
//    Fire, Queue toggle, §17.3) and, before it, a button for each ability they have on Z / X / C
//    (abilities.ts, D-CLIENT-53); own structures get Repair / Sell and, for producers, their production
//    queue (click a mini-icon to cancel one, §9.6) + Primary / Pause.
//  - Several entities: a grid of mini-icons with HP (click narrows the selection to that one, Shift+click
//    removes it, via Select intents).
//  - Control groups: tap = recall, double-tap = centre, long-press = assign (ControlGroup intents).
//  - Q signature / E flare with cooldown clock-wipes from PrivateState.abilities; relic slots (Relic), and what
//    the ship carries beside them (Contraband, §15.1). A button aims what needs a spot or a target (D-CLIENT-56).
//  - Touch follow-camera flight gets a LOCK button that parks the ship (§17.3, state.shipLocked).
//
// Per-frame work is change-keyed: text is rebuilt only when the numbers behind it change.
import { COMMANDER_FLARE, CONTRABAND, TICK_RATE, hasStructureDef, relicDef, structureDef, type AbilityDef, type Stance } from '@fallpoint/shared';
import { cameoKey } from '@fallpoint/shared/art/index';
import { P, type RampDef } from '@fallpoint/shared/data/palette';
import { SF, STATUS_BITS, UF, sideOf, type QueueItemView, type QueueView, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { Container, Graphics, Sprite } from 'pixi.js';
import { getArt } from '../assets/art';
import { heldContraband, selectedUnits, type HeldItem } from '../game/abilities';
import { selectionActions, type SelAction } from '../game/actions';
import { shipBlocked, signatureMark, signatureOf } from '../game/aim';
import { cutOff } from '../game/drivers';
import { flightMode } from '../game/state';
import { ABILITY_KEYS, HOLD_KEYS, abilityItems, abilityLabel, abilityTooltip, heldTooltip, shipTooltip, showAbility, showHeld, type AbilityItem } from './abilities';
import { actionTooltip, leadLine, type LeadLines } from './actions';
import { defName, type HudCtx } from './context';
import { cellAt, cellRect, rowRects, type DesktopLayout, type GridSpec, type Rect, type SelectionLayout } from './layout';
import { cooldownFrac, fmtInt, orderSelection, wipeStep, type SelectionEntry } from './model';
import { batteryNote, boostNote, buildingNote, holdingsText, menNote } from './notes';
import { INK, STYLE, Solid, drawOutline, drawPanel } from './panel';
import { Region, Z_BUTTON, type HudPointerEvent, type TooltipSpec } from './regions';
import { PixelText, fitSegments, fitWidth, flowSegments, textWidth, type TextSegment } from './text';
import { STATUS_CHIPS, WIPE_STEPS, abilityIcon, hudIcon, miniCameo, sharedIcon, signatureIcon, wipeTexture } from './textures';
import { PanelBox, type Button } from './widgets';

const STANCES: { id: Stance; icon: string; title: string }[] = [
  { id: 'aggressive', icon: 'aggressive', title: 'AGGRESSIVE' },
  { id: 'guard', icon: 'guard', title: 'GUARD AREA' },
  { id: 'hold', icon: 'hold', title: 'HOLD POSITION' },
  { id: 'hold_fire', icon: 'hold_fire', title: 'HOLD FIRE' },
];
const NO_ACTIONS: SelAction[] = [];
const STATES = ['plan', 'building', 'active', 'selling', 'packed'];

export function hpColor(frac: number): number {
  return frac > 0.6 ? P.brightGreen : frac > 0.3 ? P.yellow : P.brightRed;
}

/**
 * Use the relic in a slot: instant relics go at once, the Signal Scrambler opens its player picker, point relics
 * start aiming (D-CLIENT-29; the controller decides, the same as for the Y / Shift+Y keys).
 */
export function useRelic(ctx: HudCtx, slot: 0 | 1): void {
  if (!ctx.client.view?.you.relics[slot]) return;
  ctx.emit({ t: 'Relic', slot });
}

// ------------------------------------------------------------------------------------------ mini cell
/** MINI_W×MINI_H cameo crop with an HP strip, a count badge and an optional progress wipe. */
export class MiniCell {
  readonly view = new Container();
  private readonly back = new Solid(P.night);
  private readonly icon = new Sprite();
  private readonly letter = new PixelText({ color: INK.text });
  private readonly hpBg = new Solid(P.ink);
  private readonly hp = new Solid(P.brightGreen);
  private readonly wipe = new Sprite();
  private readonly badge = new PixelText({ color: INK.white, shadow: P.ink, align: 'right' });
  private readonly frame = new Graphics();
  private def = '';
  private ramp = -1;
  private hover = false;
  private hpKey = -2;
  private step = -2;
  private count = -1;

  constructor(
    private readonly w: number,
    private readonly h: number,
  ) {
    this.view.eventMode = 'none';
    this.view.addChild(this.back, this.icon, this.letter, this.wipe, this.hpBg, this.hp, this.badge, this.frame);
    this.back.place(0, 0, w, h);
    this.letter.position.set(2, 2);
    this.badge.position.set(w - 1, h - 8);
    this.wipe.visible = false;
    this.hpBg.place(0, h - 2, w, 2);
  }

  /** hpFrac < 0 hides the HP strip; count ≤ 1 hides the badge; progress < 0 hides the wipe. */
  set(def: string, ramp: RampDef, hpFrac: number, count: number, progress: number, hover: boolean): void {
    if (def !== this.def || ramp.id !== this.ramp) {
      this.def = def;
      this.ramp = ramp.id;
      const t = miniCameo(def, ramp);
      this.icon.visible = !!t;
      if (t) this.icon.texture = t;
      this.letter.setText(t ? '' : defName(def).slice(0, 2).toUpperCase());
    }
    const hpw = hpFrac < 0 ? -1 : Math.max(1, Math.round(hpFrac * this.w));
    if (hpw !== this.hpKey) {
      this.hpKey = hpw;
      this.hpBg.visible = hpw >= 0;
      if (hpw >= 0) {
        this.hp.place(0, this.h - 2, hpw, 2);
        this.hp.setColor(hpColor(hpFrac));
      } else this.hp.visible = false;
    }
    if (count !== this.count) {
      this.count = count;
      this.badge.setText(count > 1 ? String(count) : '');
    }
    const step = progress < 0 ? -1 : wipeStep(progress, WIPE_STEPS);
    if (step !== this.step) {
      this.step = step;
      this.wipe.visible = step >= 0;
      if (step >= 0) this.wipe.texture = wipeTexture(this.w, this.h, step);
    }
    if (hover !== this.hover) {
      this.hover = hover;
      this.frame.clear();
      if (hover) drawOutline(this.frame, 0, 0, this.w, this.h, P.white);
    }
  }
}

type CellFill = (i: number, cell: MiniCell) => void;

/** A pool of mini cells on a grid with one hit region. */
export class MiniGrid {
  readonly view = new Container();
  readonly region: Region;
  private readonly cells: MiniCell[] = [];
  spec: GridSpec = { x: 0, y: 0, cols: 1, rows: 1, cellW: 20, cellH: 16, gap: 1 };
  count = 0;
  private readonly tmp: Rect = { x: 0, y: 0, w: 0, h: 0 };

  constructor(
    private readonly ctx: HudCtx,
    parent: Container,
    name: string,
    handlers: { tap(i: number, e: HudPointerEvent): void; tooltip(i: number): TooltipSpec | null },
  ) {
    this.view.eventMode = 'none';
    parent.addChild(this.view);
    this.region = ctx.regions.add(
      new Region(name, {
        tap: (e) => {
          const i = this.indexAt(e.hx, e.hy);
          if (i >= 0) handlers.tap(i, e);
        },
        tooltip: (at = ctx.hover) => {
          const i = this.indexAt(at.x, at.y);
          return i >= 0 ? handlers.tooltip(i) : null;
        },
      }),
    );
    this.region.z = Z_BUTTON;
  }

  /** Grid in absolute HUD px. */
  layout(spec: GridSpec): void {
    this.spec = spec;
    while (this.cells.length < spec.cols * spec.rows) {
      const c = new MiniCell(spec.cellW, spec.cellH);
      this.cells.push(c);
      this.view.addChild(c.view);
    }
  }

  indexAt(hx: number, hy: number): number {
    return Number.isNaN(hx) ? -1 : cellAt(this.spec, hx, hy, 0, this.count);
  }

  /** Index under the mouse when this grid is hovered, else −1. */
  hoverIndex(): number {
    return this.ctx.ui.hover === this.region ? this.indexAt(this.ctx.hover.x, this.ctx.hover.y) : -1;
  }

  get capacity(): number {
    return this.spec.cols * this.spec.rows;
  }

  /** Show `n` cells; `fill(i, cell)` configures each (pass a pre-bound function: no per-frame closures). */
  show(n: number, fill: CellFill): void {
    this.count = Math.min(n, this.capacity);
    this.view.visible = this.count > 0;
    const s = this.spec;
    const rows = Math.max(1, Math.ceil(this.count / s.cols));
    this.region.set(s.x, s.y, s.cols * (s.cellW + s.gap) - s.gap, rows * (s.cellH + s.gap) - s.gap, this.count > 0);
    for (let i = 0; i < this.cells.length; i++) {
      const c = this.cells[i];
      const r = i < this.count ? cellRect(s, i, 0, this.tmp) : null;
      if (!r) {
        c.view.visible = false;
        continue;
      }
      c.view.visible = true;
      c.view.position.set(r.x, r.y);
      fill(i, c);
    }
  }

  hide(): void {
    this.count = 0;
    this.view.visible = false;
    this.region.active = false;
  }
}

// ------------------------------------------------------------------------------------------ status chips
class StatusRow {
  readonly view = new Container();
  private readonly chips: { box: Container; bg: Solid; icon: Sprite; letter: PixelText }[] = [];
  private key = -1;
  /** How far the chips on show reach (px). */
  width = 0;

  constructor(private readonly max: number) {
    this.view.eventMode = 'none';
    for (let i = 0; i < max; i++) {
      const box = new Container();
      const bg = new Solid(P.ink);
      bg.place(0, 0, 8, 9);
      const icon = new Sprite();
      const letter = new PixelText({ color: INK.text });
      letter.position.set(2, 1);
      box.addChild(bg, icon, letter);
      box.position.set(i * 9, 0);
      box.visible = false;
      this.view.addChild(box);
      this.chips.push({ box, bg, icon, letter });
    }
  }

  /** Veterancy rank + status bitmask (UnitView.status, STATUS_BITS order). Rebuilt only on change. */
  set(bits: number, rank: number): void {
    const key = bits * 4 + rank;
    if (key === this.key) return;
    this.key = key;
    let n = 0;
    if (rank > 0) this.put(n++, `rank${rank}`, String(rank), INK.accent);
    for (let i = 0; i < STATUS_BITS.length && n < this.max; i++) {
      if (!(bits & (1 << i))) continue;
      const chip = STATUS_CHIPS[STATUS_BITS[i]];
      if (chip) this.put(n++, chip.icon, chip.letter, chip.color);
    }
    for (let i = n; i < this.max; i++) this.chips[i].box.visible = false;
    this.width = n * 9;
  }

  private put(i: number, icon: string | undefined, letter: string, color: number): void {
    const c = this.chips[i];
    c.box.visible = true;
    const tex = icon ? sharedIcon(icon) : null;
    c.icon.visible = !!tex;
    c.bg.visible = !tex;
    if (tex) c.icon.texture = tex;
    c.letter.setText(tex ? '' : letter, color);
  }
}

// ------------------------------------------------------------------------------------------ panel
type PanelMode = 'none' | 'single' | 'group';

export class SelectionPanel {
  readonly view = new Container();
  private readonly content = new Container();
  private readonly bg: PanelBox;
  private readonly portraitBack = new Graphics();
  private readonly portrait = new Sprite();
  private readonly portraitName = new PixelText({ color: INK.text, align: 'center' });
  private readonly hpBg = new Solid(P.ink);
  private readonly hp = new Solid(P.brightGreen);
  private readonly name = new PixelText({ color: INK.white });
  private readonly info = new PixelText({ color: INK.text });
  /** What had no room there, for a unit: beside its status chips. */
  private readonly more = new PixelText({ color: INK.text });
  private readonly status = new StatusRow(10);
  private readonly stances: Button[];
  private readonly abilities: Button[];
  private readonly orders: Button[];
  private readonly toggles: Button[];
  /** Structure actions (D-CLIENT-30): Core upgrade / cancel, research, Coolant, Water Boost, garrison Unload. */
  private readonly actionButtons: Button[];
  private readonly unload: Button;
  private readonly detail = new PixelText({ color: INK.text });
  private readonly detailBarBg = new Solid(P.ink);
  private readonly detailBar = new Solid(P.sky);
  private acts: SelAction[] = [];
  /** The structure row's buttons on show (re-laid out when this list changes). */
  private readonly rowShown: Button[] = [];
  private rowKey = '';
  private detailKey = '';
  private readonly touchRow: Button[];
  private readonly allButtons: Button[];
  private readonly group: MiniGrid;
  private readonly groupCount = new PixelText({ color: INK.dim });
  private readonly queue: MiniGrid;
  private l: DesktopLayout | null = null;
  private sel: SelectionLayout | null = null;
  private ox = 0;
  private oy = 0;
  private mode: PanelMode = 'none';
  /** Ordered group entries (rebuilt when the selection or the snapshot changes). */
  private readonly entries: SelectionEntry[] = [];
  private readonly pool: SelectionEntry[] = [];
  private builtFor: unknown = null;
  private builtVersion = -1;
  private single: UnitView | StructureView | null = null;
  private singleIsUnit = false;
  private ownAny = false;
  private ownUnits = 0;
  private readonly producerQueues: QueueView[] = [];
  /** What the units can do on Z / X / C, what of it the buttons show, and which of them are out for that. */
  private does: AbilityItem[] = [];
  private doesShown: { does: AbilityItem[]; aimed: AbilityDef | undefined; on: boolean } | null = null;
  private doesKey = '';
  private readonly infoKey = new Float64Array(7).fill(NaN);
  private readonly infoNext = new Float64Array(7);
  private infoNotes = '';
  private groupKey = -1;
  private hoverI = -1;
  private readonly fillGroup: CellFill;
  private readonly fillQueue: CellFill;

  constructor(private readonly ctx: HudCtx) {
    const p = this.content;
    ctx.layers.base.addChild(this.view);
    this.bg = new PanelBox(ctx.regions, 'selection', STYLE.panel);
    this.view.addChild(this.bg.view, p);
    p.addChild(this.portraitBack, this.portrait, this.portraitName, this.hpBg, this.hp, this.name, this.info, this.more, this.status.view, this.groupCount, this.detail, this.detailBarBg, this.detailBar);
    const st = ctx.st;
    this.stances = STANCES.map((s) =>
      ctx.button(p, {
        name: `stance-${s.id}`,
        icon: sharedIcon(s.icon),
        tap: () => ctx.emit({ t: 'UnitOrder', order: s.id }),
        tooltip: () => ({ title: `STANCE: ${s.title}` }),
      }),
    );
    this.abilities = ABILITY_KEYS.map((key) => {
      const item = () => this.does.find((a) => a.key === key);
      return ctx.button(p, {
        name: `ability-${key}`,
        label: key,
        icon: null,
        hotkey: '',
        tap: (e) => item() && ctx.emit({ t: 'Ability', slot: key, queue: e.shift || undefined }),
        tooltip: () => {
          const a = item();
          return a ? abilityTooltip(a, ctx.client) : { title: `NO ABILITY (${key})` };
        },
      });
    });
    this.orders = [
      ctx.button(p, { name: 'order-stop', label: 'V', tap: () => ctx.emit({ t: 'UnitOrder', order: 'stop' }), tooltip: () => ({ title: 'STOP (V)' }) }),
      ctx.button(p, { name: 'order-hold', label: 'H', tap: () => ctx.emit({ t: 'UnitOrder', order: 'hold' }), tooltip: () => ({ title: 'HOLD (H)' }) }),
      ctx.button(p, {
        name: 'order-guard',
        label: 'G',
        tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'guard' ? 'normal' : 'guard' }),
        tooltip: () => ({ title: 'GUARD (G)', lines: [{ text: 'Then click a unit or structure to guard.', color: INK.dim }] }),
      }),
      ctx.button(p, {
        name: 'order-patrol',
        label: 'P',
        tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'patrol' ? 'normal' : 'patrol' }),
        tooltip: () => ({ title: 'PATROL (P)', lines: [{ text: 'Then click where to patrol to.', color: INK.dim }] }),
      }),
    ];
    this.toggles = [
      ctx.button(p, { name: 'sel-repair', label: 'REPAIR', tap: () => this.single && ctx.emit({ t: 'Repair', ids: [this.single.id] }), tooltip: () => ({ title: 'TOGGLE REPAIR' }) }),
      ctx.button(p, { name: 'sel-sell', label: 'SELL', tap: () => this.single && ctx.emit({ t: 'Sell', ids: [this.single.id] }), tooltip: () => ({ title: 'SELL', lines: [{ text: 'Refund: 50% cash, 75% materials.', color: INK.dim }] }) }),
      ctx.button(p, {
        name: 'sel-primary',
        label: 'PRIMARY',
        tap: () => this.single && ctx.emit({ t: 'SetPrimary', id: this.single.id }),
        tooltip: () => ({ title: 'SET PRIMARY', lines: [{ text: 'New units exit from this factory.', color: INK.dim }] }),
      }),
      ctx.button(p, {
        name: 'sel-pause',
        label: 'PAUSE',
        tap: () => {
          const q = this.producerQueues[0];
          if (q) ctx.emit({ t: 'QueuePause', cat: q.cat, paused: !q.paused });
        },
        tooltip: () => ({ title: this.producerQueues[0]?.paused ? 'RESUME PRODUCTION' : 'PAUSE PRODUCTION' }),
      }),
    ];
    this.actionButtons = [0, 1, 2, 3].map((i) =>
      ctx.button(p, {
        name: `sel-action-${i}`,
        label: '',
        hotkey: '',
        tap: () => {
          const a = this.structActs()[i];
          if (a && !a.reason) ctx.emit(a.intent);
        },
        tooltip: () => {
          const a = this.structActs()[i];
          return a ? actionTooltip(a, '', ctx.client.view?.you) : null;
        },
      }),
    );
    this.unload = ctx.button(p, {
      name: 'order-unload',
      label: 'UNLOAD',
      hotkey: 'U',
      tap: () => {
        const a = this.unloadAct();
        if (a && !a.reason) ctx.emit(a.intent);
      },
      tooltip: () => {
        const a = this.unloadAct();
        return a ? actionTooltip(a, 'U') : null;
      },
    });
    this.touchRow = [
      ctx.button(p, { name: 'touch-amove', label: 'A-MOVE', tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'attack_move' ? 'normal' : 'attack_move' }) }),
      ctx.button(p, { name: 'touch-force', label: 'FORCE FIRE', tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'force_fire' ? 'normal' : 'force_fire' }) }),
      ctx.button(p, { name: 'touch-queue', label: 'QUEUE', tap: () => ctx.emit({ t: 'QueueToggle' }) }),
    ];
    this.allButtons = [...this.stances, ...this.abilities, ...this.orders, this.unload, ...this.toggles, ...this.actionButtons, ...this.touchRow];
    this.group = new MiniGrid(ctx, p, 'sel-group', {
      tap: (i, e) => {
        const en = this.entries[i];
        if (en) ctx.emit({ t: 'Select', id: en.id, add: e.shift });
      },
      tooltip: (i) => {
        const en = this.entries[i];
        return en ? { title: defName(en.def).toUpperCase(), lines: [{ text: `HP ${Math.round(en.hp * 100)}%`, color: INK.dim }, { text: 'Click: select only this. Shift: remove.', color: INK.dim }] } : null;
      },
    });
    this.queue = new MiniGrid(ctx, p, 'sel-queue', {
      tap: (i) => {
        const it = this.queueItem(i);
        if (it) ctx.emit({ t: 'Build', id: it.def, cancel: true });
      },
      tooltip: (i) => {
        const it = this.queueItem(i);
        return it ? { title: `${defName(it.def).toUpperCase()} \u00d7${it.count}`, lines: [{ text: 'Click to cancel one.', color: INK.dim }] } : null;
      },
    });
    this.fillGroup = (i, cell) => {
      const c = this.ctx.client;
      const e = this.entries[i];
      const x = e.isUnit ? c.units.get(e.id) : c.structures.get(e.id);
      const hp = x && x.maxHp > 0 ? Math.max(0, Math.min(1, x.hp / x.maxHp)) : e.hp;
      cell.set(e.def, this.ctx.rampOf(x ? x.owner : c.me), hp, 0, -1, i === this.hoverI);
    };
    this.fillQueue = (i, cell) => {
      const it = this.queueItem(i)!;
      cell.set(it.def, this.ctx.myRamp(), -1, it.count, i === 0 ? it.progress : -1, i === this.hoverI);
    };
  }

  layout(l: DesktopLayout): void {
    this.l = l;
    this.sel = l.sel;
    this.ox = l.selection.x;
    this.oy = l.selection.y;
    const s = l.sel;
    const o = (r: Rect): Rect => ({ x: r.x + this.ox, y: r.y + this.oy, w: r.w, h: r.h });
    this.portraitBack.clear();
    drawPanel(this.portraitBack, this.ox + s.portrait.x, this.oy + s.portrait.y, s.portrait.w, s.portrait.h, STYLE.inset);
    this.portrait.position.set(this.ox + s.portrait.x, this.oy + s.portrait.y);
    this.portraitName.position.set(this.ox + s.portrait.x + (s.portrait.w >> 1), this.oy + s.portrait.y + 16);
    this.name.position.set(this.ox + s.name.x, this.oy + s.name.y);
    this.status.view.position.set(this.ox + s.status.x, this.oy + s.status.y);
    this.hpBg.place(this.ox + s.hpBar.x, this.oy + s.hpBar.y, s.hpBar.w, s.hpBar.h);
    this.stances.forEach((b, i) => b.setRect(o(s.stances[i])));
    this.doesKey = '';
    this.doesShown = null;
    this.orders.forEach((b, i) => b.setRect(o(s.orders[i])));
    this.unload.setRect(o(s.unload));
    this.detail.position.set(this.ox + s.detail.x, this.oy + s.detail.y);
    this.rowKey = '';
    this.detailKey = '';
    this.touchRow.forEach((b, i) => (s.touchRow[i] ? b.setRect(o(s.touchRow[i])) : b.setVisible(false)));
    this.group.layout({ ...s.group, x: s.group.x + this.ox, y: s.group.y + this.oy });
    this.queue.layout({ ...s.queue, x: s.queue.x + this.ox, y: s.queue.y + this.oy });
    this.groupCount.position.set(this.ox + s.groupCount.x, this.oy + s.groupCount.y);
    this.builtFor = null;
    this.infoKey.fill(NaN);
    this.groupKey = -1;
  }

  private queueItem(i: number): QueueItemView | null {
    let k = i;
    for (const q of this.producerQueues) {
      if (k < q.items.length) return q.items[k];
      k -= q.items.length;
    }
    return null;
  }

  /** Rebuild the ordered entry list when the selection or the snapshot changed (≤ snapshot rate). */
  private rebuild(): void {
    const c = this.ctx.client;
    const st = this.ctx.st;
    if (this.builtFor === c.view && this.builtVersion === st.selectionVersion) return;
    this.builtFor = c.view;
    this.builtVersion = st.selectionVersion;
    const out = this.entries;
    out.length = 0;
    let n = 0;
    this.ownAny = false;
    for (const id of st.selection) {
      const u = c.units.get(id);
      const s = u ? undefined : c.structures.get(id);
      const x = u ?? s;
      if (!x) continue;
      const e = (this.pool[n] ??= { id: 0, def: '', hp: 1, isUnit: true });
      n++;
      e.id = id;
      e.def = x.def;
      e.hp = x.maxHp > 0 ? Math.max(0, Math.min(1, x.hp / x.maxHp)) : 1;
      e.isUnit = !!u;
      out.push(e);
      if (x.owner === c.me) this.ownAny = true;
    }
    orderSelection(out);
    if (out.length === 1) {
      this.single = out[0].isUnit ? (c.units.get(out[0].id) ?? null) : (c.structures.get(out[0].id) ?? null);
      this.singleIsUnit = out[0].isUnit;
    } else this.single = null;
    this.mode = out.length === 0 ? 'none' : out.length === 1 ? 'single' : 'group';
    this.ownUnits = selectedUnits(c).length;
    this.does = abilityItems(c);
    this.acts = selectionActions(c, st.selection, this.acts);
  }

  /** The selected transports' Unload (own units selected), if any. */
  private unloadAct(): SelAction | undefined {
    const a = this.acts[0];
    return a && a.kind === 'unload' && a.transport ? a : undefined;
  }

  /** The structure actions on show (not a transport's Unload). */
  private structActs(): SelAction[] {
    return this.unloadAct() ? NO_ACTIONS : this.acts;
  }

  update(): void {
    const l = this.l;
    const s = this.sel;
    const c = this.ctx.client;
    if (!l || !s || !c.view) return;
    this.rebuild();
    const mode = this.mode;
    this.view.visible = mode !== 'none';
    if (mode === 'none') {
      this.bg.set(null);
      for (let i = 0; i < this.allButtons.length; i++) this.allButtons[i].setVisible(false);
      this.group.hide();
      this.queue.hide();
      this.detail.visible = this.detailBarBg.visible = this.detailBar.visible = false;
      this.detailKey = '';
      return;
    }
    this.bg.set(l.selection);
    const single = this.single;
    const isUnit = this.singleIsUnit;
    const own = this.ownAny;
    // ---- single: portrait + details ----
    const showSingle = mode === 'single' && !!single;
    this.portraitBack.visible = showSingle;
    this.portraitName.visible = showSingle;
    this.name.visible = showSingle;
    this.info.visible = showSingle;
    this.more.visible = this.status.view.visible = showSingle && isUnit;
    this.hpBg.visible = showSingle;
    this.hp.visible = showSingle;
    if (showSingle && single) this.updateSingle(single, isUnit, single.owner === c.me, s);
    else this.portrait.visible = false;
    // ---- group: mini-icons ----
    if (mode === 'group') {
      this.hoverI = this.group.hoverIndex();
      this.group.show(this.entries.length, this.fillGroup);
      const total = this.entries.length;
      const extra = total - this.group.count;
      this.groupCount.visible = true;
      if (total !== this.groupKey) {
        this.groupKey = total;
        this.groupCount.setText(extra > 0 ? `${total} SELECTED  +${extra} MORE` : `${total} SELECTED`);
      }
    } else {
      this.group.hide();
      this.groupCount.visible = false;
    }
    // ---- command card ----
    const unitCard = own && this.ownUnits > 0;
    const one = mode === 'single' && !isUnit && single ? (single as StructureView) : null;
    this.updateUnitCard(unitCard);
    // Structure row: your structure's toggles + its actions; a group's water toggles; a garrison you're in (D-CLIENT-30).
    this.updateStructCard(one && one.owner === c.me ? one : null, unitCard ? NO_ACTIONS : this.structActs(), !!one);
  }

  private updateSingle(x: UnitView | StructureView, isUnit: boolean, own: boolean, s: SelectionLayout): void {
    const c = this.ctx.client;
    const frac = x.maxHp > 0 ? Math.max(0, Math.min(1, x.hp / x.maxHp)) : 1;
    const ph = s.hpBar;
    this.hp.place(this.ox + ph.x, this.oy + ph.y, Math.max(frac > 0 ? 1 : 0, Math.round(frac * ph.w)), ph.h);
    this.hp.setColor(hpColor(frac));
    if (isUnit) this.status.set((x as UnitView).status, (x as UnitView).rank);
    const note = isUnit ? null : buildingNote(c, x as StructureView);
    const [battery, boost] = isUnit ? [batteryNote(c, x as UnitView), boostNote(c, x as UnitView)] : [null, null];
    const men = menNote(c, x);
    const notes = [note, battery, boost, men].map((n) => n?.text ?? '').join('|');
    // One that is nobody's is on the side of whoever is in it (§11.9).
    const side = isUnit ? x.owner : sideOf(x as StructureView);
    // Numbers behind the text (and the notes); the rest of it is built only when one of them changes.
    const k = this.infoNext;
    k[0] = x.id;
    k[1] = Math.ceil(x.hp);
    k[2] = x.maxHp;
    k[3] = side;
    if (isUnit) {
      const u = x as UnitView;
      k[4] = u.cargo && (u.cargo.gold > 0 || Object.keys(u.cargo.materials).length > 0) ? 1 : 0;
      k[5] = u.flags & (UF.DEPLOYED | UF.DEPLOYING);
      k[6] = this.status.width;
    } else {
      const st = x as StructureView;
      k[4] = STATES.indexOf(st.state);
      k[5] = Math.floor(st.progress / 10);
      k[6] = st.flags & (SF.OFF | SF.LOW_POWER | SF.ISOLATED | SF.STALLED | SF.PRIMARY);
    }
    let same = notes === this.infoNotes;
    for (let i = 0; i < k.length; i++) if (k[i] !== this.infoKey[i]) same = false;
    if (same) return;
    this.infoKey.set(k);
    this.infoNotes = notes;
    const ramp = this.ctx.rampOf(side);
    const f = getArt().frame(cameoKey(x.def), 'idle', 0, 0, ramp);
    if (f) this.portrait.texture = f.texture;
    this.portrait.visible = !!f;
    const rel = side === c.me || side < 0 ? '' : c.relation(side) === 'ally' ? 'ALLY ' : 'ENEMY ';
    // The HP, then what else there is to say, each in its colour.
    const hp: TextSegment = { text: `HP ${fmtInt(Math.ceil(x.hp))}/${fmtInt(x.maxHp)}`, color: INK.text };
    let info = [hp];
    const add = (text: string, color: number = INK.text) => info.push({ text: `  ${text}`, color });
    if (isUnit) {
      for (const n of [battery, boost]) if (n) add(n.text, n.color);
      if (k[4]) add('CARGO');
      if (k[5]) add(k[5] === UF.DEPLOYED ? 'DEPLOYED' : k[5] === UF.DEPLOYING ? 'DEPLOYING' : 'PACKING UP', INK.info);
    } else {
      const st = x as StructureView;
      const flags = st.flags;
      if (st.state === 'plan') info = [{ text: 'PLAN: WAITING FOR BUILDERS', color: INK.info }];
      else if (st.state === 'building') info = [{ text: `BUILDING ${Math.floor(st.progress / 10)}%`, color: INK.info }];
      else if (st.state === 'selling') info = [{ text: 'SELLING', color: INK.warn }];
      else if (st.state === 'packed') add(flags & SF.FLYING ? 'IN FLIGHT' : 'PACKED', INK.info);
      else if (own && flags & SF.OFF) add('OFF', INK.dim);
      else if (own && flags & SF.LOW_POWER && !note?.first) add('LOW POWER', INK.warn);
      else if (note) add(note.text, note.color);
      else if (own && cutOff(st)) add('ISOLATED', INK.warn);
      if (own && flags & SF.STALLED) add('STALLED', INK.bad);
      if (own && flags & SF.PRIMARY) add('PRIMARY');
    }
    if (men) add(men.text, men.color);
    this.name.setText(fitWidth(`${rel}${defName(x.def).toUpperCase()}`, s.name.w), own ? INK.white : this.ctx.teamInk(side));
    const at = isUnit ? s.unitInfo : s.info;
    this.info.position.set(this.ox + at.x, this.oy + at.y);
    const w = 236 - at.x - 3;
    const [line, rest] = isUnit ? flowSegments(info, w) : [fitSegments(info, w), []];
    const show = (t: PixelText, l: TextSegment[]) => t.setSegments(l, l.map((g) => `${g.color}:${g.text}`).join('|'));
    show(this.info, line);
    const chips = this.status.width && this.status.width + 3;
    this.more.position.set(this.ox + s.status.x + chips, this.oy + s.status.y + 1);
    show(this.more, fitSegments(rest, w - chips));
    this.portraitName.setText(f ? '' : fitWidth(defName(x.def).toUpperCase(), s.portrait.w - 4));
  }

  private updateUnitCard(on: boolean): void {
    const st = this.ctx.st;
    const single = this.mode === 'single';
    for (let i = 0; i < this.stances.length; i++) this.stances[i].setVisible(on && single);
    for (let i = 0; i < this.orders.length; i++) this.orders[i].setVisible(on);
    this.updateAbilities(on);
    const touch = this.sel!.touchRow.length > 0;
    for (let i = 0; i < this.touchRow.length; i++) this.touchRow[i].setVisible(on && touch);
    const ua = on ? this.unloadAct() : undefined;
    this.unload.setVisible(!!ua);
    if (ua) {
      this.unload.disabled = !!ua.reason;
      this.unload.setBadge(ua.count ? String(ua.count) : '', INK.accent);
    }
    if (!on) return;
    this.orders[2].active = st.mode === 'guard';
    this.orders[3].active = st.mode === 'patrol';
    this.touchRow[0].active = st.mode === 'attack_move';
    this.touchRow[1].active = st.mode === 'force_fire';
    this.touchRow[2].active = st.queueToggle;
  }

  /** What they can do has the place of Z, X and C to itself; with nothing to do those are three letters, off. */
  private updateAbilities(on: boolean): void {
    const v = this.ctx.client.view!;
    const aimed = this.ctx.st.aim?.ability;
    const does = this.does;
    const was = this.doesShown;
    if (was && was.does === does && was.aimed === aimed && was.on === on) return;
    this.doesShown = { does, aimed, on };
    const key = does.map((a) => a.key).join('') || '-';
    if (key !== this.doesKey) {
      this.doesKey = key;
      const r = this.sel!.abilities;
      const shown = this.abilities.filter((_, i) => !does.length || does.some((a) => a.key === ABILITY_KEYS[i]));
      const rects = rowRects(this.ox + r.x, this.oy + r.y, r.w, r.h, shown.length, 1);
      shown.forEach((b, i) => b.setRect(rects[i]));
    }
    this.abilities.forEach((b, i) => {
      const a = does.find((x) => x.key === ABILITY_KEYS[i]);
      b.setVisible(on && (!!a || !does.length));
      if (!a) {
        b.active = false;
        b.disabled = true;
        b.setHotkey('');
        b.setBadge('');
        b.setCooldown(0);
        b.setIcon(null);
        b.setLabel(ABILITY_KEYS[i]);
        return;
      }
      const badge = showAbility(b, a, v, aimed);
      // Its letter in the corner takes 9 px, so does a digit. With three in the row the letter is all there is room for:
      // in the middle, or in its corner beside a number.
      const tight = b.rect.w < 2 * 9 + 10;
      const label = tight ? (badge.length < 2 ? a.key : '') : abilityLabel(a, v, badge, (text) => textWidth(text) <= b.rect.w - 2 * 11);
      b.setHotkey(tight && label ? '' : a.key);
      b.setIcon(tight || label ? null : abilityIcon(a.def.icon ?? a.def.id));
      b.setLabel(label);
    });
  }

  /**
   * The structure row: `s` (your structure) gets Repair, Sell (not the Core), Primary + Pause (producers), then `acts`
   * (its actions, or a group's water toggles, or a garrison's Unload). `detail` shows the lead action's line.
   */
  private updateStructCard(s: StructureView | null, acts: readonly SelAction[], detail: boolean): void {
    this.producerQueues.length = 0;
    const row = this.rowShown;
    row.length = 0;
    let key = '';
    if (s) {
      const you = this.ctx.client.view!.you;
      const cats = hasStructureDef(s.def) ? structureDef(s.def).produces : undefined;
      if (cats) for (const q of you.queues) if (cats.includes(q.cat)) this.producerQueues.push(q);
      const producer = !!cats && cats.length > 0 && s.state === 'active';
      const core = s.def === 'core';
      this.toggles[0].active = !!(s.flags & SF.REPAIRING);
      this.toggles[0].disabled = s.state === 'plan';
      row.push(this.toggles[0]);
      key += 'R';
      if (!core) {
        // The Core can't be sold; its slot goes to the upgrade.
        this.toggles[1].disabled = s.state === 'selling';
        row.push(this.toggles[1]);
        key += 'S';
      }
      if (producer && !core) {
        this.toggles[2].active = !!(s.flags & SF.PRIMARY);
        row.push(this.toggles[2]);
        key += 'P';
      }
      const q0 = this.producerQueues[0];
      if (producer && q0) {
        this.toggles[3].active = !!q0.paused;
        this.toggles[3].setLabel(q0.paused ? 'RESUME' : 'PAUSE');
        row.push(this.toggles[3]);
        key += 'Q';
      }
    }
    const nAct = Math.min(acts.length, this.actionButtons.length);
    for (let i = 0; i < nAct; i++) {
      const a = acts[i];
      const b = this.actionButtons[i];
      b.setLabel(a.label);
      b.active = a.on;
      b.disabled = !!a.reason && !a.cooldown;
      b.setHotkey(a.ability?.hotkeySlot ?? '');
      b.setBadge(a.kind === 'unload' && a.count ? String(a.count) : '', INK.accent);
      row.push(b);
      key += 'a';
    }
    if (key !== this.rowKey) {
      this.rowKey = key;
      const r = this.sel!.toggleRow;
      if (row.length) {
        const rects = rowRects(this.ox + r.x, this.oy + r.y, r.w, r.h, row.length, 2);
        row.forEach((b, i) => b.setRect(rects[i]));
      }
    }
    for (let i = 0; i < nAct; i++) this.actionButtons[i].setCooldown(acts[i].cooldown);
    for (const b of this.toggles) b.setVisible(row.includes(b));
    for (const b of this.actionButtons) b.setVisible(row.includes(b));
    this.updateDetail(detail ? this.detailLines(s, acts) : null);
    if (!s) {
      this.queue.hide();
      return;
    }
    const producer = this.producerQueues.length > 0 && s.state === 'active';
    let n = 0;
    for (const q of this.producerQueues) n += q.items.length;
    if (!producer || n === 0) {
      this.queue.hide();
      return;
    }
    this.hoverI = this.queue.hoverIndex();
    this.queue.show(n, this.fillQueue);
  }

  /** What an outpost holds comes first (§8.5.3), then the lead action's lines: two in all. */
  private detailLines(s: StructureView | null, acts: readonly SelAction[]): LeadLines | null {
    const lead = leadLine(acts);
    const holds = s ? holdingsText(this.ctx.client, s, 236 - this.sel!.detail.x - 3) : '';
    if (!holds) return lead;
    return { lines: [{ text: holds, color: INK.text }, ...(lead?.lines ?? [])].slice(0, 2), progress: -1 };
  }

  /** The structure detail line (and the Core upgrade's progress bar after it); rebuilt only when it changes. */
  private updateDetail(lead: LeadLines | null): void {
    const dk = lead ? `${lead.lines.map((l) => `${l.text}:${l.color}`).join('|')}|${Math.floor(lead.progress * 100)}` : '';
    if (dk === this.detailKey) return;
    this.detailKey = dk;
    this.detail.visible = !!lead;
    this.detailBarBg.visible = this.detailBar.visible = false;
    if (!lead) return;
    const s = this.sel!;
    const w = 236 - s.detail.x - 3;
    const lines = lead.lines.map((l) => ({ text: fitWidth(l.text, w), color: l.color }));
    this.detail.setSegments(
      lines.map((l, i) => ({ text: i < lines.length - 1 ? `${l.text}\n` : l.text, color: l.color })),
      dk,
    );
    if (lead.progress < 0) return;
    const x0 = this.ox + s.detail.x + textWidth(lines[0].text) + 4;
    const bw = this.ox + 236 - 3 - x0;
    if (bw < 12) return;
    const y = this.oy + s.detail.y + 2;
    this.detailBarBg.place(x0, y, bw, 3);
    this.detailBar.place(x0, y, Math.round(bw * lead.progress), 3);
  }

}

// ------------------------------------------------------------------------------------------ groups
/** Control-group strip 1–9 (§17.3): tap = recall, double-tap = centre, long-press = assign. */
export class GroupStrip {
  private readonly buttons: Button[] = [];
  private readonly counts = new Int32Array(9).fill(-1);

  constructor(private readonly ctx: HudCtx) {
    for (let i = 1; i <= 9; i++) {
      this.buttons.push(
        ctx.button(ctx.layers.base, {
          name: `group-${i}`,
          label: String(i),
          tap: () => ctx.emit({ t: 'ControlGroup', index: i, op: 'recall' }),
          doubleTap: () => ctx.emit({ t: 'ControlGroup', index: i, op: 'center' }),
          longPress: () => ctx.emit({ t: 'ControlGroup', index: i, op: 'assign' }),
          tooltip: () => ({
            title: `GROUP ${i}`,
            lines: [
              { text: `${i}: recall, Ctrl+${i}: assign, ${i}${i}: centre.`, color: INK.dim },
              { text: 'Touch: tap, long-press, double-tap.', color: INK.dim },
            ],
          }),
        }),
      );
    }
  }

  layout(rects: Rect[]): void {
    this.buttons.forEach((b, i) => b.setRect(rects[i]));
    this.counts.fill(-1);
  }

  update(): void {
    const c = this.ctx.client;
    const groups = this.ctx.st.controlGroups;
    for (let i = 0; i < 9; i++) {
      let n = 0;
      const g = groups[i + 1];
      for (let k = 0; k < g.length; k++) if (c.units.has(g[k]) || c.structures.has(g[k])) n++;
      const b = this.buttons[i];
      b.muted = n === 0;
      if (n !== this.counts[i]) {
        this.counts[i] = n;
        // Tablet buttons are tall enough for a count badge; desktop shows the dimmed/lit digit only.
        b.setBadge(n > 0 && b.rect.h >= 14 ? String(n) : '', INK.accent);
      }
    }
  }
}

// ------------------------------------------------------------------------------------------ commander
/**
 * Commander Q / E (+ LOCK for touch follow-camera flight), the two relic slots and what is in the ship's hold (§15.1):
 * a phone has a menu for those.
 */
export class CommanderBar {
  private readonly q: Button;
  private readonly e: Button;
  private readonly lock: Button | null;
  private readonly relics: Button[];
  private readonly hold: Button[];
  private held: HeldItem[] = [];
  private heldFrom: readonly string[] | null = null;
  private readonly badgeKey = new Int32Array(2).fill(-2);

  constructor(
    private readonly ctx: HudCtx,
    parent: Container,
    opts: { iconScale: number; lock: boolean; relics: boolean },
  ) {
    const s = opts.iconScale;
    this.q = ctx.button(parent, {
      name: 'cmdr-q',
      icon: signatureIcon(undefined),
      iconScale: s,
      hotkey: 'Q',
      tap: () => ctx.emit({ t: 'Ability', slot: 'Q' }),
      tooltip: () => (this.sig ? shipTooltip(this.sig, 'Q', ctx.client) : { title: 'SIGNATURE (Q)' }),
    });
    this.e = ctx.button(parent, {
      name: 'cmdr-e',
      icon: sharedIcon('flare'),
      iconScale: s,
      hotkey: 'E',
      tap: () => ctx.emit({ t: 'Ability', slot: 'E' }),
      tooltip: () => shipTooltip(COMMANDER_FLARE, 'E', ctx.client),
    });
    this.lock = opts.lock
      ? ctx.button(parent, {
          name: 'cmdr-lock',
          icon: hudIcon('lockon'),
          iconScale: s,
          tap: () => {
            ctx.st.shipLocked = !ctx.st.shipLocked;
          },
          tooltip: () => ({ title: ctx.st.shipLocked ? 'UNLOCK SHIP' : 'LOCK SHIP', lines: [{ text: 'A parked ship stops following the camera.', color: INK.dim }] }),
        })
      : null;
    this.relics = opts.relics
      ? [0, 1].map((slot) =>
          ctx.button(parent, {
            name: `relic-${slot}`,
            icon: hudIcon('relic'),
            iconScale: s,
            tap: () => useRelic(ctx, slot as 0 | 1),
            tooltip: () => {
              const id = ctx.client.view?.you.relics[slot];
              const d = id ? relicDef(id) : undefined;
              return d
                ? { title: `${d.name.toUpperCase()} (${slot ? 'SHIFT+Y' : 'Y'})`, lines: [{ text: d.desc }] }
                : { title: `RELIC SLOT ${slot + 1}`, lines: [{ text: 'Empty: claim Relics from vaults and caches.', color: INK.dim }] };
            },
          }),
        )
      : [];
    this.hold = opts.relics
      ? CONTRABAND.map((_, i) => {
          const b = ctx.button(parent, {
            name: `hold-${i}`,
            icon: null,
            iconScale: s,
            hotkey: i ? '' : HOLD_KEYS[0],
            tap: () => this.held[i] && ctx.emit({ t: 'Contraband', item: this.held[i].def.id }),
            tooltip: () => heldTooltip(this.held[i], i, ctx.client.view),
          });
          b.setVisible(false);
          return b;
        })
      : [];
  }

  private get sig(): AbilityDef | null {
    return signatureOf(this.ctx.client.info, this.ctx.client.me);
  }

  layout(q: Rect, e: Rect, lock: Rect | null, relics: Rect[] = [], hold: Rect[] = []): void {
    this.q.setRect(q);
    this.e.setRect(e);
    if (this.lock && lock) this.lock.setRect(lock);
    this.relics.forEach((b, i) => b.setRect(relics[i]));
    this.hold.forEach((b, i) => b.setRect(hold[i]));
    this.badgeKey.fill(-2);
  }

  update(): void {
    const c = this.ctx.client;
    const v = c.view;
    if (!v) return;
    const you = v.you;
    const sig = this.sig;
    const dead = you.commanderRespawnTick >= 0 || !you.alive;
    const respawn = you.commanderRespawnTick >= 0 ? Math.max(0, Math.ceil((you.commanderRespawnTick - v.tick) / TICK_RATE)) : 0;
    this.q.setIcon(signatureIcon(sig?.id));
    this.q.disabled = dead || (!!sig && shipBlocked(v, sig) !== '');
    this.e.disabled = dead;
    // Lit while it is aimed or goes on, and while pressing it would take something: what that is, it picks itself.
    const aimed = this.ctx.st.aim?.ability;
    this.q.active = (!!sig && (aimed === sig || you.channel?.ability === sig.id)) || signatureMark(c) > 0;
    this.e.active = aimed === COMMANDER_FLARE;
    this.q.setCooldown(dead ? 0 : cooldownFrac(you.abilities.signature, (sig?.cooldownSec ?? 0) * TICK_RATE));
    this.e.setCooldown(dead ? 0 : cooldownFrac(you.abilities.flare, COMMANDER_FLARE.cooldownSec * TICK_RATE));
    // Badges: seconds left (respawn countdown on Q while the commander is down).
    const qb = dead ? (respawn > 0 ? 1000 + respawn : -1) : you.abilities.signature > 0 ? Math.ceil(you.abilities.signature / TICK_RATE) : -1;
    const eb = !dead && you.abilities.flare > 0 ? Math.ceil(you.abilities.flare / TICK_RATE) : -1;
    if (qb !== this.badgeKey[0]) {
      this.badgeKey[0] = qb;
      this.q.setBadge(qb < 0 ? '' : String(qb % 1000), qb >= 1000 ? INK.bad : INK.white);
    }
    if (eb !== this.badgeKey[1]) {
      this.badgeKey[1] = eb;
      this.e.setBadge(eb < 0 ? '' : String(eb));
    }
    if (this.lock) {
      const show = flightMode(this.ctx.st) === 'follow_camera';
      this.lock.setVisible(show);
      this.lock.active = this.ctx.st.shipLocked;
    }
    for (let i = 0; i < this.relics.length; i++) this.relics[i].disabled = !you.relics[i];
    if (this.hold.length) this.updateHold(v);
  }

  private updateHold(v: ViewSnapshot): void {
    if (v.you.contraband !== this.heldFrom) {
      this.heldFrom = v.you.contraband;
      this.held = heldContraband(v.you);
      this.hold.forEach((b, i) => b.setVisible(i < this.held.length));
    }
    this.held.forEach((h, i) => showHeld(this.hold[i], h, v, this.ctx.st.aim?.ability));
  }
}
