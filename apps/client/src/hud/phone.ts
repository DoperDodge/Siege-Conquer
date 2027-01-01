// Phone layout (§18.4 Mindustry style, §17.4 touch controls), drawn when state.layout === 'phone':
//   top row: [MENU] clock · phase timer · alive (timers on a 2nd line) · [RELIC] (top centre, opens the
//   relic slots, and under them what the ship carries, §15.1) · pause/speed (local skirmish) · minimap top-right
//   (tap = full map, tap the full map to jump, long-press = ping);
//   bottom-right build panel: 4×3 cameo grid that scrolls (unit categories live here too), category
//   column on the far right, selected-item info row with cost + hotkey (tap = Build 1, long-press = 5);
//   bottom-left clusters as pixel icons: [Q][E](+LOCK) · [BREAK][ROTATE][DIAG] · [X][PAUSE][UNITS][OK]
//   → SetMode sell, Rotate, ToggleDiagonal, CancelPlans, QueuePause plans, SetMode command, ConfirmPlans;
//   cash + income (tap = the trade window, with all your materials) and a compact power bar under them;
//   a compact command card (bottom centre) while own units are selected or command mode is on: orders, a button
//   for each ability of theirs, UNLOAD. Settings.leftHanded mirrors everything (layout.ts).
//   Over the whole map (Tactical View, D-CLIENT-46; two fingers together, or TACTICAL beside the full map) the build
//   panel and the minimap are away, and [×] leads back.
import { CONTRABAND, relicDef } from '@fallpoint/shared';
import { P, paletteRGB } from '@fallpoint/shared/data/palette';
import type { BuildableView, ViewSnapshot } from '@fallpoint/shared/net/index';
import { Container, Graphics, Sprite } from 'pixi.js';
import { heldContraband, selectedUnits, type HeldItem } from '../game/abilities';
import { selectionActions, type SelAction } from '../game/actions';
import { ABILITY_KEYS, abilityItems, abilityTooltip, heldTooltip, showAbility, showHeld, type AbilityItem } from './abilities';
import { StructCard, firstFit } from './actions';
import { touchAiming } from './aim';
import { CameoGrid, cameoGestures, costText, powerRowTexts } from './cameos';
import { defName, type HudCtx } from './context';
import { TABS, clampScroll, maxScroll, phoneCashTap, phoneClockRect, phoneCommandRect, phoneCountAt, relicMenu, rowRects, type PhoneLayout, type Rect } from './layout';
import { isPowerId, powerReady, spcPowers, type PowerItem } from '../game/powers';
import { fmtInt, fmtRate, powerModel, powerSegments, tabItems, type CameoItem, type PowerModel } from './model';
import { powerReadout } from './notes';
import { INK, STYLE, Solid, drawPanel } from './panel';
import { Radar } from './radar';
import { Region, Z_BUTTON, Z_POPUP, Z_POPUP_BUTTON } from './regions';
import { CommanderBar, useRelic } from './selection';
import { TAB_NAMES } from './sidebar';
import { fitWidth, PixelText, textWidth } from './text';
import { ClockControls, TopText } from './topbar';
import { abilityIcon, ditherTexture, hudIcon, sharedIcon } from './textures';
import { PanelBox, type Button } from './widgets';

/** Compact power bar: segment pitch (3 px lit + 1 px gap). */
const PSEG = 4;

type Popup = 'none' | 'map' | 'relic';

const NOTHING: readonly AbilityItem[] = [];

export class PhoneHud {
  private readonly view = new Container();
  private readonly ctx: HudCtx;
  private l: PhoneLayout | null = null;
  // ---- top row ----
  private readonly menu: Button;
  private readonly top: TopText;
  private readonly topBg: PanelBox;
  private readonly relic: Button;
  private readonly clock: ClockControls;
  private readonly minimap: Radar;
  /** Back from the whole map. */
  private readonly mapClose: Button;
  // ---- popups ----
  private popup: Popup = 'none';
  private readonly scrim: Region;
  private readonly shade = new Sprite();
  private readonly fullMap: Radar;
  private readonly fullClose: Button;
  private readonly fullOpen: Button;
  private readonly relicBg: PanelBox;
  private readonly relicSlots: Button[];
  // ---- build panel ----
  private readonly panel: PanelBox;
  private readonly tabsBg: PanelBox;
  private readonly tabsJoin = new Solid(STYLE.panel.fill);
  private tabsShown: boolean | null = null;
  private readonly cats: Button[];
  readonly grid: CameoGrid;
  private readonly infoBg = new Graphics();
  private readonly info = new PixelText({ color: INK.text });
  private readonly up: Button;
  private readonly down: Button;
  private picked: string | null = null;
  private infoId: string | null | undefined = undefined;
  private infoFlags = -2;
  private readonly items: CameoItem[] = [];
  private readonly powers: PowerItem[] = [];
  // ---- clusters ----
  private readonly cmdr: CommanderBar;
  private readonly brk: Button;
  private readonly rot: Button;
  private readonly diag: Button;
  private readonly cancel: Button;
  private readonly pause: Button;
  private readonly units: Button;
  private readonly ok: Button;
  // ---- cash / power ----
  private readonly cashBg: PanelBox;
  private readonly cash = new PixelText({ color: INK.accent });
  private readonly rate = new PixelText({ color: INK.good, align: 'right' });
  private readonly powerBg: PanelBox;
  private readonly powerLabel = new PixelText({ color: INK.dim });
  private readonly powerBar = new Graphics();
  private readonly pm: PowerModel = { gen: 0, demand: 0, state: 'ok', satisfaction: 1000 };
  private cashKey = -1;
  private rateKey = NaN;
  private powerKey = -1;
  private okKey = -1;
  // ---- compact command card ----
  private readonly cardBg: PanelBox;
  /** Five for any unit, one for each thing the selected ones can do (Z / X / C), and a transport's Unload. */
  private readonly cardButtons: Button[];
  private readonly cardDoes: Button[];
  private readonly cardUnload: Button;
  private readonly cardCount = new PixelText({ color: INK.white, shadow: P.ink });
  private cardKey = -1;
  /** Between the count and its word: a space, or a new line beside the card. */
  private cardGap = ' ';
  private readonly relicKeys: (string | null | undefined)[] = [undefined, undefined];
  /** What the ship carries, by kind: rows of the RELIC menu, under the slots. */
  private readonly holdRows: Button[];
  private held: HeldItem[] = [];
  private heldFrom: readonly string[] | null = null;
  // Own-unit count of the selection, recomputed only when the selection or the snapshot changes.
  private selFor: unknown = null;
  private selVersion = -1;
  private selUnits = 0;
  /** What they can do, and the selected transports' Unload (D-CLIENT-30), recomputed with selUnits. */
  private does: AbilityItem[] = [];
  private selActs: SelAction[] = [];
  private unloadAct: SelAction | null = null;
  /** Which buttons the card shows: 1 the five, 2 / 4 / 8 Z / X / C, 16 Unload. */
  private cardShows = -1;
  private cardRect: Rect | null = null;
  private readonly structCard: StructCard;

  constructor(ctx: HudCtx) {
    this.ctx = ctx;
    const base = ctx.layers.base;
    const st = ctx.st;
    base.addChild(this.view);
    const v = this.view;

    // ---- top row ----
    this.menu = ctx.button(v, { name: 'menu', label: 'MENU', tap: () => ctx.emit({ t: 'Menu' }) });
    this.top = new TopText(ctx, { shadow: true, align: 'left', twoLines: true });
    this.topBg = new PanelBox(ctx.regions, 'clock', STYLE.panel);
    v.addChild(this.topBg.view, this.top.text);
    this.relic = ctx.button(v, {
      name: 'relic',
      icon: hudIcon('relic'),
      label: 'RELIC',
      tap: () => this.toggle('relic'),
    });
    this.clock = new ClockControls(ctx, v, false);
    this.minimap = new Radar(ctx.client, ctx.regions, 'minimap', {
      tap: () => this.toggle('map'),
      longPress: (x, y) => ctx.emit({ t: 'Ping', x, y }),
    });
    v.addChild(this.minimap.view);
    this.mapClose = ctx.button(v, { name: 'map-close', icon: hudIcon('cross'), tap: () => ctx.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: false }) });

    // ---- build panel ----
    this.tabsBg = new PanelBox(ctx.regions, 'category-tabs', STYLE.panel);
    this.panel = new PanelBox(ctx.regions, 'build-panel', STYLE.panel);
    v.addChild(this.tabsBg.view, this.panel.view, this.tabsJoin);
    this.cats = TABS.map((tab) =>
      ctx.button(v, {
        name: `cat-${tab}`,
        label: tab,
        tap: () => ctx.emit({ t: 'SidebarTab', tab }),
        tooltip: () => ({ title: TAB_NAMES[tab] }),
      }),
    );
    this.grid = new CameoGrid(
      ctx.regions,
      'phone-cameos',
      cameoGestures(ctx, true, (b) => {
        this.picked = b.id;
      }),
    );
    v.addChild(this.grid.view, this.infoBg, this.info);
    this.up = ctx.button(v, { name: 'scroll-up', icon: hudIcon('up'), tap: () => ctx.emit({ t: 'SidebarScroll', delta: -1 }) });
    this.down = ctx.button(v, { name: 'scroll-down', icon: hudIcon('down'), tap: () => ctx.emit({ t: 'SidebarScroll', delta: 1 }) });

    // ---- clusters (pixel icons at 2×, §18.4) ----
    this.cmdr = new CommanderBar(ctx, v, { iconScale: 2, lock: true, relics: false });
    const icon = (name: Parameters<typeof hudIcon>[0]) => hudIcon(name);
    this.brk = ctx.button(v, { name: 'break', icon: icon('hammer'), iconScale: 2, tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'sell' ? 'normal' : 'sell' }) });
    this.rot = ctx.button(v, { name: 'rotate', icon: icon('rotate'), iconScale: 2, tap: () => ctx.emit({ t: 'Rotate', dir: 1 }) });
    this.diag = ctx.button(v, { name: 'diagonal', icon: icon('diag'), iconScale: 2, tap: () => ctx.emit({ t: 'ToggleDiagonal' }) });
    this.cancel = ctx.button(v, { name: 'cancel-plans', icon: icon('cross'), iconScale: 2, tap: () => ctx.emit({ t: 'CancelPlans' }) });
    this.pause = ctx.button(v, {
      name: 'pause-building',
      icon: icon('pause'),
      iconScale: 2,
      // Pausing building = the commander stops assisting plans (controller: QueuePause 'plans').
      tap: () => ctx.emit({ t: 'QueuePause', cat: 'plans', paused: !!ctx.client.view?.you.cmdr.assist }),
    });
    this.units = ctx.button(v, { name: 'units', icon: icon('units'), iconScale: 2, tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'command' ? 'normal' : 'command' }) });
    this.ok = ctx.button(v, { name: 'confirm-plans', icon: icon('check'), iconScale: 2, tap: () => ctx.emit({ t: 'ConfirmPlans' }) });

    // ---- cash + power ----
    this.cashBg = new PanelBox(ctx.regions, 'cash', STYLE.readout, Z_BUTTON, { tap: () => ctx.emit({ t: 'Trade' }) });
    this.powerBg = new PanelBox(ctx.regions, 'power', STYLE.panel, Z_BUTTON, { tooltip: () => powerReadout(ctx.client) });
    this.powerLabel.setText('PWR');
    v.addChild(this.cashBg.view, this.cash, this.rate, this.powerBg.view, this.powerLabel, this.powerBar);

    // ---- compact command card ----
    this.cardBg = new PanelBox(ctx.regions, 'command-card', STYLE.panel);
    v.addChild(this.cardBg.view);
    this.cardButtons = [
      ctx.button(v, { name: 'card-army', icon: icon('army'), iconScale: 2, tap: () => ctx.emit({ t: 'SelectSpecial', what: 'army' }) }),
      ctx.button(v, { name: 'card-amove', icon: icon('amove'), iconScale: 2, tap: () => ctx.emit({ t: 'SetMode', mode: st.mode === 'attack_move' ? 'command' : 'attack_move' }) }),
      ctx.button(v, { name: 'card-queue', icon: icon('queue'), iconScale: 2, tap: () => ctx.emit({ t: 'QueueToggle' }) }),
      ctx.button(v, { name: 'card-stop', icon: sharedIcon('stop'), iconScale: 2, tap: () => ctx.emit({ t: 'UnitOrder', order: 'stop' }) }),
      ctx.button(v, { name: 'card-hold', icon: sharedIcon('hold'), iconScale: 2, tap: () => ctx.emit({ t: 'UnitOrder', order: 'hold' }) }),
    ];
    this.cardDoes = ABILITY_KEYS.map((key) => {
      const item = () => this.does.find((a) => a.key === key);
      return ctx.button(v, {
        name: `card-${key}`,
        icon: null,
        iconScale: 2,
        tap: () => item() && ctx.emit({ t: 'Ability', slot: key }),
        tooltip: () => {
          const a = item();
          return a ? abilityTooltip(a, ctx.client) : null;
        },
      });
    });
    this.cardUnload = ctx.button(v, {
      name: 'card-unload',
      icon: icon('unload'),
      iconScale: 2,
      tap: () => {
        const a = this.unloadAct;
        if (a && !a.reason) ctx.emit(a.intent);
      },
    });
    // Your structure's actions (Core upgrade, research, Coolant / Water Boost, a garrison's Unload): phones have no
    // selection panel, so they get this card in the command card's spot.
    this.structCard = new StructCard(ctx, v);
    v.addChild(this.cardCount);

    // ---- popups: modal scrim (tap outside closes), full map, relic slots ----
    const pop = ctx.layers.popup;
    this.shade.eventMode = 'none';
    this.shade.visible = false;
    pop.addChild(this.shade);
    this.scrim = ctx.regions.add(new Region('scrim', { tap: () => this.toggle('none') }));
    this.scrim.z = Z_POPUP - 1;
    this.fullMap = new Radar(ctx.client, ctx.regions, 'full-map', {
      tap: (x, y) => {
        ctx.emit({ t: 'PanTo', x, y });
        if (touchAiming(ctx)) ctx.emit({ t: 'AimAt', x, y });
        this.toggle('none');
      },
      longPress: (x, y) => ctx.emit({ t: 'Ping', x, y }),
    });
    this.fullMap.region.z = Z_POPUP;
    this.fullMap.setVisible(false);
    pop.addChild(this.fullMap.view);
    this.fullClose = ctx.button(pop, { name: 'full-map-close', icon: hudIcon('cross'), z: Z_POPUP_BUTTON, tap: () => this.toggle('none') });
    // Over the whole map this popup closes by itself (layout).
    this.fullOpen = ctx.button(pop, { name: 'full-map-open', label: 'TACTICAL', z: Z_POPUP_BUTTON, tap: () => ctx.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: true }) });
    this.relicBg = new PanelBox(ctx.regions, 'relic-menu', STYLE.panel, Z_POPUP);
    pop.addChild(this.relicBg.view);
    this.relicSlots = [0, 1].map((slot) =>
      ctx.button(pop, {
        name: `relic-slot-${slot}`,
        label: 'EMPTY',
        z: Z_POPUP_BUTTON,
        tap: () => {
          useRelic(ctx, slot as 0 | 1);
          this.toggle('none');
        },
        longPress: (e) => {
          const id = ctx.client.view?.you.relics[slot];
          if (id) ctx.st.infoCard = { defId: id, ...ctx.toScreen(e.hx, e.hy) };
        },
      }),
    );
    this.holdRows = CONTRABAND.map((_, i) =>
      ctx.button(pop, {
        name: `hold-${i}`,
        label: '',
        icon: null,
        z: Z_POPUP_BUTTON,
        tap: () => {
          const h = this.held[i];
          if (h) ctx.emit({ t: 'Contraband', item: h.def.id });
          this.toggle('none');
        },
        tooltip: () => heldTooltip(this.held[i], i, ctx.client.view),
      }),
    );
    this.toggle('none');
  }

  /** Open / close the full map or the relic menu (opening one closes the other). */
  private toggle(p: Popup): void {
    this.popup = this.popup === p ? 'none' : p;
    const l = this.l;
    const open = this.popup !== 'none';
    const f = l?.canvas.full;
    if (f) this.scrim.set(f.x, f.y, f.w, f.h, open);
    else this.scrim.active = false;
    const map = this.popup === 'map';
    this.shade.visible = map;
    this.fullMap.setVisible(map);
    this.fullClose.setVisible(map);
    this.fullOpen.setVisible(map);
    this.placeMenu();
    this.relic.active = this.popup === 'relic';
  }

  /** The RELIC menu, while it is open: a row for each slot and for each kind the ship carries. */
  private placeMenu(): void {
    const n = this.popup === 'relic' && this.l ? 2 + this.held.length : 0;
    const m = n ? relicMenu(this.l!, n) : null;
    this.relicBg.set(m && m.rect);
    [...this.relicSlots, ...this.holdRows].forEach((b, i) => {
      if (m && i < n) b.setRect(m.rows[i]);
      b.setVisible(i < n);
    });
  }

  /**
   * The category tabs, with the part of their column above the build panel. The aim card covers only the panel. Over the
   * whole map both are away.
   */
  private showTabs(on: boolean): void {
    if (this.l?.map) on = false;
    if (on === this.tabsShown) return;
    this.tabsShown = on;
    for (const b of this.cats) b.setVisible(on);
    // One L-shaped panel: the column runs in under the build panel, whose border is painted over between them.
    const t = on ? (this.l?.tabsTop ?? null) : null;
    this.tabsBg.set(t && { ...t, h: t.h + 4 });
    this.tabsJoin.place(t ? t.x + 2 : 0, t ? t.y + t.h : 0, t ? t.w - 4 : 0, 2);
  }

  /** The structure card, while it is open. */
  get card(): Rect | null {
    return this.structCard.rect;
  }

  /** How far down it reaches from the top of the whole map (0: it isn't there). */
  get cardReach(): number {
    return this.structCard.reach;
  }

  layout(l: PhoneLayout): void {
    this.l = l;
    this.menu.setRect(l.menu);
    this.top.setLines(l.topLines);
    this.top.setMaxWidth(l.topW);
    this.top.text.position.set(l.topText.x, l.topText.y);
    this.top.text.setAlign(l.topText.align);
    this.relic.setRect(l.relic);
    this.clock.layout(l.controls);
    this.minimap.layout(l.minimap, STYLE.frame);
    this.minimap.setVisible(!l.map);
    if (l.close) this.mapClose.setRect(l.close);
    this.mapClose.setVisible(l.map);
    // Build panel.
    this.panel.set(l.map ? null : l.buildPanel);
    this.cats.forEach((b, i) => b.setRect(l.cats[i]));
    this.tabsShown = null;
    this.showTabs(true);
    this.grid.layout(l.grid, true);
    this.grid.setVisible(!l.map);
    this.infoBg.visible = this.info.visible = !l.map;
    this.infoBg.clear();
    drawPanel(this.infoBg, l.info.x, l.info.y, l.info.w, l.info.h, STYLE.inset);
    this.info.position.set(l.info.x + 3, l.info.y + 4);
    this.up.setRect(l.scrollUp);
    this.down.setRect(l.scrollDown);
    this.up.setVisible(!l.map);
    this.down.setVisible(!l.map);
    // Clusters.
    const c = l.clusters;
    this.cmdr.layout(c.q, c.e, c.lock);
    this.brk.setRect(c.brk);
    this.rot.setRect(c.rot);
    this.diag.setRect(c.diag);
    this.cancel.setRect(c.x);
    this.pause.setRect(c.pause);
    this.units.setRect(c.units);
    this.ok.setRect(c.ok);
    // Cash + power.
    this.cashBg.set(l.cash);
    this.cashBg.region.setRect(phoneCashTap(l));
    this.cash.position.set(l.cash.x + 3, l.cash.y + 2);
    this.rate.position.set(l.cash.x + l.cash.w - 3, l.cash.y + 2);
    this.powerBg.set(l.power);
    this.powerLabel.position.set(l.power.x + 3, l.power.y + 2);
    this.cardShows = -1;
    this.structCard.layout(l.cardAnchor, l.cardArea, l.mirrored, l.map);
    // Popups.
    const { full } = l.canvas;
    this.shade.texture = ditherTexture(full.w, full.h, P.ink);
    this.shade.position.set(full.x, full.y);
    this.fullMap.layout(l.fullMap);
    this.fullClose.setRect(l.fullClose);
    this.fullOpen.setRect(l.fullOpen);
    // Re-apply the open popup to the new rects; the full map closes over the whole map.
    const p = l.map && this.popup === 'map' ? 'none' : this.popup;
    this.popup = 'none';
    this.toggle(p);
    this.cashKey = -1;
    this.rateKey = NaN;
    this.powerKey = -1;
    this.infoId = undefined;
    this.cardKey = -1;
    this.relicKeys[0] = this.relicKeys[1] = undefined;
    this.okKey = -1;
  }

  update(now: number): void {
    const l = this.l;
    const c = this.ctx.client;
    const st = this.ctx.st;
    const v = c.view;
    if (!l || !v) return;
    const you = v.you;
    this.top.update();
    const { textW, textH } = this.top.text;
    this.topBg.set(textW ? phoneClockRect(l, textW, textH) : null);
    this.clock.update();
    if (!l.map) this.minimap.update(now);
    if (this.popup === 'map') this.fullMap.update(now);

    // ---- RELIC button + its menu ----
    const carried = you.relics.length + you.contraband.length;
    this.relic.muted = carried === 0;
    this.relic.setSub(carried ? String(carried) : '', INK.accent);
    if (you.contraband !== this.heldFrom) {
      this.heldFrom = you.contraband;
      this.held = heldContraband(you);
      this.placeMenu();
    }
    if (this.popup === 'relic') {
      this.held.forEach((h, i) => {
        const b = this.holdRows[i];
        b.setLabel(h.def.name.toUpperCase());
        b.setSub(showHeld(b, h, v, st.aim?.ability), INK.bad);
      });
      for (let i = 0; i < 2; i++) {
        const id = you.relics[i] ?? null;
        if (id === this.relicKeys[i]) continue;
        this.relicKeys[i] = id;
        const d = id ? relicDef(id) : undefined;
        this.relicSlots[i].setLabel(d ? fitWidth(d.name.toUpperCase(), l.relicMenu.w - 10) : 'EMPTY');
        this.relicSlots[i].disabled = !id;
      }
    }

    if (!l.map) this.updatePanel(now);

    // ---- clusters ----
    this.cmdr.update();
    const pl = st.placement;
    this.brk.active = st.mode === 'sell';
    this.rot.disabled = !pl;
    this.diag.disabled = !pl;
    this.diag.active = !!pl?.diagonal;
    this.pause.active = !you.cmdr.assist;
    this.units.active = st.mode === 'command' || st.mode === 'attack_move';
    const ghosts = pl ? pl.ghosts.length : 0;
    // OK also fires an aimed power (ConfirmPlans → the controller), like the aim card's USE.
    this.ok.disabled = ghosts === 0 && !(st.mode === 'aim' && st.aim);
    if (ghosts !== this.okKey) {
      this.okKey = ghosts;
      this.ok.setBadge(ghosts > 0 ? String(ghosts) : '', INK.accent);
    }

    // ---- cash + power ----
    const cash = Math.floor(you.cash / 1000);
    if (cash !== this.cashKey) {
      this.cashKey = cash;
      this.cash.setText(`$${fmtInt(cash)}`);
    }
    if (you.cashRate !== this.rateKey) {
      this.rateKey = you.cashRate;
      this.rate.setText(fmtRate(you.cashRate), you.cashRate < 0 ? INK.bad : you.cashRate > 0 ? INK.good : INK.dim);
    }
    this.drawPower(now);
    this.updateCards(l, v);
  }

  /** The build panel: its tabs, cameos and info row. */
  private updatePanel(now: number): void {
    const c = this.ctx.client;
    const st = this.ctx.st;
    const { you } = c.view!;
    this.showTabs(st.mode !== 'aim' || !st.aim);
    const all = you.buildables;
    const powers = spcPowers(c, st.aim?.kind ?? null, this.powers);
    for (let i = 0; i < TABS.length; i++) {
      const tab = TABS[i];
      const b = this.cats[i];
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
    const items = tabItems(all, st.sidebar.tab, this.items, powers);
    const rows = this.grid.visibleRows;
    const scroll = clampScroll(st.sidebar.scroll, items.length, this.grid.cols, rows);
    if (scroll !== st.sidebar.scroll) st.sidebar.scroll = scroll;
    const blink = (Math.floor(now / 250) & 1) === 1;
    this.grid.setHover(NaN, NaN);
    this.grid.update(items, scroll, you.queues, st.placement?.defId ?? null, this.ctx.myRamp(), blink);
    const ms = maxScroll(items.length, this.grid.cols, rows);
    this.up.disabled = scroll <= 0;
    this.down.disabled = scroll >= ms;
    this.updateInfo(all, powers);
  }

  /** The compact command card, and a structure's card. */
  private updateCards(l: PhoneLayout, v: ViewSnapshot): void {
    const st = this.ctx.st;
    if (this.selFor !== v || this.selVersion !== st.selectionVersion) {
      this.selFor = v;
      this.selVersion = st.selectionVersion;
      this.selUnits = selectedUnits(this.ctx.client).length;
      this.does = abilityItems(this.ctx.client);
      this.selActs = this.selUnits ? selectionActions(this.ctx.client, st.selection, this.selActs) : [];
      const a = this.selActs[0];
      this.unloadAct = a && a.kind === 'unload' && a.transport ? a : null;
    }
    const n = this.selUnits;
    const card = n > 0 || st.mode === 'command' || st.mode === 'attack_move';
    // Five buttons; the card widens for what the units can do and, last, for Unload.
    const ua = card ? this.unloadAct : null;
    const does = card ? this.does : NOTHING;
    let shows = (card ? 1 : 0) + (ua ? 16 : 0);
    for (const a of does) shows += 2 << ABILITY_KEYS.indexOf(a.key);
    if (shows !== this.cardShows || !this.cardRect) {
      this.cardShows = shows;
      this.cardDoes.forEach((b, i) => b.setVisible((shows & (2 << i)) !== 0));
      this.cardUnload.setVisible(!!ua);
      const row = [...this.cardButtons, ...this.cardDoes.filter((b) => b.visible), ...(ua ? [this.cardUnload] : [])];
      const cr = (this.cardRect = phoneCommandRect(l, row.length));
      rowRects(cr.x + 3, cr.y + 3, cr.w - 6, cr.h - 6, row.length, 2).forEach((r, i) => row[i].setRect(r));
      const at = phoneCountAt(l, cr);
      this.cardCount.setAlign(at.align);
      this.cardCount.position.set(at.x, at.y);
      this.cardGap = at.lines === 2 ? '\n' : ' ';
      this.cardKey = -1;
    }
    this.cardBg.set(card ? this.cardRect : null);
    for (let i = 0; i < this.cardButtons.length; i++) this.cardButtons[i].setVisible(card);
    for (const a of does) {
      const b = this.cardDoes[ABILITY_KEYS.indexOf(a.key)];
      b.setIcon(abilityIcon(a.def.icon ?? a.def.id));
      showAbility(b, a, v, st.aim?.ability);
    }
    if (ua) {
      this.cardUnload.disabled = !!ua.reason;
      this.cardUnload.setBadge(ua.count ? String(ua.count) : '', INK.accent);
    }
    this.cardCount.visible = card;
    this.structCard.update();
    if (card) {
      this.cardButtons[1].active = st.mode === 'attack_move';
      this.cardButtons[2].active = st.queueToggle;
      this.cardButtons[3].disabled = n === 0;
      this.cardButtons[4].disabled = n === 0;
      if (n !== this.cardKey) {
        this.cardKey = n;
        this.cardCount.setText(n > 0 ? `${n}${this.cardGap}UNIT${n === 1 ? '' : 'S'}` : `COMMAND${this.cardGap}MODE`);
      }
    }
  }

  /** Info row: the placing item, else the last tapped one: name, cost, hotkey (§18.4). */
  private updateInfo(all: readonly BuildableView[], powers: readonly PowerItem[]): void {
    const st = this.ctx.st;
    const id = st.placement?.defId ?? this.picked;
    let b: BuildableView | undefined;
    let p: PowerItem | undefined;
    if (id && isPowerId(id)) p = powers.find((x) => x.id === id);
    else if (id) for (let i = 0; i < all.length && !b; i++) if (all[i].id === id) b = all[i];
    const l = this.l!;
    if (p) {
      // A power: its name, then its cost when ready, else why not, shortened to fit a portrait phone ('RELAUNCH  OPENS
      // AT 10:00'). The wait ticks, so this one is keyed on its text.
      const text = firstFit(powerRowTexts(p), l.info.w - 6);
      if (this.infoId === text) return;
      this.infoId = text;
      this.infoFlags = -2;
      this.info.setText(text, p.blocked ? INK.bad : p.enabled && !p.stage ? INK.good : INK.warn);
      return;
    }
    // Keyed on the fields shown (rebuilt only on change; no per-frame strings when steady).
    const flags = b ? (b.afford ? 1 : 0) + (b.enabled ? 2 : 0) : -1;
    const shownId = b ? b.id : null;
    if (shownId === this.infoId && flags === this.infoFlags) return;
    this.infoId = shownId;
    this.infoFlags = flags;
    if (!b) {
      this.info.setText(firstFit(['TAP A CATEGORY, THEN AN ITEM', 'TAP A TAB, THEN AN ITEM'], l.info.w - 6), INK.dim);
      return;
    }
    // Name and cost, with the hotkey when there's room (a cost is cut by character, never dropped whole).
    const text = `${defName(b.id).toUpperCase()}  ${costText(b.cost)}`;
    const hk = b.hotkey ? `${text} [${b.hotkey}]` : text;
    const w = l.info.w - 6;
    this.info.setText(textWidth(hk) <= w ? hk : fitWidth(text, w), !b.enabled ? INK.dim : b.afford ? INK.text : INK.bad);
  }

  private drawPower(now: number): void {
    const l = this.l!;
    const p = this.ctx.client.view!.you.power;
    const r = l.power;
    const x0 = r.x + 22;
    const n = Math.max(1, Math.floor((r.x + r.w - 3 - x0 + 1) / PSEG));
    const lit = powerSegments(p, n);
    const pm = powerModel(p, n, this.pm);
    const flashOn = pm.state !== 'critical' || this.ctx.st.settings.reduceFlashing || (Math.floor(now / 300) & 1) === 0;
    const state = pm.state === 'ok' ? 0 : pm.state === 'low' ? 1 : 2;
    const key = ((n * 128 + lit) * 4 + state) * 2 + (flashOn ? 1 : 0);
    if (key === this.powerKey) return;
    this.powerKey = key;
    const g = this.powerBar;
    g.clear();
    const color = state === 0 ? P.brightGreen : state === 1 ? P.yellow : flashOn ? P.brightRed : P.bloodDark;
    for (let i = 0; i < n; i++) g.rect(x0 + i * PSEG, r.y + 3, PSEG - 1, r.h - 6).fill(paletteRGB(i < lit ? color : P.night));
  }

  /** Hide every phone popup (layout switch). */
  closePopups(): void {
    if (this.popup !== 'none') this.toggle('none');
  }

  destroy(): void {
    this.minimap.destroy();
    this.fullMap.destroy();
    this.view.destroy({ children: true });
  }
}
