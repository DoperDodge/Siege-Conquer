// In-match HUD (§18.1–§18.7, §17.3, §17.4, §13.10, §9.6), drawn inside the game canvas under the pixel
// rules of §19.1: one root Container scaled by the integer state.hudScale, every child on whole HUD px,
// bitmap fonts tinted with exact palette colours, 9-slice panels, dithering instead of alpha.
//
//   createHud(app, client): Hud — factory signature fixed by game/contracts.ts.
//
// Layouts (layout.ts, rebuilt only when the screen size, hudScale, layout kind or handedness changes, or a phone opens
// the whole map):
//   desktop / tablet → right sidebar (sidebar.ts) · top bar + clock controls (topbar.ts) · kill feed,
//     banners, alerts (feed.ts) · selection panel + command card, control groups, commander Q/E and
//     relic slots (selection.ts);
//   phone → phone.ts (top row, minimap, build panel, button clusters, compact command card) + feeds;
//   drop phase and landing (any device) → orbit.ts (the Orbital View panel, then the landing letterbox) + feeds;
//   out of the match, watching it (any device) → spectate.ts (whose view it is, who else there is to watch) + feeds;
//   the end of the match (any device) → finale.ts (letterbox, title, gold coins) + feeds;
//   desktop, tablet, phone and spectating → the status strip and the Exile's arrow (status.ts);
//   all → tooltip, info card, joystick, scoreboard (popups.ts); the aim strip / card and the Signal Scrambler's
//     player picker (aim.ts); the trade window (trade.ts).
//
// Input: the HUD owns its pointers (pointer.ts listens on app.canvas). The input module calls
// hitTest(sx, sy) on pointerdown and ignores the press when it is true, so hitTest is true exactly over
// opaque HUD panels / buttons (registered hit regions) and false over the game view. Every button emits
// intents through client.intents (context.ts).
import { Container, type Application } from 'pixi.js';
import type { GameClient } from '../game/client';
import type { Hud } from '../game/contracts';
import { orbitPhase } from '../game/drop';
import { ZOOM_TACTICAL, type Insets } from '../game/layout';
import type { Layout } from '../game/settings';
import { AimBar, PlayerPicker } from './aim';
import { HudCtx } from './context';
import { AlertList, Banner, ChatFeed, KillFeed } from './feed';
import { FinaleHud } from './finale';
import {
  computeLayout,
  feedAnchors,
  finaleLayout,
  hudCanvas,
  orbitLayout,
  spectateLayout,
  toHud,
  type DesktopLayout,
  type FeedLoad,
  type FinaleLayout,
  type HudLayout,
  type OrbitLayout,
  type PhoneLayout,
  type SpectateLayout,
} from './layout';
import { OrbitHud } from './orbit';
import { PhoneHud } from './phone';
import { HudPointer } from './pointer';
import { InfoCard, Joystick, Scoreboard, Tooltip } from './popups';
import { RegionSet } from './regions';
import { CommanderBar, GroupStrip, SelectionPanel } from './selection';
import { Sidebar } from './sidebar';
import { SpectateHud } from './spectate';
import { ExileArrow, StatusStrip } from './status';
import { TopBar } from './topbar';
import { TradeWindow } from './trade';
import type { UiPointerState } from './widgets';

/** What the HUD is for now: the match, the drop phase and the landing (§4.1, §4.4), spectating (§13.10), or the end (§3.3). */
type HudPhase = 'match' | 'orbit' | 'spectate' | 'finale';

type AnyLayout = HudLayout | OrbitLayout | SpectateLayout | FinaleLayout;

/** Components of the desktop / tablet layout. */
interface DesktopParts {
  kind: 'desktop' | 'tablet';
  sidebar: Sidebar;
  top: TopBar;
  selection: SelectionPanel;
  groups: GroupStrip;
  cmdr: CommanderBar;
}

/** Components shared by every layout. */
interface CommonParts {
  arrow: ExileArrow;
  status: StatusStrip;
  feed: KillFeed;
  chat: ChatFeed;
  banner: Banner;
  alerts: AlertList;
  tooltip: Tooltip;
  info: InfoCard;
  joystick: Joystick;
  scoreboard: Scoreboard;
  aim: AimBar;
  picker: PlayerPicker;
  trade: TradeWindow;
}

export class HudImpl implements Hud {
  readonly root = new Container();
  readonly ctx: HudCtx;
  readonly regions = new RegionSet();
  readonly ui: UiPointerState = { hover: null, pressed: null };
  private readonly pointer: HudPointer | null;
  private readonly pt = { x: 0, y: 0 };
  layout: AnyLayout | null = null;
  private desktop: DesktopParts | null = null;
  phone: PhoneHud | null = null;
  orbit: OrbitHud | null = null;
  spectate: SpectateHud | null = null;
  finale: FinaleHud | null = null;
  private common: CommonParts | null = null;
  // Layout key (numbers / strings compared each frame, no allocation).
  private kW = -1;
  private kH = -1;
  private kSafe: Insets | null = null;
  private kScale = -1;
  private kLayout: Layout | '' = '';
  private kLeft = false;
  private kPhase: HudPhase = 'match';
  private kMap = false;
  private kVote = false;
  /** Height of the status strip the feeds are laid out for. */
  private load: FeedLoad = { strip: 0, alerts: 0, feed: 0, card: 0, aim: 0 };
  /** Time of the current frame: the pointer router stamps gestures with it (one clock for everything). */
  private lastNow = performance.now();

  constructor(
    private readonly app: Application,
    readonly client: GameClient,
  ) {
    const r = this.root;
    r.label = 'hud';
    r.eventMode = 'none';
    r.interactiveChildren = false;
    const base = new Container();
    const popup = new Container();
    const overlay = new Container();
    for (const c of [base, popup, overlay]) {
      c.eventMode = 'none';
      r.addChild(c);
    }
    this.ctx = new HudCtx(client, this.regions, this.ui, { base, popup, overlay });
    app.stage.addChild(r);
    const canvas = (app as { canvas?: HTMLCanvasElement }).canvas;
    this.pointer =
      canvas && typeof canvas.addEventListener === 'function'
        ? new HudPointer(
            canvas,
            this.regions,
            this.ui,
            client.state,
            () => this.ctx.geom,
            () => this.lastNow,
            // Any press (HUD or game view) dismisses the long-press info card (§17.3).
            () => {
              client.state.infoCard = null;
            },
            (r, at) => {
              client.state.infoCard = { tip: () => r.tooltip?.(at) ?? null, ...this.ctx.toScreen(at.x, at.y) };
            },
          )
        : null;
    this.relayout();
  }

  // ------------------------------------------------------------------------------------------ layout
  private phase(): HudPhase {
    const { state, view } = this.client;
    return state.finale ? 'finale' : orbitPhase(view) ? 'orbit' : state.spectate ? 'spectate' : 'match';
  }

  /** The whole map takes a phone's screen: its HUD makes room (D-CLIENT-46). */
  private overMap(): boolean {
    const { layout, camera } = this.client.state;
    return layout === 'phone' && camera.zoom === ZOOM_TACTICAL && this.phase() === 'match';
  }

  /** An Afterlife Vote is on, and yours to take part in (D-CLIENT-47). */
  private voting(): boolean {
    return this.phase() === 'spectate' && !!this.client.view?.you.vote;
  }

  private layoutChanged(): boolean {
    const st = this.client.state;
    return (
      st.screen.w !== this.kW ||
      st.screen.h !== this.kH ||
      st.screen.safe !== this.kSafe ||
      st.hudScale !== this.kScale ||
      st.layout !== this.kLayout ||
      st.settings.leftHanded !== this.kLeft ||
      this.phase() !== this.kPhase ||
      this.overMap() !== this.kMap ||
      this.voting() !== this.kVote
    );
  }

  /** Recompute rects; rebuild the component tree only when the layout kind changes. */
  relayout(): void {
    const st = this.client.state;
    this.kW = st.screen.w;
    this.kH = st.screen.h;
    this.kSafe = st.screen.safe;
    this.kScale = st.hudScale;
    this.kLayout = st.layout;
    this.kLeft = st.settings.leftHanded;
    const phase = (this.kPhase = this.phase());
    const map = (this.kMap = this.overMap());
    const vote = (this.kVote = this.voting());
    // The drop phase and the landing replace the whole HUD (§4.1, §4.4), and so do spectating (§13.10) and the end (§3.3).
    const whole = phase === 'match' ? null : hudCanvas(st.screen.w, st.screen.h, st.hudScale, st.screen.safe);
    const l: AnyLayout = !whole
      ? computeLayout({ screenW: st.screen.w, screenH: st.screen.h, hudScale: st.hudScale, layout: st.layout, leftHanded: st.settings.leftHanded, safe: st.screen.safe, map })
      : phase === 'orbit'
        ? orbitLayout(whole, st.layout !== 'desktop')
        : phase === 'spectate'
          ? spectateLayout(whole, st.layout, st.settings.leftHanded, vote)
          : finaleLayout(whole, st.layout !== 'desktop');
    const built = this.finale ? 'finale' : this.orbit ? 'orbit' : this.spectate ? 'spectate' : this.phone ? 'phone' : this.desktop?.kind ?? null;
    if (built !== l.kind || (l.kind === 'spectate' && !this.spectate!.fits(l))) this.build(l);
    this.layout = l;
    this.ctx.geom = l.canvas;
    this.root.position.set(l.canvas.ox, l.canvas.oy);
    this.root.scale.set(l.canvas.scale);
    if (l.kind === 'orbit') this.orbit!.layout(l);
    else if (l.kind === 'finale') this.finale!.layout(l);
    else if (l.kind === 'spectate') this.spectate!.layout(l);
    else if (l.kind === 'phone') this.layoutPhone(l);
    else this.layoutDesktop(l);
    const c = this.common!;
    const playing = l.kind === 'orbit' || l.kind === 'finale' ? null : l;
    c.arrow.layout(playing && playing.clearArea);
    this.layoutFeeds();
    c.banner.layout(l.banner, playing && playing.clearArea);
    c.scoreboard.layout(l.popupArea);
    if (l.kind === 'orbit' || l.kind === 'finale' || l.kind === 'spectate') c.aim.layout(null, 'mouse');
    else if (l.kind === 'phone') c.aim.layout(l.aim, 'card', l.mirrored);
    else c.aim.layout(l.aim, l.kind === 'tablet' ? 'touch' : 'mouse');
    c.picker.layout(l.popupArea, st.layout !== 'desktop');
    c.trade.layout(l.popupArea, st.layout);
    this.pointer?.refreshHover();
  }

  /**
   * The status strip, the alerts, chat and kill feed: they make room for each other (D-CLIENT-33), and for a structure's
   * card at the top of the whole map (D-CLIENT-46).
   */
  private layoutFeeds(): void {
    const l = this.layout!;
    const c = this.common!;
    const a = l.kind === 'orbit' || l.kind === 'finale' ? { ...l, status: null } : feedAnchors(l, this.load);
    c.status.layout(a.status);
    c.feed.layout(a.feed);
    c.chat.layout(a.chat);
    c.alerts.layout(a.alerts);
  }

  private build(l: AnyLayout): void {
    this.teardown();
    const ctx = this.ctx;
    const { kind } = l;
    if (kind === 'orbit') {
      this.orbit = new OrbitHud(ctx);
    } else if (kind === 'finale') {
      this.finale = new FinaleHud(ctx);
    } else if (kind === 'spectate') {
      this.spectate = new SpectateHud(ctx, l.phone, l.touch);
    } else if (kind === 'phone') {
      this.phone = new PhoneHud(ctx);
    } else {
      const sidebar = new Sidebar(ctx);
      const top = new TopBar(ctx);
      const selection = new SelectionPanel(ctx);
      const groups = new GroupStrip(ctx);
      const cmdr = new CommanderBar(ctx, ctx.layers.base, { iconScale: kind === 'tablet' ? 2 : 1, lock: kind === 'tablet', relics: true });
      this.desktop = { kind, sidebar, top, selection, groups, cmdr };
    }
    this.common = {
      arrow: new ExileArrow(ctx),
      status: new StatusStrip(ctx),
      feed: new KillFeed(ctx),
      chat: new ChatFeed(ctx),
      banner: new Banner(ctx),
      alerts: new AlertList(ctx),
      scoreboard: new Scoreboard(ctx),
      aim: new AimBar(ctx),
      picker: new PlayerPicker(ctx),
      trade: new TradeWindow(ctx),
      info: new InfoCard(ctx),
      joystick: new Joystick(ctx),
      tooltip: new Tooltip(ctx),
    };
  }

  /** Drop every component, region and display object (layout kind switch / destroy). */
  private teardown(): void {
    this.desktop?.sidebar.destroy();
    this.phone?.destroy();
    this.orbit?.destroy();
    this.spectate?.destroy();
    this.finale?.destroy();
    this.desktop = null;
    this.phone = null;
    this.orbit = null;
    this.spectate = null;
    this.finale = null;
    this.common = null;
    this.regions.clear();
    this.ctx.buttons.length = 0;
    this.ui.hover = null;
    this.ui.pressed = null;
    if (this.pointer) {
      this.pointer.gesture.cancel();
      this.pointer.hoverRegion = null;
    }
    const { base, popup, overlay } = this.ctx.layers;
    for (const layer of [base, popup, overlay]) for (const ch of layer.removeChildren()) ch.destroy({ children: true });
  }

  private layoutDesktop(l: DesktopLayout): void {
    const d = this.desktop!;
    d.sidebar.layout(l.sidebar);
    d.top.layout(l);
    d.selection.layout(l);
    d.groups.layout(l.groups);
    d.cmdr.layout(l.cmdr[0], l.cmdr[1], l.lock, l.relics, l.hold);
  }

  private layoutPhone(l: PhoneLayout): void {
    this.phone!.layout(l);
  }

  // ------------------------------------------------------------------------------------------ Hud
  update(now: number): void {
    this.lastNow = now;
    if (this.layoutChanged()) this.relayout();
    const stage = this.app.stage;
    // Stay above the world layers even if the renderer adds children after us.
    if (stage.children[stage.children.length - 1] !== this.root) stage.addChild(this.root);
    const p = this.pointer;
    const ctx = this.ctx;
    ctx.hover.x = p ? p.hoverX : NaN;
    ctx.hover.y = p ? p.hoverY : NaN;
    p?.poll(now);
    const d = this.desktop;
    if (d) {
      d.sidebar.update(now);
      d.top.update();
      d.selection.update();
      d.groups.update();
      d.cmdr.update();
    }
    this.phone?.update(now);
    this.orbit?.update(now);
    this.spectate?.update(now);
    this.finale?.update(now);
    const c = this.common!;
    c.status.update(now);
    c.banner.update(now, this.phone?.card ?? null);
    c.arrow.update(now, c.banner.box);
    c.aim.update(now);
    const load = this.load;
    const alerts = c.alerts.count(now);
    const feed = c.feed.count(now);
    const card = this.phone?.cardReach ?? 0;
    const aim = c.aim.rect?.h ?? 0;
    if (c.status.height !== load.strip || alerts !== load.alerts || feed !== load.feed || card !== load.card || aim !== load.aim) {
      this.load = { strip: c.status.height, alerts, feed, card, aim };
      this.layoutFeeds();
    }
    // The post-match screen covers the view: no lines shining through its backdrop. Nor around a phone's list of players.
    c.feed.view.visible = c.chat.view.visible = this.client.state.finale?.stage !== 'results' && !this.spectate?.covers;
    c.feed.update(now);
    c.chat.update(now);
    c.alerts.update(now);
    c.scoreboard.update(now);
    c.picker.update(now);
    c.trade.update();
    c.info.update(now);
    c.joystick.update();
    const buttons = ctx.buttons;
    for (let i = 0; i < buttons.length; i++) buttons[i].sync(this.ui);
    c.tooltip.update(now, p && p.tooltipDue(now) ? p.hoverRegion : null, ctx.hover.x, ctx.hover.y);
  }

  resize(): void {
    // match.ts updates state.screen / hudScale / layout before calling us.
    this.relayout();
  }

  hitTest(sx: number, sy: number): boolean {
    if (this.layoutChanged()) this.relayout();
    const h = toHud(this.ctx.geom, sx, sy, this.pt);
    return this.regions.any(h.x, h.y);
  }

  destroy(): void {
    this.pointer?.destroy();
    this.teardown();
    this.root.destroy({ children: true });
  }
}

export function createHud(app: Application, client: GameClient): Hud {
  return new HudImpl(app, client);
}
