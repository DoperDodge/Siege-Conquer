// Desktop / tablet C&C sidebar (§18.2, §18.3), 128 HUD px wide on the right edge:
//   radar (Comms Array rule, radar.ts) · credits counter ticking toward the bank + income rate ·
//   materials strip (4 most-used, ▸more expands the full list with rates; a press on one trades it) · segmented vertical power bar
//   (generation level + demand marker; yellow 75–99 %, flashing red < 75 %) · Repair / Sell / Grid ·
//   8 tabs (F1–F8, §17.1) · 2-column cameo grid with ▲▼ (wheel → SidebarScroll from the input module,
//   drag inside the grid, state.sidebar.scroll clamped here).
import { MATERIALS, MATERIAL_SHORT, type MaterialId, type SidebarTab } from '@fallpoint/shared';
import { P, paletteRGB } from '@fallpoint/shared/data/palette';
import { Container, Graphics, Sprite } from 'pixi.js';
import { touchAiming } from './aim';
import { CameoGrid, cameoGestures } from './cameos';
import type { HudCtx } from './context';
import { TABS, clampScroll, maxScroll, type SidebarLayout } from './layout';
import { powerReady, spcPowers, type PowerItem } from '../game/powers';
import { fmtCredits, fmtRate, fmtShort, powerModel, tabItems, tickCounter, topMaterials, type CameoItem, type PowerModel } from './model';
import { INK, STYLE } from './panel';
import { Radar } from './radar';
import { Region, Z_BUTTON, Z_POPUP, Z_POPUP_BUTTON, type TooltipSpec } from './regions';
import { PixelText } from './text';
import { sharedIcon } from './textures';
import { materialTooltip } from './trade';
import { PanelBox, type Button } from './widgets';

export const TAB_NAMES: Record<SidebarTab, string> = {
  CMD: 'COMMAND',
  IND: 'INDUSTRY',
  PWR: 'POWER',
  DEF: 'DEFENSE',
  INF: 'INFANTRY',
  VEH: 'VEHICLES',
  AIR: 'AIR',
  SPC: 'SPECIAL',
};

/** Power bar segment pitch (2 px lit + 1 px gap). */
const SEG = 3;

export class Sidebar {
  readonly view = new Container();
  private readonly bg: PanelBox;
  readonly radar: Radar;
  private readonly cash = new PixelText({ color: INK.accent });
  private readonly rate = new PixelText({ color: INK.good, align: 'right' });
  private readonly matIcons: Sprite[] = [];
  private readonly matText: PixelText[] = [];
  private readonly creditsRegion: Region;
  /** A press on a material opens the trade window on it (D-CLIENT-48). */
  private readonly matRegions: Region[] = [];
  private readonly more: Button;
  private readonly listBg: PanelBox;
  private readonly list = new Container();
  private readonly listRows: { icon: Sprite; name: PixelText; amount: PixelText; rate: PixelText; region: Region }[] = [];
  private readonly power = new Graphics();
  private readonly powerRegion: Region;
  private readonly buttons: Button[];
  private readonly tabs: Button[];
  readonly grid: CameoGrid;
  private readonly up: Button;
  private readonly down: Button;
  private l: SidebarLayout | null = null;
  private listOpen = false;
  // change keys / animated values
  private shownCash = -1;
  private cashKey = -1;
  private rateKey = NaN;
  private mats: MaterialId[] = [];
  private matsAt = -1e9;
  private matKeys: number[] = [-1, -1, -1, -1];
  private listAt = -1e9;
  private readonly pm: PowerModel = { gen: 0, demand: 0, state: 'ok', satisfaction: 1000 };
  private powerKey = -1;
  private readonly listRect = { x: 0, y: 0, w: 112, h: 6 + MATERIALS.length * 9 };
  private lastNow = 0;
  private readonly items: CameoItem[] = [];
  private readonly powers: PowerItem[] = [];

  constructor(private readonly ctx: HudCtx) {
    const base = ctx.layers.base;
    base.addChild(this.view);
    this.bg = new PanelBox(ctx.regions, 'sidebar', STYLE.panel);
    this.view.addChild(this.bg.view);
    // Radar: click/drag = PanTo; Alt+click or long-press = Ping (§17.1, §18.3).
    let pinging = false;
    this.radar = new Radar(ctx.client, ctx.regions, 'radar', {
      press: (x, y, e) => {
        pinging = e.alt;
        ctx.emit(e.alt ? { t: 'Ping', x, y } : { t: 'PanTo', x, y });
        if (!e.alt && touchAiming(ctx)) ctx.emit({ t: 'AimAt', x, y });
      },
      drag: (x, y) => {
        if (pinging) return;
        ctx.emit({ t: 'PanTo', x, y });
        if (touchAiming(ctx)) ctx.emit({ t: 'AimAt', x, y });
      },
      longPress: (x, y) => ctx.emit({ t: 'Ping', x, y }),
    });
    this.view.addChild(this.radar.view);
    this.view.addChild(this.cash, this.rate);
    // The money opens the trade window (D-CLIENT-48).
    this.creditsRegion = ctx.regions.add(new Region('credits', { tap: () => ctx.emit({ t: 'Trade' }) }));
    this.creditsRegion.z = Z_BUTTON;
    for (let i = 0; i < 4; i++) {
      const s = new Sprite();
      s.eventMode = 'none';
      const t = new PixelText({ color: INK.text });
      this.matIcons.push(s);
      this.matText.push(t);
      this.view.addChild(s, t);
      this.matRegions.push(this.materialRegion(`material-${i}`, () => this.mats[i], Z_BUTTON));
    }
    this.more = ctx.button(this.view, {
      name: 'materials-more',
      label: '\u2192',
      tap: () => {
        this.listOpen = !this.listOpen;
        this.listAt = -1e9;
        // They open in the same place.
        if (this.listOpen) ctx.emit({ t: 'Trade', open: false });
      },
      tooltip: () => ({ title: this.listOpen ? 'HIDE MATERIALS' : 'ALL MATERIALS', lines: [{ text: 'Full list with rates (+/-/s).', color: INK.dim }] }),
    });
    // Materials list popup (left of the sidebar).
    this.listBg = new PanelBox(ctx.regions, 'materials-list', STYLE.panel, Z_POPUP);
    ctx.layers.popup.addChild(this.listBg.view, this.list);
    for (let i = 0; i < MATERIALS.length; i++) {
      const icon = new Sprite(sharedIcon(MATERIALS[i]) ?? undefined);
      icon.eventMode = 'none';
      const row = {
        icon,
        name: new PixelText({ color: INK.text }),
        amount: new PixelText({ color: INK.white, align: 'right' }),
        rate: new PixelText({ color: INK.dim, align: 'right' }),
        region: this.materialRegion(`materials-${MATERIALS[i]}`, () => MATERIALS[i], Z_POPUP_BUTTON),
      };
      row.name.setText(MATERIAL_SHORT[MATERIALS[i]]);
      this.list.addChild(icon, row.name, row.amount, row.rate);
      this.listRows.push(row);
    }
    this.view.addChild(this.power);
    const st = ctx.st;
    this.buttons = [
      ctx.button(this.view, {
        name: 'repair',
        label: 'REPAIR',
        tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'repair' ? 'normal' : 'repair' }),
        tooltip: () => ({ title: 'REPAIR MODE (J)', lines: [{ text: 'Click your structures to toggle repair.', color: INK.dim }] }),
      }),
      ctx.button(this.view, {
        name: 'sell',
        label: 'SELL',
        tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'sell' ? 'normal' : 'sell' }),
        tooltip: () => ({ title: 'SELL MODE (K)', lines: [{ text: 'Click your structures or plans to sell them.', color: INK.dim }] }),
      }),
      ctx.button(this.view, {
        name: 'grid',
        label: 'GRID',
        tap: () => ctx.emit({ t: 'ToggleOverlay', overlay: 'grid' }),
        tooltip: () => ({ title: 'GRID & BUILD AREA (O)', lines: [{ text: 'Show the tile grid and where you can build.', color: INK.dim }] }),
      }),
    ];
    this.tabs = TABS.map((tab, i) =>
      ctx.button(this.view, {
        name: `tab-${tab}`,
        label: tab,
        tap: () => ctx.emit({ t: 'SidebarTab', tab }),
        tooltip: () => ({ title: `${TAB_NAMES[tab]} (F${i + 1})` }),
      }),
    );
    this.grid = new CameoGrid(ctx.regions, 'cameos', cameoGestures(ctx, false));
    this.view.addChild(this.grid.view);
    this.up = ctx.button(this.view, { name: 'scroll-up', label: '\u2191', tap: () => ctx.emit({ t: 'SidebarScroll', delta: -1 }) });
    this.down = ctx.button(this.view, { name: 'scroll-down', label: '\u2193', tap: () => ctx.emit({ t: 'SidebarScroll', delta: 1 }) });
    this.radar.region.tooltip = (): TooltipSpec =>
      this.radar.online
        ? { title: 'RADAR', lines: [{ text: 'Click/drag: move camera. Alt+click: ping.', color: INK.dim }] }
        : { title: 'RADAR OFFLINE', lines: [{ text: 'Needs a Comms Array on a fully powered Grid.', color: INK.bad }] };
    this.powerRegion = ctx.regions.add(new Region('power', { tooltip: () => this.powerTooltip() }));
    this.powerRegion.z = Z_BUTTON;
  }

  private materialRegion(name: string, which: () => MaterialId | undefined, z: number): Region {
    const { ctx } = this;
    const r = ctx.regions.add(
      new Region(name, {
        tap: () => {
          const material = which();
          if (!material) return;
          this.listOpen = false;
          ctx.emit({ t: 'Trade', material });
        },
        tooltip: () => {
          const m = which();
          // The trade window beside it says all of that, and the tooltip would lie over it.
          return m && !ctx.st.trade ? materialTooltip(ctx.client.view!.you, m) : null;
        },
      }),
    );
    r.z = z;
    return r;
  }

  layout(l: SidebarLayout): void {
    this.l = l;
    this.bg.set(l.back);
    this.radar.layout(l.radar);
    this.creditsRegion.setRect(l.credits);
    this.cash.position.set(l.credits.x + 1, l.credits.y + 2);
    this.rate.position.set(l.credits.x + l.credits.w - 1, l.credits.y + 2);
    const slot = Math.floor(l.materials.w / 4);
    for (let i = 0; i < 4; i++) {
      this.matIcons[i].position.set(l.materials.x + i * slot, l.materials.y + 1);
      this.matText[i].position.set(l.materials.x + i * slot + 8, l.materials.y + 2); // "1.2K" fills the slot
      this.matRegions[i].set(l.materials.x + i * slot, l.materials.y, slot, l.materials.h, !!this.mats[i]);
    }
    this.more.setRect(l.more);
    this.buttons.forEach((b, i) => b.setRect(l.buttons[i]));
    this.tabs.forEach((b, i) => b.setRect(l.tabs[i]));
    this.grid.layout(l.grid, this.ctx.st.layout === 'tablet');
    this.up.setRect(l.scrollUp);
    this.down.setRect(l.scrollDown);
    this.powerRegion.setRect(l.power);
    this.powerKey = -1;
    const lr = this.listRect;
    lr.x = l.rect.x - 2 - lr.w;
    lr.y = Math.max(2, Math.min(l.materials.y - 2, l.rect.h - 2 - lr.h));
    this.listAt = -1e9;
    this.matKeys.fill(-1);
  }

  update(now: number): void {
    const l = this.l;
    const c = this.ctx.client;
    const st = this.ctx.st;
    const v = c.view;
    if (!l || !v) return;
    const dt = Math.min(250, now - this.lastNow);
    this.lastNow = now;
    const you = v.you;
    this.radar.update(now);

    // ---- credits (ticks digit by digit toward the bank, §18.3) ----
    const target = Math.floor(you.cash / 1000);
    this.shownCash = this.shownCash < 0 ? target : tickCounter(this.shownCash, target, dt);
    if (this.shownCash !== this.cashKey) {
      this.cashKey = this.shownCash;
      this.cash.setText(`$ ${fmtCredits(this.shownCash)}`);
    }
    if (you.cashRate !== this.rateKey) {
      this.rateKey = you.cashRate;
      this.rate.setText(fmtRate(you.cashRate), you.cashRate < 0 ? INK.bad : you.cashRate > 0 ? INK.good : INK.dim);
    }

    // ---- materials strip (re-ranked at 2 Hz so slots don't flicker) ----
    if (now - this.matsAt > 500) {
      this.matsAt = now;
      this.mats = topMaterials(you.materials, you.materialRates, 4);
    }
    for (let i = 0; i < 4; i++) {
      const id = this.mats[i];
      const icon = this.matIcons[i];
      const txt = this.matText[i];
      this.matRegions[i].active = !!id;
      if (!id) {
        icon.visible = false;
        if (this.matKeys[i] !== -2) txt.setText(i === 0 ? 'NO MATERIALS' : '', INK.dim);
        this.matKeys[i] = -2;
        continue;
      }
      icon.visible = true;
      const tex = sharedIcon(id);
      if (tex && icon.texture !== tex) icon.texture = tex;
      const amount = Math.floor(you.materials[id] / 1000);
      const key = amount * 16 + MATERIALS.indexOf(id);
      if (key !== this.matKeys[i]) {
        this.matKeys[i] = key;
        txt.setText(fmtShort(amount), INK.text);
      }
    }
    this.more.setLabel(this.listOpen ? '\u2190' : '\u2192');
    this.updateList(now);

    // ---- power bar ----
    this.drawPower(now);

    // ---- buttons / tabs ----
    this.buttons[0].active = st.mode === 'repair';
    this.buttons[1].active = st.mode === 'sell';
    this.buttons[2].active = st.overlays.grid;
    const all = you.buildables;
    const powers = spcPowers(c, st.aim?.kind ?? null, this.powers);
    for (let i = 0; i < TABS.length; i++) {
      const tab = TABS[i];
      const b = this.tabs[i];
      b.active = st.sidebar.tab === tab;
      let any = false;
      let busy = false;
      for (let k = 0; k < all.length; k++) {
        const x = all[k];
        if (x.tab !== tab) continue;
        if (x.enabled) any = true;
        if (x.kind === 'unit' && x.queued > 0) busy = true;
      }
      for (let k = 0; k < powers.length; k++) if (powers[k].tab === tab && powerReady(powers[k])) any = true;
      b.muted = !any;
      b.setBadge(busy ? '\u2022' : '', INK.good);
    }

    // ---- cameo grid ----
    const items = tabItems(all, st.sidebar.tab, this.items, powers);
    const rows = this.grid.visibleRows;
    const scroll = clampScroll(st.sidebar.scroll, items.length, this.grid.cols, rows);
    if (scroll !== st.sidebar.scroll) st.sidebar.scroll = scroll;
    const hv = this.ctx.hover;
    this.grid.setHover(this.ctx.ui.hover === this.grid.region ? hv.x : NaN, hv.y);
    const blink = (Math.floor(now / 250) & 1) === 1;
    this.grid.update(items, scroll, you.queues, st.placement?.defId ?? null, this.ctx.myRamp(), blink);
    const ms = maxScroll(items.length, this.grid.cols, rows);
    this.up.disabled = scroll <= 0;
    this.down.disabled = scroll >= ms;
  }

  private updateList(now: number): void {
    // It opens where the trade window does.
    if (this.ctx.st.trade) this.listOpen = false;
    const open = this.listOpen;
    this.list.visible = open;
    for (const row of this.listRows) row.region.active = open && row.region.w > 0;
    if (!open) {
      this.listBg.set(null);
      return;
    }
    const lr = this.listRect;
    this.listBg.set(lr);
    if (now - this.listAt < 500) return;
    this.listAt = now;
    const you = this.ctx.client.view!.you;
    for (let i = 0; i < MATERIALS.length; i++) {
      const id = MATERIALS[i];
      const row = this.listRows[i];
      const y = lr.y + 3 + i * 9;
      row.icon.position.set(lr.x + 3, y);
      row.name.position.set(lr.x + 13, y + 1);
      row.amount.position.set(lr.x + 72, y + 1);
      row.rate.position.set(lr.x + lr.w - 3, y + 1);
      row.region.set(lr.x + 1, y - 1, lr.w - 2, 9);
      const amount = Math.floor(you.materials[id] / 1000);
      const rate = you.materialRates[id];
      row.name.setColor(amount > 0 || rate !== 0 ? INK.text : INK.dim);
      row.amount.setText(fmtShort(amount), amount > 0 ? INK.white : INK.dim);
      row.rate.setText(fmtRate(rate), rate > 0 ? INK.good : rate < 0 ? INK.bad : INK.dim);
    }
  }

  private drawPower(now: number): void {
    const l = this.l!;
    const you = this.ctx.client.view!.you;
    const r = l.power;
    const n = Math.max(1, Math.floor((r.h - 2) / SEG));
    const pm = powerModel(you.power, n, this.pm);
    const flashOn = pm.state !== 'critical' || this.ctx.st.settings.reduceFlashing || (Math.floor(now / 300) & 1) === 0;
    // Numeric change key (no per-frame strings); layout() resets it when the rect moves.
    const state = pm.state === 'ok' ? 0 : pm.state === 'low' ? 1 : 2;
    const key = (((n * 256 + pm.gen) * 256 + pm.demand) * 4 + state) * 2 + (flashOn ? 1 : 0);
    if (key === this.powerKey) return;
    this.powerKey = key;
    const g = this.power;
    g.clear();
    g.rect(r.x, r.y, r.w, r.h).fill(paletteRGB(P.ink));
    const lit = pm.state === 'ok' ? P.brightGreen : pm.state === 'low' ? P.yellow : flashOn ? P.brightRed : P.bloodDark;
    const bottom = r.y + r.h - 1;
    for (let i = 0; i < n; i++) {
      const y = bottom - (i + 1) * SEG + 1;
      g.rect(r.x + 1, y, r.w - 2, SEG - 1).fill(paletteRGB(i < pm.gen ? lit : P.night));
    }
    // Demand marker: a white notch across the bar plus 1 px outside on the right (§18.3).
    if (pm.demand > 0) {
      const y = bottom - pm.demand * SEG;
      g.rect(r.x, y, r.w + 1, 1).fill(paletteRGB(P.white));
    }
  }

  private powerTooltip(): TooltipSpec {
    const p = this.ctx.client.view?.you.power;
    if (!p) return { title: 'POWER' };
    const sat = Math.round(p.satisfaction / 10);
    const pm = this.pm;
    return {
      title: `POWER ${sat}%`,
      lines: [
        { text: `GEN ${Math.round(p.gen / 1000)} PU/S`, color: INK.good },
        { text: `USE ${Math.round(p.demand / 1000)} PU/S`, color: pm.state === 'ok' ? INK.text : pm.state === 'low' ? INK.warn : INK.bad },
        ...(p.cap > 0 ? [{ text: `BATTERY ${Math.round(p.stored / 1000)}/${Math.round(p.cap / 1000)}`, color: INK.info }] : []),
      ],
    };
  }

  destroy(): void {
    this.radar.destroy();
    this.view.destroy({ children: true });
    this.listBg.view.destroy();
    this.list.destroy({ children: true });
  }
}
