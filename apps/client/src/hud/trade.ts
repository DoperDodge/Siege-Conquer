// The trade window (§8.8, D-CLIENT-48): every material you have, and what the Exchange gives or takes for the one
// picked, in bundles of 10, 100 or as much as goes. Without an Exchange it is the list of your materials (phones have
// no other) and offers to build one.
//   PC and iPad: beside the sidebar, with the map in reach. Phones: in the middle; a tap beside it shuts it.
//   A Black Market's window has another side (§15.1, D-CLIENT-52): contraband in place of the materials, and what it gives
//   for the relics you hold in place of the trades.
import { CONTRABAND, CONTRABAND_MAX_HELD, FENCE_PRICE, MATERIALS, MATERIAL_SHORT, factionStructureId, hasStructureDef, relicDef, structureRole, type MaterialId } from '@fallpoint/shared';
import type { BuildableView, PrivateState, ViewSnapshot } from '@fallpoint/shared/net/index';
import { Container } from 'pixi.js';
import { abilityBrief } from '../game/abilities';
import type { Layout } from '../game/settings';
import { BUNDLES, contrabandOffer, fenceOffer, sellsContraband, tradeOffer } from '../game/trade';
import { wrapLines } from './aim';
import { costText } from './cameos';
import { defName, type HudCtx } from './context';
import { rect, rowRects, type Rect } from './layout';
import { fmtInt, fmtRate, fmtShort } from './model';
import { INK, STYLE } from './panel';
import { Region, Z_POPUP, Z_POPUP_BUTTON, type TooltipSpec } from './regions';
import { FONT_METRICS, PixelText, fitWidth, textWidth } from './text';
import { abilityIcon, hudIcon, sharedIcon } from './textures';
import { PanelBox, type Button } from './widgets';

const PAD = 4;
const GAP = 2;
const COLS = 5;
const HEAD_H = FONT_METRICS.header.capH;
const BODY_H = FONT_METRICS.body.capH;
const BODY_LINE = BODY_H + 2;
/** Cells (a material each), trade buttons and the ✗, for the mouse and for fingers. */
const MOUSE = { cellW: 36, cellH: 22, btnH: 20, close: 12 };
const FINGER = { cellW: 38, cellH: 26, btnH: 28, close: 20 };
/** An icon and a short name need this much; three buttons with "SELL 100" on them this much. */
const CELL_MIN = 33;
const DESK_MIN = 160;

const gridW = (cellW: number) => COLS * (cellW + GAP) - GAP;

export interface TradeLayout {
  rect: Rect;
  /** The title and, at its right end, your cash. */
  head: Rect;
  close: Rect;
  /** One per material, in MATERIALS order. */
  cells: Rect[];
  /** The line about the material picked. */
  detail: Rect;
  /** Sell 10, 100, MAX; buy 10, 100, MAX. */
  buttons: Rect[];
  /** Where those are: without an Exchange something else stands there. */
  desk: Rect;
  /** The switch for auto-buy, under it all. On the other side: the way back. */
  auto: Rect;
  /** The way to a Black Market's other side: where the materials leave cells free. */
  shop: Rect;
  /** There: one row per piece of contraband, one per relic slot. */
  items: Rect[];
  relics: Rect[];
}

/** The materials over the buttons, or beside them where the area is low (phones lying down). */
export function tradeLayout(area: Rect, layout: Layout): TradeLayout {
  const z = layout === 'desktop' ? MOUSE : FINGER;
  const headH = z.close + 6;
  const rows = Math.ceil(MATERIALS.length / COLS);
  const gridH = rows * (z.cellH + GAP) - GAP;
  const deskH = 2 * z.btnH + GAP;
  const autoH = z.btnH + PAD;
  const stacked = headH + gridH + PAD + BODY_H + PAD + deskH + PAD + autoH;
  const both = area.w - 3 * PAD;
  const beside = area.h < 1.5 * stacked && both >= gridW(CELL_MIN) + DESK_MIN;
  const room = beside ? both / 2 : area.w - 2 * PAD;
  const cellW = Math.max(CELL_MIN, Math.min(z.cellW, Math.floor((room + GAP) / COLS) - GAP));
  const colW = gridW(cellW);
  const deskW = beside ? Math.min(gridW(z.cellW), both - colW) : colW;
  const w = 2 * PAD + colW + (beside ? PAD + deskW : 0);
  const h = beside ? headH + gridH + PAD + autoH : stacked;
  const x = area.x + (layout === 'phone' ? Math.floor((area.w - w) / 2) : area.w - w);
  const y = area.y + Math.max(0, Math.floor((area.h - h) / 3));
  const gy = y + headH;
  const cells = MATERIALS.map((_, i) => rect(x + PAD + (i % COLS) * (cellW + GAP), gy + Math.floor(i / COLS) * (z.cellH + GAP), cellW, z.cellH));
  const dx = beside ? x + 2 * PAD + colW : x + PAD;
  const auto = rect(x + PAD, y + h - autoH, w - 2 * PAD, z.btnH);
  const desk = rect(dx, auto.y - PAD - deskH, deskW, deskH);
  const detail = rect(dx, beside ? gy + Math.floor((gridH - deskH - BODY_H) / 2) : gy + gridH + PAD, deskW, BODY_H);
  const relics = [0, 1].map((i) => rect(desk.x, desk.y + i * (z.btnH + GAP), desk.w, z.btnH));
  const buttons = relics.flatMap((r) => rowRects(r.x, r.y, r.w, r.h, BUNDLES.length, GAP));
  const items = CONTRABAND.map((_, i) => rect(x + PAD, gy + i * (z.cellH + GAP), colW, z.cellH));
  const free = cells[cells.length - 1].x + cellW + GAP;
  const shop = rect(free, gy + (rows - 1) * (z.cellH + GAP), x + PAD + colW - free, z.cellH);
  const close = rect(x + w - 3 - z.close, y + 3, z.close, z.close);
  const head = rect(x + PAD, y + Math.floor((headH - HEAD_H) / 2), close.x - 2 * PAD - x, HEAD_H);
  return { rect: rect(x, y, w, h), head, close, cells, detail, buttons, desk, auto, shop, items, relics };
}

/** Whole $ on a button: exact up to six digits. */
function price(cash: number, buy: boolean): string {
  const n = cash < 100_000 ? fmtInt(cash) : `${fmtInt(buy ? Math.ceil(cash / 1000) : Math.floor(cash / 1000))}K`;
  return `${buy ? '-' : '+'}$${n}`;
}

/** How much of a material you can keep (milli-units). */
export function storeCap(you: Pick<PrivateState, 'storageCap' | 'waterCap'>, m: MaterialId): number {
  return m === 'water' ? you.waterCap : you.storageCap;
}

/** "AN EXCHANGE", "A BLACK MARKET" */
const one = (name: string) => `${/^[AEIOU]/.test(name) ? 'AN' : 'A'} ${name}`;

/** What you have of a material, for a tooltip. */
export function materialTooltip(you: PrivateState, m: MaterialId): TooltipSpec {
  const rate = you.materialRates[m];
  const lines: TooltipSpec['lines'] = [{ text: `${MATERIAL_SHORT[m]}: ${fmtInt(you.materials[m] / 1000)} of ${fmtInt(storeCap(you, m) / 1000)} in store, ${fmtRate(rate)}`, color: rate < 0 ? INK.bad : INK.text }];
  if (you.trade) lines.push({ text: 'Click to sell or buy it.', color: INK.dim });
  return { title: m.toUpperCase(), lines };
}

export class TradeWindow {
  private readonly view = new Container();
  /** Phones: a tap beside the window shuts it. */
  private readonly scrim: Region;
  private readonly bg: PanelBox;
  private readonly title = new PixelText({ font: 'header', color: INK.accent });
  private readonly cash = new PixelText({ color: INK.accent, align: 'right' });
  private readonly detail = new PixelText({ color: INK.white });
  private readonly rate = new PixelText({ align: 'right' });
  private readonly note = new PixelText({ color: INK.dim });
  private readonly close: Button;
  private readonly cells: Button[];
  private readonly build: Button;
  private readonly buttons: Button[];
  private readonly auto: Button;
  /** The other side: the way there and back, the contraband and the relics. */
  private readonly shop: Button;
  private readonly back: Button;
  private readonly items: Button[];
  private readonly relics: Button[];
  private l: TradeLayout | null = null;
  private phone = false;
  /** What is on show: rebuilt with every snapshot, for another material and when the switch moves. */
  private shownView: ViewSnapshot | null = null;
  private shownFor: object | null = null;
  private shownAuto = false;

  constructor(private readonly ctx: HudCtx) {
    const shut = () => ctx.emit({ t: 'Trade', open: false });
    this.scrim = ctx.regions.add(new Region('trade-scrim', { tap: shut }));
    this.scrim.z = Z_POPUP - 1;
    this.bg = new PanelBox(ctx.regions, 'trade', STYLE.panel, Z_POPUP);
    this.view.eventMode = 'none';
    this.view.visible = false;
    this.view.addChild(this.bg.view, this.title, this.cash);
    ctx.layers.popup.addChild(this.view);
    this.close = ctx.button(this.view, { name: 'trade-close', icon: hudIcon('cross'), z: Z_POPUP_BUTTON, tap: shut });
    this.cells = MATERIALS.map((m) =>
      ctx.button(this.view, {
        name: `trade-${m}`,
        icon: sharedIcon(m),
        label: MATERIAL_SHORT[m],
        z: Z_POPUP_BUTTON,
        tap: () => ctx.emit({ t: 'Trade', material: m }),
      }),
    );
    this.view.addChild(this.detail, this.rate, this.note);
    this.build = ctx.button(this.view, {
      name: 'trade-build',
      label: '',
      z: Z_POPUP_BUTTON,
      tap: () => {
        const b = this.exchange();
        if (b) ctx.emit({ t: 'Build', id: b.id });
      },
    });
    this.buttons = [false, true].flatMap((buy) =>
      BUNDLES.map((bundle) =>
        ctx.button(this.view, {
          name: `trade-${buy ? 'buy' : 'sell'}-${bundle}`,
          label: `${buy ? 'BUY' : 'SELL'} ${bundle === 'max' ? 'MAX' : bundle}`,
          z: Z_POPUP_BUTTON,
          tap: () => ctx.emit({ t: 'Exchange', buy, bundle }),
        }),
      ),
    );
    this.auto = ctx.button(this.view, {
      name: 'trade-auto',
      label: 'AUTO-BUY: OFF',
      z: Z_POPUP_BUTTON,
      tap: () => ctx.emit({ t: 'Setting', key: 'autoBuy', value: !ctx.st.settings.autoBuy }),
    });
    this.shop = ctx.button(this.view, { name: 'trade-contraband', label: 'CONTRABAND', z: Z_POPUP_BUTTON, tap: () => ctx.emit({ t: 'Trade', shop: true }) });
    this.back = ctx.button(this.view, {
      name: 'trade-materials',
      label: 'MATERIALS',
      z: Z_POPUP_BUTTON,
      tap: () => ctx.emit({ t: 'Trade', material: ctx.st.trade?.material }),
    });
    this.back.setSub('SELL AND BUY', INK.text);
    this.items = CONTRABAND.map((c) =>
      ctx.button(this.view, {
        name: `trade-${c.id}`,
        icon: abilityIcon(c.id),
        label: `${c.name.toUpperCase()} $${fmtInt(c.price)}`,
        z: Z_POPUP_BUTTON,
        tap: () => ctx.emit({ t: 'BuyContraband', item: c.id }),
        tooltip: () => ({ title: c.name.toUpperCase(), lines: [{ text: c.desc }] }),
      }),
    );
    this.relics = ([0, 1] as const).map((slot) =>
      ctx.button(this.view, {
        name: `trade-relic-${slot}`,
        label: '',
        z: Z_POPUP_BUTTON,
        tap: () => ctx.emit({ t: 'Fence', slot }),
        tooltip: () => {
          const r = relicDef(ctx.client.view?.you.relics[slot] ?? '');
          return r ? { title: r.name.toUpperCase(), lines: [{ text: r.desc }] } : null;
        },
      }),
    );
    this.hide();
  }

  /** The window while it is open (tests), else null. */
  get rect(): Rect | null {
    return this.view.visible ? this.l!.rect : null;
  }

  layout(area: Rect, layout: Layout): void {
    const l = (this.l = tradeLayout(area, layout));
    this.phone = layout === 'phone';
    const { head, desk } = l;
    this.title.position.set(head.x, head.y);
    this.cash.position.set(head.x + head.w, head.y + HEAD_H - BODY_H);
    this.detail.position.set(l.detail.x, l.detail.y);
    this.rate.position.set(l.detail.x + l.detail.w, l.detail.y);
    this.close.setRect(l.close);
    this.cells.forEach((b, i) => b.setRect(l.cells[i]));
    this.buttons.forEach((b, i) => b.setRect(l.buttons[i]));
    this.auto.setRect(l.auto);
    this.back.setRect(l.auto);
    this.shop.setRect(l.shop);
    this.items.forEach((b, i) => b.setRect(l.items[i]));
    this.relics.forEach((b, i) => b.setRect(l.relics[i]));
    const { h } = l.buttons[0];
    this.build.setRect(rect(desk.x, desk.y + desk.h - h, desk.w, h));
    this.shownView = null;
  }

  update(): void {
    const { client, st } = this.ctx;
    const v = client.view;
    const l = this.l;
    if (!st.trade || !v || !l) {
      if (this.view.visible) this.hide();
      return;
    }
    const { autoBuy } = st.settings;
    if (v === this.shownView && st.trade === this.shownFor && autoBuy === this.shownAuto) return;
    this.shownView = v;
    this.shownFor = st.trade;
    this.shownAuto = autoBuy;
    this.view.visible = true;
    const { full } = this.ctx.geom;
    this.scrim.setRect(full, this.phone);
    this.bg.set(l.rect);
    this.close.setVisible(true);
    const you = v.you;
    const { material } = st.trade;
    this.cash.setText(`$${fmtInt(you.cash / 1000)}`);
    this.title.setText(fitWidth(you.trade ? defName(you.trade.at).toUpperCase() : 'MATERIALS', l.head.w - this.cash.textW - PAD, 'header'));
    const deals = sellsContraband(you);
    const other = deals && !!st.trade.shop;
    this.shop.setVisible(deals && !other);
    this.shop.setSub(`HOLD ${you.contraband.length}/${CONTRABAND_MAX_HELD}`, INK.text);
    for (const b of [this.back, ...this.items, ...this.relics]) b.setVisible(other);
    if (other) {
      for (const b of [this.build, this.auto, ...this.cells, ...this.buttons]) b.setVisible(false);
      this.note.visible = false;
      this.updateShop(you);
      return;
    }
    MATERIALS.forEach((m, i) => {
      const b = this.cells[i];
      const n = you.materials[m];
      b.active = m === material;
      b.muted = n < 1000 && !you.materialRates[m];
      b.setSub(fmtShort(n / 1000), n < 1000 ? INK.dim : n >= storeCap(you, m) ? INK.accent : INK.white);
      b.setVisible(true);
    });
    this.updateDetail(you, material, l);
    this.updateDesk(v, material, l);
    this.auto.active = autoBuy;
    this.auto.setLabel(`AUTO-BUY: ${autoBuy ? 'ON' : 'OFF'}`);
    this.auto.setSub(!you.trade ? `NEEDS ${one(this.name())}` : autoBuy ? 'MISSING MATERIALS ARE BOUGHT' : 'ORDERS WAIT FOR MATERIALS', INK.text);
    this.auto.setVisible(true);
  }

  /** A Black Market's other side. */
  private updateShop(you: PrivateState): void {
    const { length } = you.contraband;
    this.detail.setText(`YOU CARRY ${length} OF ${CONTRABAND_MAX_HELD}`, length < CONTRABAND_MAX_HELD ? INK.text : INK.accent);
    this.rate.setText(this.phone && length ? 'USE: RELIC' : '', INK.dim);
    CONTRABAND.forEach((c, i) => {
      const b = this.items[i];
      const o = contrabandOffer(you, c.id);
      const held = you.contraband.filter((id) => id === c.id).length;
      b.disabled = !o.ok;
      b.setSub(o.why || abilityBrief(c), INK.text);
      b.setBadge(held ? String(held) : '');
    });
    this.relics.forEach((b, i) => {
      const o = fenceOffer(you, i as 0 | 1);
      const r = relicDef(o.relic);
      b.disabled = !o.ok;
      b.setLabel(r ? `SELL ${r.name.toUpperCase()}` : `RELIC SLOT ${i + 1} IS EMPTY`);
      b.setSub(r ? price(o.cash, false) : `$${fmtInt(FENCE_PRICE)} FOR A RELIC`, INK.gain);
    });
  }

  /** "COPPER 1,240/1,500" and how fast that changes. */
  private updateDetail(you: PrivateState, m: MaterialId, l: TradeLayout): void {
    const n = you.materials[m];
    const cap = storeCap(you, m);
    const r = you.materialRates[m];
    this.rate.setText(fmtRate(r), r > 0 ? INK.good : r < 0 ? INK.bad : INK.dim);
    const name = `${m.toUpperCase()} `;
    const have = fmtInt(n / 1000);
    const room = l.detail.w - this.rate.textW - PAD;
    let most = `/${fmtInt(cap / 1000)}`;
    if (textWidth(name + have + most) > room) most = `/${fmtShort(cap / 1000)}`;
    this.detail.setSegments([{ text: name, color: INK.white }, { text: have, color: n >= cap ? INK.accent : INK.text }, { text: most, color: INK.dim }], `${name}${have}${most}${n >= cap}`);
  }

  private updateDesk(v: ViewSnapshot, material: MaterialId, l: TradeLayout): void {
    const { you } = v;
    this.buttons.forEach((b, i) => {
      b.setVisible(!!you.trade);
      if (!you.trade) return;
      const buy = i >= BUNDLES.length;
      const o = tradeOffer(you, material, buy, BUNDLES[i % BUNDLES.length]);
      b.disabled = !o.ok;
      b.setSub(o.why || price(o.cash, buy), buy ? INK.accent : INK.gain);
    });
    const coming = v.structures.some((s) => s.owner === this.ctx.client.me && hasStructureDef(s.def) && structureRole(s.def) === 'exchange');
    const b = you.trade || coming ? undefined : this.exchange();
    this.build.setVisible(!!b);
    if (b) {
      this.build.setLabel(`BUILD ${one(this.name())}`);
      this.build.disabled = !b.enabled;
      this.build.setSub(fitWidth(b.enabled ? costText(b.cost) : (b.reason ?? '').toUpperCase(), l.desk.w - 6), INK.accent);
    }
    this.note.visible = !you.trade;
    if (you.trade) return;
    const lines = wrapLines(coming ? `YOUR ${this.name()} IS BEING BUILT.` : `${one(this.name())} SELLS THEM, AND BUYS WHAT YOU LACK.`, l.desk.w, 2);
    this.note.setText(lines.join('\n'));
    const room = this.build.rect.y - l.desk.y;
    this.note.position.set(l.desk.x, l.desk.y + Math.max(0, Math.floor((room - lines.length * BODY_LINE + 2) / 2)));
  }

  /** What your faction has for an Exchange (§15.1: Plunder a Black Market). */
  private name(): string {
    const { client } = this.ctx;
    return defName(factionStructureId(client.info!.players[client.me].faction, 'exchange')).toUpperCase();
  }

  private exchange(): BuildableView | undefined {
    return this.ctx.client.view?.you.buildables.find((b) => b.kind === 'structure' && structureRole(b.id) === 'exchange');
  }

  private hide(): void {
    this.view.visible = false;
    this.scrim.active = false;
    this.bg.set(null);
    this.shownView = null;
    for (const b of [this.close, this.build, this.auto, this.shop, this.back, ...this.cells, ...this.buttons, ...this.items, ...this.relics]) b.setVisible(false);
  }
}
