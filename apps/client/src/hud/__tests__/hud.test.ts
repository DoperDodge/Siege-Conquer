// HUD integration in node (no rendering): createHud on a fake Application/canvas + a GameClient fed
// synthetic snapshots. Checks the contract (hitTest true over panels, false over the game view, layout
// switches), and that pointer gestures on HUD buttons emit the right intents.
import '@fallpoint/shared';
import { MATERIALS, defaultSettings, type Command, type MaterialId } from '@fallpoint/shared';
import { FOG_VISIBLE, SF, UF, type BuildableView, type MatchInfo, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { Container, type Application } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { GameClient } from '../../game/client';
import { GameController } from '../../game/controller';
import type { Intent } from '../../game/intents';
import { DEFAULT_SETTINGS, type Layout } from '../../game/settings';
import { hudScaleFor } from '../../game/layout';
import { createClientState } from '../../game/state';
import { Listeners, type MatchTransport, type TransportStatus } from '../../net/transport';
import { fitWords, pickPlan } from '../actions';
import { buildableTooltip, type CameoGrid } from '../cameos';
import { textWidth } from '../text';
import { HudImpl, createHud } from '../index';
import { overlaps, type DesktopLayout, type OrbitLayout, type PhoneLayout, type Rect } from '../layout';

const W = 64;
const H = 64;
const PX = 256;

class FakeTransport implements MatchTransport {
  readonly kind = 'local' as const;
  sent: Command[] = [];
  inits = new Listeners<MatchInfo>(true);
  views = new Listeners<ViewSnapshot>(false);
  statuses = new Listeners<TransportStatus>(true);
  send(cmd: Command) {
    this.sent.push(cmd);
  }
  onInit(cb: (i: MatchInfo) => void) {
    return this.inits.add(cb);
  }
  onView(cb: (v: ViewSnapshot) => void) {
    return this.views.add(cb);
  }
  onStatus(cb: (s: TransportStatus) => void) {
    return this.statuses.add(cb);
  }
  setPaused() {}
  setSpeed() {}
  close() {}
}

type Listener = (e: unknown) => void;

/** Enough of an HTMLCanvasElement for the HUD pointer router. */
class FakeCanvas {
  private readonly ls = new Map<string, Listener[]>();
  constructor(
    public cssW: number,
    public cssH: number,
  ) {}
  addEventListener(t: string, fn: Listener) {
    this.ls.set(t, [...(this.ls.get(t) ?? []), fn]);
  }
  removeEventListener(t: string, fn: Listener) {
    this.ls.set(
      t,
      (this.ls.get(t) ?? []).filter((f) => f !== fn),
    );
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.cssW, height: this.cssH };
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  get listenerCount(): number {
    let n = 0;
    for (const l of this.ls.values()) n += l.length;
    return n;
  }
  fire(type: string, x: number, y: number, o: Record<string, unknown> = {}) {
    const e = { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, ...o };
    for (const fn of this.ls.get(type) ?? []) fn(e);
  }
}

function info(): MatchInfo {
  const n = W * H;
  return {
    version: 1, mapId: 't', mapName: 'T', seed: 1, settings: defaultSettings(),
    players: [
      { id: 0, name: 'Me', faction: 'plunder', team: 0, color: 0, isBot: false },
      { id: 1, name: 'Foe', faction: 'bulwark', team: 1, color: 1, isBot: true },
    ],
    you: 0, team: 0, mapW: W, mapH: H,
    terrain: new Uint8Array(n), elevation: new Uint8Array(n), ore: new Uint8Array(n), oreAmount: new Uint8Array(n), coreRadius: 18, tick: 0,
  } as MatchInfo;
}

function unit(id: number, owner: number, def: string, tx: number, ty: number, flags = 0): UnitView {
  const rel = owner === 0 ? UF.OWN | UF.SELECTABLE : UF.HOSTILE;
  return { id, owner, def, x: (tx * 16 + 8) * PX, y: (ty * 16 + 8) * PX, facing: 0, turret: 0, hp: 100, maxHp: 100, rank: 0, flags: flags | rel, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0 } as UnitView;
}

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, o: Partial<StructureView> = {}): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 900, maxHp: 1000, flags: owner === 0 ? SF.OWN : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest', ...o } as StructureView;
}

function b(id: string, kind: 'unit' | 'structure', tab: string, o: Partial<BuildableView> = {}): BuildableView {
  return { id, kind, tab, cat: kind === 'unit' ? 'infantry' : null, cost: { cash: 100 }, enabled: true, reason: null, afford: true, hotkey: id[0].toUpperCase(), queued: 0, progress: 0, ...o } as BuildableView;
}

function zeros(): Record<MaterialId, number> {
  const o = {} as Record<MaterialId, number>;
  for (const m of MATERIALS) o[m] = 0;
  return o;
}

function view(tick: number): ViewSnapshot {
  const n = W * H;
  const materials = zeros();
  materials.copper = 300_000;
  const you = {
    pid: 0, alive: true, placement: 0, cash: 4_350_000, cashRate: 42_000, materials, materialRates: zeros(), storageCap: 0, waterCap: 0,
    power: { gen: 100_000, demand: 50_000, stored: 0, cap: 0, satisfaction: 1000 }, supply: { used: 4, cap: 20 }, harvesters: 0,
    coreTier: 1, coreId: 50, coreUpgrade: null, commanderId: 1, commanderRespawnTick: -1, commanderDeaths: 0,
    abilities: { boost: 0, flare: 100, signature: 0, payload: 0 }, signature: 'x', cmdr: { assist: true, priority: 0, mineTile: -1 },
    queues: [{ cat: 'infantry', paused: false, items: [], producers: [60], primary: 0, maintain: null }],
    buildables: [b('barracks', 'structure', 'CMD'), b('refinery', 'structure', 'CMD', { enabled: false, reason: 'Requires Core' }), b('rifleman', 'unit', 'INF')],
    buildableVersion: 1, buildable: new Uint8Array(n).fill(1), severed: null, upgrades: [], rebuildGhosts: [], controlGroups: [], primary: {},
    relics: [], pings: [], locatorNextTick: -1, locatorPaused: false, sweepReadyTick: 0, smoke: [], superweapon: null,
    relaunch: null, relaunchReadyTick: 0, relaunchFree: false, exile: null, exileUsed: false, salvage: null, chronoUntil: 0, naniteUntil: 0,
    stats: { kills: 0, unitsLost: 0, structuresKilled: 0, structuresLost: 0, cashEarned: 0 }, drop: null, summary: null,
  } as unknown as PrivateState;
  return {
    tick, phase: 'grace', matchSec: 12, touchdownTick: 0, graceEndTick: 20 * 300, night: false, winnerTeam: -1, exposure: false,
    players: [
      { id: 0, alive: true, placement: 0, connected: true, wanted: false },
      { id: 1, alive: true, placement: 0, connected: true, wanted: false },
    ],
    units: [unit(1, 0, 'commander_t1', 10, 10, UF.COMMANDER | UF.AIR), unit(2, 0, 'rifleman', 12, 10), unit(3, 0, 'rifleman', 13, 10), unit(9, 1, 'rifleman', 30, 30)],
    structures: [struct(50, 0, 'core', 4, 4, 4, 4), struct(60, 0, 'barracks', 20, 4, 2, 3)],
    ghosts: [], projectiles: [], pickups: [], fogVersion: tick, fog: new Uint8Array(n).fill(FOG_VISIBLE), tilePatches: null, events: [], you,
  } as unknown as ViewSnapshot;
}

function setup(layout: Layout = 'desktop', w = 1280, h = 720, dpr = 1, hudScale?: number) {
  const t = new FakeTransport();
  const scale = hudScale ?? Math.max(1, Math.floor(Math.min(w / 640, h / 360)));
  const state = createClientState(DEFAULT_SETTINGS, layout, { w, h, cssW: w / dpr, cssH: h / dpr, dpr }, scale, scale);
  let now = 1000;
  const client = new GameClient({ transport: t, state, now: () => now });
  new GameController(client);
  t.inits.emit(info());
  t.views.emit(view(1));
  now += 50;
  t.views.emit(view(2));
  client.beginFrame(now);
  const history: Intent[] = [];
  client.intents.history = history;
  const canvas = new FakeCanvas(w / dpr, h / dpr);
  const app = { stage: new Container(), canvas } as unknown as Application;
  const hud = createHud(app, client) as HudImpl;
  const frame = (dt = 16) => {
    now += dt;
    client.beginFrame(now);
    hud.update(now);
  };
  frame();
  /** Centre of a HUD rect in CSS px (for pointer events). */
  const at = (r: Rect) => {
    const g = hud.layout!.canvas;
    return { x: (g.ox + (r.x + r.w / 2) * g.scale) / dpr, y: (g.oy + (r.y + r.h / 2) * g.scale) / dpr };
  };
  /** Centre of a HUD rect in physical px (hitTest). */
  const phys = (r: Rect) => {
    const g = hud.layout!.canvas;
    return { x: g.ox + (r.x + r.w / 2) * g.scale, y: g.oy + (r.y + r.h / 2) * g.scale };
  };
  const click = (r: Rect, o: Record<string, unknown> = {}) => {
    const p = at(r);
    canvas.fire('pointerdown', p.x, p.y, o);
    canvas.fire('pointerup', p.x, p.y, o);
    frame();
  };
  return { t, client, state, hud, canvas, app, history, frame, at, phys, click, advance: (ms: number) => (now += ms) };
}

describe('HUD contract', () => {
  it('builds the desktop HUD on the stage at the integer hudScale', () => {
    const { hud, app } = setup();
    expect(app.stage.children).toContain(hud.root);
    expect(hud.root.scale.x).toBe(2);
    expect(hud.layout!.kind).toBe('desktop');
    expect(hud.regions.size).toBeGreaterThan(40);
  });

  it('hitTest is true over panels / buttons and false over the game view', () => {
    const { hud, phys } = setup();
    const l = hud.layout as DesktopLayout;
    const sb = phys(l.sidebar.rect);
    expect(hud.hitTest(sb.x, sb.y)).toBe(true);
    const menu = phys(l.controls.menu);
    expect(hud.hitTest(menu.x, menu.y)).toBe(true);
    const g1 = phys(l.groups[0]);
    expect(hud.hitTest(g1.x, g1.y)).toBe(true);
    expect(hud.hitTest(640, 360)).toBe(false); // middle of the game view
    // Nothing selected: the selection panel is hidden, so its area is game view.
    const sel = phys(l.selection);
    expect(hud.hitTest(sel.x, sel.y)).toBe(false);
  });

  it('shows the selection panel (and blocks the pointer there) once something is selected', () => {
    const { hud, client, frame, phys } = setup();
    client.intents.emit({ t: 'Select', id: 50 });
    frame();
    const l = hud.layout as DesktopLayout;
    const sel = phys(l.selection);
    expect(hud.hitTest(sel.x, sel.y)).toBe(true);
  });

  it('rebuilds for the phone layout and back without leaking regions or listeners', () => {
    const { hud, state, frame, canvas, phys } = setup();
    const desktopRegions = hud.regions.size;
    const listeners = canvas.listenerCount;
    state.layout = 'phone';
    frame();
    expect(hud.layout!.kind).toBe('phone');
    expect(hud.phone).not.toBeNull();
    const l = hud.layout as PhoneLayout;
    const bp = phys(l.buildPanel);
    expect(hud.hitTest(bp.x, bp.y)).toBe(true);
    expect(hud.hitTest(640, 200)).toBe(false);
    state.layout = 'desktop';
    frame();
    expect(hud.regions.size).toBe(desktopRegions);
    expect(canvas.listenerCount).toBe(listeners);
  });

  it('destroy removes the root and the canvas listeners', () => {
    const { hud, app, canvas } = setup();
    hud.destroy();
    expect(app.stage.children).not.toContain(hud.root);
    expect(canvas.listenerCount).toBe(0);
  });
});

describe('HUD interactions → intents', () => {
  it('structure cameo press starts placement; unit cameo tap queues; Shift queues 5', () => {
    const { hud, state, history, click, frame } = setup();
    const l = hud.layout as DesktopLayout;
    const g = l.sidebar.grid;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }); // CMD tab, first cameo = barracks
    expect(history.some((i) => i.t === 'Build' && i.id === 'barracks')).toBe(true);
    expect(state.placement?.defId).toBe('barracks');
    expect(state.mode).toBe('place');
    // Disabled cameo: no Build.
    history.length = 0;
    click({ x: g.x + g.cellW + g.gap, y: g.y, w: g.cellW, h: g.cellH });
    expect(history.filter((i) => i.t === 'Build')).toHaveLength(0);
    // INF tab → rifleman.
    click(l.sidebar.tabs[4]);
    expect(state.sidebar.tab).toBe('INF');
    frame();
    history.length = 0;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH });
    expect(history).toContainEqual({ t: 'Build', id: 'rifleman', count: 1 });
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { shiftKey: true });
    expect(history).toContainEqual({ t: 'Build', id: 'rifleman', count: 5 });
    // Right click cancels one.
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { button: 2 });
    expect(history).toContainEqual({ t: 'Build', id: 'rifleman', cancel: true });
  });

  it('tabs, sidebar buttons, clock controls and the radar emit their intents', () => {
    const { hud, state, history, click } = setup();
    const l = hud.layout as DesktopLayout;
    click(l.sidebar.tabs[2]);
    expect(history).toContainEqual({ t: 'SidebarTab', tab: 'PWR' });
    click(l.sidebar.buttons[1]);
    expect(state.mode).toBe('sell');
    click(l.sidebar.buttons[2]);
    expect(history).toContainEqual({ t: 'ToggleOverlay', overlay: 'grid' });
    click(l.controls.speeds[2]);
    expect(history).toContainEqual({ t: 'Speed', speed: 4 });
    click(l.controls.pause);
    expect(history).toContainEqual({ t: 'Pause' });
    click(l.controls.menu);
    expect(history).toContainEqual({ t: 'Menu' });
    history.length = 0;
    click(l.sidebar.radar);
    const pan = history.find((i) => i.t === 'PanTo');
    expect(pan).toBeDefined();
  });

  it('tablet: a structure cameo dragged onto the map is left to the input module (D-CLIENT-22)', () => {
    const { hud, history, canvas, at, state } = setup('tablet', 1366, 1024, 1);
    const l = hud.layout as DesktopLayout;
    expect(l.kind).toBe('tablet');
    const g = l.sidebar.grid;
    const p = at({ x: g.x, y: g.y, w: g.cellW, h: g.cellH });
    canvas.fire('pointerdown', p.x, p.y, { pointerType: 'touch' });
    expect(state.placement?.defId).toBe('barracks');
    canvas.fire('pointermove', p.x - 60, p.y, { pointerType: 'touch' });
    canvas.fire('pointermove', 400, 500, { pointerType: 'touch' });
    canvas.fire('pointerup', 400, 500, { pointerType: 'touch' });
    // The HUD neither places nor cancels: input's CameoDrag places at the lifted ghost (input/__tests__/frame.test.ts).
    expect(history.some((i) => i.t === 'PlacePlan')).toBe(false);
    expect(state.placement?.defId).toBe('barracks');
  });

  it('control groups: tap recalls, double-tap centres, long-press assigns', () => {
    const { hud, history, canvas, at, frame, advance } = setup();
    const l = hud.layout as DesktopLayout;
    const p = at(l.groups[2]);
    canvas.fire('pointerdown', p.x, p.y);
    canvas.fire('pointerup', p.x, p.y);
    expect(history).toContainEqual({ t: 'ControlGroup', index: 3, op: 'recall' });
    canvas.fire('pointerdown', p.x, p.y);
    canvas.fire('pointerup', p.x, p.y);
    expect(history).toContainEqual({ t: 'ControlGroup', index: 3, op: 'center' });
    // Long-press: held past Settings.longPressMs (the HUD polls each frame).
    advance(1000);
    canvas.fire('pointerdown', p.x, p.y, { pointerType: 'touch' });
    advance(400);
    frame(0);
    expect(history).toContainEqual({ t: 'ControlGroup', index: 3, op: 'assign' });
    canvas.fire('pointerup', p.x, p.y, { pointerType: 'touch' });
  });

  it('touch long-press on a disabled cameo opens the info card; any press dismisses it', () => {
    const { hud, state, canvas, at, frame, advance } = setup();
    const l = hud.layout as DesktopLayout;
    const g = l.sidebar.grid;
    const p = at({ x: g.x + g.cellW + g.gap, y: g.y, w: g.cellW, h: g.cellH }); // refinery (disabled)
    canvas.fire('pointerdown', p.x, p.y, { pointerType: 'touch' });
    advance(400);
    frame(0);
    canvas.fire('pointerup', p.x, p.y, { pointerType: 'touch' });
    expect(state.infoCard?.defId).toBe('refinery');
    frame();
    canvas.fire('pointerdown', 300, 300, { pointerType: 'touch' });
    expect(state.infoCard).toBeNull();
  });

  it('phone: tap a cameo then OK; clusters emit their intents', () => {
    const { hud, state, history, click, frame, phys } = setup('phone', 2556, 1179, 3);
    const l = hud.layout as PhoneLayout;
    expect(l.kind).toBe('phone');
    const g = l.grid;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { pointerType: 'touch' });
    expect(state.placement).toMatchObject({ defId: 'barracks', confirm: true });
    click(l.clusters.rot, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'Rotate', dir: 1 });
    click(l.clusters.diag, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'ToggleDiagonal' });
    click(l.clusters.pause, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'QueuePause', cat: 'plans', paused: true });
    click(l.clusters.x, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'CancelPlans' });
    expect(state.placement).toBeNull();
    click(l.clusters.units, { pointerType: 'touch' });
    expect(state.mode).toBe('command');
    frame();
    // Command mode shows the compact command card.
    const card = phys(l.command);
    expect(hud.hitTest(card.x, card.y)).toBe(true);
    click(l.clusters.brk, { pointerType: 'touch' });
    expect(state.mode).toBe('sell');
  });

  it('phone: minimap opens the full map (modal), tapping it jumps and closes', () => {
    const { hud, history, click, frame, phys } = setup('phone', 2556, 1179, 3);
    const l = hud.layout as PhoneLayout;
    click(l.minimap, { pointerType: 'touch' });
    frame();
    // The modal scrim blocks the whole screen while the full map is open.
    expect(hud.hitTest(10, 600)).toBe(true);
    history.length = 0;
    click(l.fullMap, { pointerType: 'touch' });
    expect(history.some((i) => i.t === 'PanTo')).toBe(true);
    frame();
    const mid = phys({ x: 300, y: 150, w: 0, h: 0 });
    expect(hud.hitTest(mid.x, mid.y)).toBe(false);
  });
});

describe('Orbital View HUD (§4.1, §4.4)', () => {
  function dropView(tick: number, phase: 'drop' | 'landing', drop: Record<string, unknown>): ViewSnapshot {
    const v = view(tick);
    return { ...v, phase, units: [], structures: [], you: { ...v.you, coreId: 0, commanderId: 0, drop: { endTick: 600, pick: null, locked: false, pins: [], land: null, ...drop } } } as unknown as ViewSnapshot;
  }

  for (const [layout, w, h] of [['desktop', 1280, 720], ['phone', 844, 390], ['phone', 390, 844]] as const) {
    it(`${layout} ${w}×${h}: drop panel, RANDOM SPOT / LOCK IN, landing letterbox, then the match HUD again`, () => {
      const { hud, t, frame, click, history, phys, canvas } = setup(layout, w, h);
      const before = hud.layout!.kind;
      const regions = hud.regions.size;
      const listeners = canvas.listenerCount;
      t.views.emit(dropView(3, 'drop', {}));
      frame();
      expect(hud.layout!.kind).toBe('orbit');
      expect(hud.orbit).not.toBeNull();
      const l = hud.layout as OrbitLayout;
      expect(l.side).toBe(w > h);
      expect(l.touch).toBe(layout !== 'desktop');
      const p = phys(l.panel);
      expect(hud.hitTest(p.x, p.y)).toBe(true);
      const m = phys(l.map);
      expect(hud.hitTest(m.x, m.y)).toBe(false); // the map is the renderer's: clicks go to the input module
      // LOCK IN needs a pick first.
      click(l.lock);
      expect(history.filter((i) => i.t === 'DropLock')).toHaveLength(0);
      click(l.random);
      expect(history.filter((i) => i.t === 'DropRandom')).toHaveLength(1);
      t.views.emit(dropView(4, 'drop', { pick: { x: 20, y: 20 } }));
      frame();
      click(l.lock);
      expect(history.filter((i) => i.t === 'DropLock')).toHaveLength(1);
      // Locked: both buttons stop answering.
      t.views.emit(dropView(5, 'drop', { pick: { x: 20, y: 20 }, locked: true }));
      frame();
      click(l.lock);
      click(l.random);
      expect(history.filter((i) => i.t === 'DropLock' || i.t === 'DropRandom')).toHaveLength(2);
      // Landing: the panel goes, nothing on screen takes the pointer but the clock controls.
      t.views.emit(dropView(6, 'landing', { endTick: 680, pick: { x: 20, y: 20 }, locked: true, land: { tx: 18, ty: 18, rerouted: true, startTick: 600, impactTick: 650 } }));
      frame();
      expect(hud.layout!.kind).toBe('orbit');
      expect(hud.hitTest(p.x, p.y)).toBe(false);
      // Touchdown: the match HUD comes back, with no leaked regions or listeners.
      t.views.emit(view(7));
      frame();
      expect(hud.layout!.kind).toBe(before);
      expect(hud.orbit).toBeNull();
      expect(hud.regions.size).toBe(regions);
      expect(canvas.listenerCount).toBe(listeners);
    });
  }
});

describe('aim strip and player picker (D-CLIENT-29)', () => {
  const button = (hud: HudImpl, name: string) => {
    const b = hud.ctx.buttons.find((x) => x.region.name === name);
    if (!b) throw new Error(`no button ${name}`);
    return b;
  };
  const relics = (client: GameClient, ids: string[], pings: PrivateState['pings'] = []) => {
    const you = client.view!.you;
    you.relics = ids;
    you.pings = pings;
  };

  it('desktop: a relic button starts aiming, the strip shows it over the view, its ✗ cancels', () => {
    const { client, state, hud, click, frame, phys } = setup('desktop');
    relics(client, ['orbital_strike']);
    frame();
    const l = hud.layout as DesktopLayout;
    click(l.relics[0]);
    expect(state.mode).toBe('aim');
    frame();
    const x = button(hud, 'aim-cancel');
    expect(x.visible).toBe(true);
    expect(button(hud, 'aim-use').visible).toBe(false); // the mouse clicks the map instead
    // The strip sits above the commander / relic buttons, inside its layout rect, and takes the pointer.
    expect(x.rect.x).toBeGreaterThanOrEqual(l.aim.x);
    expect(x.rect.y + x.rect.h).toBeLessThanOrEqual(l.aim.y + l.aim.h);
    expect(l.aim.y + l.aim.h).toBeLessThanOrEqual(l.cmdr[0].y);
    const strip = phys({ x: l.aim.x + 4, y: l.aim.y + l.aim.h - 4, w: 0, h: 0 });
    expect(hud.hitTest(strip.x, strip.y)).toBe(true);
    click(x.rect);
    expect(state.mode).toBe('normal');
    expect(state.aim).toBeNull();
    frame();
    expect(x.visible).toBe(false);
    expect(hud.hitTest(strip.x, strip.y)).toBe(false);
  });

  it('phone: RELIC → slot aims at the view centre; the card covers the build panel; USE fires', () => {
    const { t, client, state, hud, click, frame } = setup('phone', 2556, 1179, 3);
    relics(client, ['orbital_strike']);
    frame();
    const l = hud.layout as PhoneLayout;
    click(l.relic, { pointerType: 'touch' });
    frame();
    click(button(hud, 'relic-slot-0').rect, { pointerType: 'touch' });
    expect(state.mode).toBe('aim');
    expect(state.aim!.at).toEqual({ x: state.camera.x, y: state.camera.y });
    frame();
    const use = button(hud, 'aim-use');
    const cancel = button(hud, 'aim-cancel');
    expect(use.visible && cancel.visible).toBe(true);
    // Both inside the build panel's place; USE on the thumb's (outer, right) side.
    for (const r of [use.rect, cancel.rect]) {
      expect(r.x).toBeGreaterThanOrEqual(l.buildPanel.x);
      expect(r.x + r.w).toBeLessThanOrEqual(l.buildPanel.x + l.buildPanel.w);
      expect(r.y + r.h).toBeLessThanOrEqual(l.buildPanel.y + l.buildPanel.h);
      expect(r.h).toBeGreaterThanOrEqual(28);
    }
    expect(use.rect.x).toBeGreaterThan(cancel.rect.x);
    // The card takes taps meant for the cameos under it.
    const g = l.grid;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { pointerType: 'touch' });
    expect(state.placement).toBeNull();
    click(use.rect, { pointerType: 'touch' });
    expect(t.sent.filter((c) => c.t === 'relic_use')).toEqual([{ t: 'relic_use', slot: 0, x: Math.round(state.camera.x * PX), y: Math.round(state.camera.y * PX) }]);
    expect(state.mode).toBe('normal');
    frame();
    expect(use.visible).toBe(false);
  });

  it('the Signal Scrambler picker lists pinged enemies; a row fires at that player, ✗ closes it', () => {
    const { t, client, state, hud, click, frame } = setup('desktop');
    relics(client, ['signal_scrambler'], [{ target: 1, x: 0, y: 0, r: 1, tick: 1 }]);
    frame();
    const l = hud.layout as DesktopLayout;
    click(l.relics[0]);
    expect(state.picker).toEqual({ slot: 0, relic: 'signal_scrambler' });
    frame();
    const row = button(hud, 'picker-0');
    expect(row.visible).toBe(true);
    expect(button(hud, 'picker-1').visible).toBe(false);
    click(row.rect);
    expect(t.sent.at(-1)).toEqual({ t: 'relic_use', slot: 0, player: 1 });
    expect(state.picker).toBeNull();
    frame();
    expect(row.visible).toBe(false);
    // With no pings: an empty list and the ✗.
    relics(client, ['signal_scrambler'], []);
    click(l.relics[0]);
    frame();
    expect(button(hud, 'picker-0').visible).toBe(false);
    const x = button(hud, 'picker-close');
    expect(x.visible).toBe(true);
    click(x.rect);
    expect(state.picker).toBeNull();
    expect(state.menuOpen).toBe(false);
  });
});

describe('structure card text and layout (D-CLIENT-31)', () => {
  it('fitWords cuts at a word, never leaving a number without its unit, a label without its number, or a connecting word', () => {
    expect(fitWords('+30% FIRE RATE, 0.5 WATER/S', 120)).toBe('+30% FIRE RATE.');
    expect(fitWords('+30% FIRE RATE, 0.5 WATER/S', 150)).toBe('+30% FIRE RATE, 0.5 WATER/S');
    expect(fitWords('T2: 12,000 HP, SUPPLY 120, 6 DRONES', 120)).toBe('T2: 12,000 HP.');
    expect(fitWords('T2: 12,000 HP, SUPPLY 120, 6 DRONES', 150)).toBe('T2: 12,000 HP, SUPPLY 120.');
    expect(fitWords('BUILD A PUMP OR WATER EXTRACTOR', 90)).toBe('BUILD A PUMP.');
    expect(fitWords('NOT CRAFTING WHILE SHUT DOWN', 120)).toBe('NOT CRAFTING.');
    expect(fitWords('REVEAL ANY EXPLORED SPOT FOR 8 S', 150)).toBe('REVEAL ANY EXPLORED SPOT.');
    // One word always stays; a single long word is cut mid-word.
    expect(fitWords('NEEDS $800', 40)).toBe('NEEDS.');
    expect(fitWords('SUPERCALIFRAGILISTIC', 60)).toBe('SUPERCALIF.');
    for (const w of [30, 60, 90, 120]) for (const t of ['+30% FIRE RATE, 0.5 WATER/S', 'HIGH GETS SCARCE INPUTS FIRST', 'TARGET: VEHICLES FIRST']) expect(textWidth(fitWords(t, w))).toBeLessThanOrEqual(w);
  });

  it('pickPlan: one column while it fits, two without the title in a short landscape area, never fewer rows than fit', () => {
    const rows = [
      { line: 'COOLANT OFF', brief: '+30% FIRE RATE, 0.5 WATER/S' },
      { line: 'TARGET: MIXED', brief: 'NEXT: STRONGEST' },
      { line: 'SHUT DOWN', brief: 'NOT CRAFTING WHILE SHUT DOWN' },
      { line: 'PRIORITY: MIXED', brief: 'HIGH GETS SCARCE INPUTS FIRST' },
    ];
    const need = Math.max(...rows.flatMap((r) => [textWidth(r.line), textWidth(r.brief)]));
    const title = textWidth('4 STRUCTURES');
    const plan = (w: number, h: number, n = 4) => pickPlan(rows.slice(0, n), need, { x: 0, y: 0, w, h }, n, title);
    // iPhone 13 landscape (360 × 56): all four, as two columns without the title.
    const short = plan(360, 56);
    expect([short.shown, short.mode.cols, short.mode.title, short.h <= 56]).toEqual([4, 2, false, true]);
    // A taller landscape area keeps the title.
    const mid = plan(360, 100);
    expect([mid.shown, mid.mode.cols, mid.mode.title, mid.h <= 100]).toEqual([4, 2, true, true]);
    // Portrait: one column with the brief wrapped.
    const tall = plan(230, 139);
    expect([tall.shown, tall.mode.cols, tall.mode.maxLines, tall.h <= 139]).toEqual([4, 1, 3, true]);
    // Two rows in the short area: one column, no title (as for the Comms Array).
    const two = plan(360, 56, 2);
    expect([two.shown, two.mode.cols, two.mode.title]).toEqual([2, 1, false]);
  });
});

describe('selection actions in the HUD (D-CLIENT-30)', () => {
  const button = (hud: HudImpl, name: string) => {
    const b = hud.ctx.buttons.find((x) => x.region.name === name);
    if (!b) throw new Error(`no button ${name}`);
    return b;
  };
  type Fx = ReturnType<typeof setup>;
  /** A fresh snapshot (so the panels rebuild) with `edit` applied. */
  let tick = 10;
  const push = (f: Fx, edit: (v: ViewSnapshot) => void) => {
    const v = view(++tick);
    edit(v);
    f.t.views.emit(v);
    f.frame();
  };
  const SKY = 70;
  /** A Skylifter with two riflemen aboard, and an empty one. */
  const transports = (v: ViewSnapshot) => {
    v.units.push(unit(SKY, 0, 'skylifter', 16, 16), unit(71, 0, 'skylifter', 18, 16));
    for (const id of [72, 73]) v.units.push({ ...unit(id, 0, 'rifleman', 16, 16), flags: UF.OWN | UF.INSIDE, inside: SKY });
  };
  const lab = (v: ViewSnapshot) => v.structures.push(struct(61, 0, 'tech_lab', 30, 4, 3, 3));

  it('desktop: a loaded transport gets UNLOAD (U) after the orders; an empty one shows it disabled', () => {
    const f = setup('desktop');
    push(f, transports);
    f.client.intents.emit({ t: 'Select', id: SKY });
    f.frame();
    const un = button(f.hud, 'order-unload');
    expect(un.visible).toBe(true);
    expect(un.disabled).toBe(false);
    expect(un.rect.x).toBeGreaterThan(button(f.hud, 'order-patrol').rect.x);
    f.click(un.rect);
    expect(f.t.sent.filter((c) => c.t === 'unload')).toEqual([{ t: 'unload', unit: SKY, x: (16 * 16 + 8) * PX, y: (16 * 16 + 8) * PX }]);
    f.client.intents.emit({ t: 'Select', id: 71 });
    f.frame();
    expect(un.visible && un.disabled).toBe(true);
    f.client.intents.emit({ t: 'Select', id: 2 });
    f.frame();
    expect(un.visible).toBe(false);
  });

  it('desktop: the Core offers UPGRADE in place of SELL: requirement, then upgrade, progress and cancel', () => {
    const f = setup('desktop');
    f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    const up = button(f.hud, 'sel-action-0');
    expect(up.visible).toBe(true);
    expect(button(f.hud, 'sel-sell').visible).toBe(false);
    expect(button(f.hud, 'sel-repair').visible).toBe(true);
    expect(up.disabled).toBe(true); // no Tech Lab yet
    f.click(up.rect);
    expect(f.t.sent.filter((c) => c.t === 'upgrade')).toEqual([]);
    push(f, lab);
    expect(up.disabled).toBe(false);
    f.click(up.rect);
    expect(f.t.sent.filter((c) => c.t === 'upgrade')).toEqual([{ t: 'upgrade', upgrade: 'core' }]);
    push(f, (v) => {
      lab(v);
      v.you.coreUpgrade = { toTier: 2, progress: 300 };
    });
    expect(up.disabled).toBe(false);
    f.click(up.rect);
    expect(f.t.sent.filter((c) => c.t === 'upgrade').at(-1)).toEqual({ t: 'upgrade', upgrade: 'core_cancel' });
  });

  it('desktop: a turret toggles Coolant, a drill Water Boost', () => {
    const f = setup('desktop');
    push(f, (v) => v.structures.push(struct(62, 0, 'spark', 30, 10, 1, 1), struct(63, 0, 'mechanical_drill', 32, 10, 2, 2)));
    f.client.intents.emit({ t: 'Select', id: 62 });
    f.frame();
    const a = button(f.hud, 'sel-action-0');
    expect(a.visible && !a.active).toBe(true);
    f.click(a.rect);
    f.client.intents.emit({ t: 'Select', id: 63 });
    f.frame();
    f.click(button(f.hud, 'sel-action-0').rect);
    expect(f.t.sent.filter((c) => c.t === 'config')).toEqual([
      { t: 'config', ids: [62], key: 'coolant', value: true },
      { t: 'config', ids: [63], key: 'waterBoost', value: true },
    ]);
  });

  it('desktop: a crafter gets POWER and PRIORITY, a turret TARGET; the detail line shows each setting (D-CLIENT-31)', () => {
    const f = setup('desktop');
    const base = (v: ViewSnapshot, o: Partial<StructureView> = {}) => v.structures.push(struct(65, 0, 'silicon_smelter', 30, 10, 2, 2, o), struct(62, 0, 'spark', 34, 10, 1, 1));
    push(f, (v) => base(v));
    f.client.intents.emit({ t: 'Select', id: 65 });
    f.frame();
    const [pw, pr] = [0, 1].map((i) => button(f.hud, `sel-action-${i}`));
    expect([button(f.hud, 'sel-repair').visible, button(f.hud, 'sel-sell').visible, pw.visible, pr.visible]).toEqual([true, true, true, true]);
    expect(pw.active).toBe(true);
    // Every label fits its button.
    for (const b of [pw, pr]) expect(b['label']!.textW).toBeLessThanOrEqual(b.rect.w - 4);
    expect(pr['label']!.text).toBe('PRIORITY');
    const detail = f.hud['desktop']!.selection['detail'];
    expect(detail.text).toBe('POWER ON\nPRIORITY: NORMAL');
    f.click(pw.rect);
    f.click(pr.rect);
    expect(f.t.sent.filter((c) => c.t === 'config')).toEqual([
      { t: 'config', ids: [65], key: 'on', value: false },
      { t: 'config', ids: [65], key: 'priority', value: 2 },
    ]);
    // The next snapshot carries the change: the toggle goes off, the line follows.
    push(f, (v) => base(v, { flags: SF.OWN | SF.OFF, priority: 2 }));
    expect(pw.active).toBe(false);
    expect(detail.text).toBe('SHUT DOWN\nPRIORITY: HIGH');
    f.client.intents.emit({ t: 'Select', id: 62 });
    f.frame();
    const tg = button(f.hud, 'sel-action-1');
    expect(tg['label']!.text).toBe('TARGET');
    expect(detail.text).toBe('COOLANT OFF\nTARGET: NEAREST');
    f.click(tg.rect);
    expect(f.t.sent.filter((c) => c.t === 'config').at(-1)).toEqual({ t: 'config', ids: [62], key: 'targeting', value: 'strongest' });
  });

  it('phone: a crafter card has POWER and PRIORITY rows with their state and what a press does', () => {
    for (const [w, h] of [
      [2556, 1179],
      [1179, 2556],
    ]) {
      const f = setup('phone', w, h, 3);
      push(f, (v) => v.structures.push(struct(65, 0, 'silicon_smelter', 30, 10, 2, 2, { priority: 0 })));
      f.client.intents.emit({ t: 'Select', id: 65 });
      f.frame();
      const sc = f.hud.phone!['structCard'];
      const l = f.hud.layout as PhoneLayout;
      const card = sc.rect!;
      expect(card).not.toBeNull();
      expect(card.y + card.h).toBe(l.command.y + l.command.h);
      const rows = [0, 1].map((i) => button(f.hud, `struct-action-${i}`));
      expect(rows.map((b) => b.visible && !b.disabled)).toEqual([true, true]);
      expect(rows[0].active).toBe(true);
      const text = sc['lines'].slice(0, 2).map((t: { text: string }) => t.text.replace(/\n/g, ' '));
      expect(text).toEqual(['POWER ON SHUT DOWN TO FREE ITS POWER', 'PRIORITY: LOW HIGH GETS SCARCE INPUTS FIRST']);
      f.click(rows[1].rect, { pointerType: 'touch' });
      expect(f.t.sent.filter((c) => c.t === 'config')).toEqual([{ t: 'config', ids: [65], key: 'priority', value: 1 }]);
    }
  });

  it('phone: your Core gets a structure card with a big UPGRADE row; a loaded transport gets the card Unload button', () => {
    const f = setup('phone', 2556, 1179, 3);
    push(f, (v) => {
      lab(v);
      transports(v);
    });
    f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    const row = button(f.hud, 'struct-action-0');
    expect(row.visible).toBe(true);
    expect(row.rect.h).toBeGreaterThanOrEqual(24);
    const card = f.hud.phone!['structCard'].rect!;
    const l = f.hud.layout as PhoneLayout;
    expect(card.y + card.h).toBe(l.command.y + l.command.h);
    f.click(row.rect, { pointerType: 'touch' });
    expect(f.t.sent.filter((c) => c.t === 'upgrade')).toEqual([{ t: 'upgrade', upgrade: 'core' }]);
    // A transport: the compact command card grows a sixth button.
    f.client.intents.emit({ t: 'Select', id: SKY });
    f.frame();
    expect(row.visible).toBe(false);
    const un = button(f.hud, 'card-unload');
    expect(un.visible).toBe(true);
    f.click(un.rect, { pointerType: 'touch' });
    expect(f.t.sent.filter((c) => c.t === 'unload')).toEqual([{ t: 'unload', unit: SKY, x: (16 * 16 + 8) * PX, y: (16 * 16 + 8) * PX }]);
    // The card widened for it: Unload is as wide as the other five.
    const others = ['card-army', 'card-amove', 'card-queue', 'card-stop', 'card-hold'].map((n) => button(f.hud, n).rect.w);
    expect(un.rect.w).toBeGreaterThanOrEqual(Math.min(...others) - 1);
    f.client.intents.emit({ t: 'Select', id: 2 });
    f.frame();
    expect(un.visible).toBe(false);
  });

  it('phone: a group with four settings shows all four rows, even in a short landscape area', () => {
    for (const [w, h] of [
      [2532, 1170],
      [2556, 1179],
      [1179, 2556],
    ]) {
      // The game's own phone scale (the big mobile UI): a short card area in landscape.
      const f = setup('phone', w, h, 3, hudScaleFor('phone', w, h, 3));
      push(f, (v) =>
        v.structures.push(
          struct(65, 0, 'silicon_smelter', 30, 10, 2, 2),
          struct(66, 0, 'foundry', 33, 10, 2, 2, { flags: SF.OWN | SF.OFF }),
          struct(62, 0, 'spark', 36, 10, 1, 1),
          struct(67, 0, 'pulse_laser', 38, 10, 2, 2, { targeting: 'air' }),
        ),
      );
      for (const [i, id] of [65, 66, 62, 67].entries()) f.client.intents.emit({ t: 'Select', id, add: i > 0 });
      f.frame();
      const l = f.hud.layout as PhoneLayout;
      const sc = f.hud.phone!['structCard'];
      const card = sc.rect!;
      const within = (o: Rect, r: Rect) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
      expect(within(l.cardArea, card)).toBe(true);
      const rows = [0, 1, 2, 3].map((i) => button(f.hud, `struct-action-${i}`));
      expect(rows.map((b) => b.visible)).toEqual([true, true, true, true]);
      for (const b of rows) {
        expect(within(card, b.rect)).toBe(true);
        expect(b.rect.h).toBeGreaterThanOrEqual(24);
      }
      for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(overlaps(rows[i].rect, rows[j].rect)).toBe(false);
      const text = sc['lines'].slice(0, 4).map((t: { text: string }) => t.text.split('\n')[0]);
      expect(text).toEqual(['COOLANT OFF', 'TARGET: MIXED', 'SHUT DOWN', 'PRIORITY: NORMAL']);
      // A cut brief ends on a whole word.
      for (const t of sc['lines'].slice(0, 4)) for (const line of t.text.split('\n')) expect(line).not.toMatch(/\d\.$/);
    }
  });

  it('phone: a two-option card (Comms Array) stays under the top row and shows each cost and line in full', () => {
    for (const [w, h] of [
      [2556, 1179],
      [1179, 2556],
    ]) {
      const f = setup('phone', w, h, 3);
      push(f, (v) => {
        lab(v);
        v.structures.push(struct(64, 0, 'comms_array', 34, 4, 2, 2));
        v.you.cash = 50_000_000;
        v.you.materials.silicon = 500_000;
      });
      f.client.intents.emit({ t: 'Select', id: 64 });
      f.frame();
      const l = f.hud.layout as PhoneLayout;
      const sc = f.hud.phone!['structCard'];
      const card = sc.rect!;
      expect(card).not.toBeNull();
      const within = (o: Rect, r: Rect) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
      expect(within(l.cardArea, card)).toBe(true);
      for (const r of [l.menu, l.relic, l.minimap]) expect(overlaps(card, r)).toBe(false);
      const rows = [0, 1].map((i) => button(f.hud, `struct-action-${i}`));
      expect(rows.map((b) => b.visible && !b.disabled)).toEqual([true, true]);
      for (const b of rows) expect(within(card, b.rect)).toBe(true);
      // Nothing cut short (a cut would end in '.'): each row reads its cost, then its brief (wrapped where narrow).
      const text = sc['lines'].slice(0, 2).map((t: { text: string }) => t.text.replace(/\n/g, ' '));
      expect(text).toEqual(['$1,000 Si30 REVEAL ANY EXPLORED SPOT FOR 8 S', '$800 SEES STEALTH WITHIN 8 TILES']);
    }
  });
});

describe('SPC powers in the HUD (D-CLIENT-32)', () => {
  type Fx = ReturnType<typeof setup>;
  let tick = 100;
  /** A fresh snapshot with `edit` applied. */
  const push = (f: Fx, edit: (v: ViewSnapshot) => void) => {
    const v = view(++tick);
    edit(v);
    f.t.views.emit(v);
    f.frame();
  };
  /** Sweep researched, with a powered Comms Array. */
  const comms = (v: ViewSnapshot) => {
    v.you.upgrades = ['sweep'];
    v.structures.push(struct(64, 0, 'comms_array', 34, 4, 2, 2));
  };
  const cellRect = (g: { x: number; y: number; cols: number; cellW: number; cellH: number; gap: number }, i: number): Rect => ({
    x: g.x + (i % g.cols) * (g.cellW + g.gap),
    y: g.y + Math.floor(i / g.cols) * (g.cellH + g.gap),
    w: g.cellW,
    h: g.cellH,
  });
  /** The text a cameo shows over its wipe (the % or the clock) and its label (ON HOLD / LAUNCH / IN FLIGHT). */
  const shown = (grid: CameoGrid, i: number) => {
    const cell = grid['cells'][i];
    return { pct: cell['pct'].text as string, label: cell['hold'].visible ? (cell['hold'].text as string) : '', dim: cell['dim'].visible as boolean };
  };

  it('desktop: the SPC tab ends with Sweep and Core Relaunch; a click aims Sweep, again stops; blocked and waiting ones do nothing', () => {
    const f = setup('desktop');
    const l = f.hud.layout as DesktopLayout;
    const grid = f.hud['desktop']!.sidebar.grid;
    // Nothing usable on SPC yet: the tab is muted, Sweep greyed (not researched), Relaunch counting down to 10:00.
    expect(f.hud['desktop']!.sidebar['tabs'][7].muted).toBe(true);
    f.click(l.sidebar.tabs[7]);
    expect(f.state.sidebar.tab).toBe('SPC');
    f.frame();
    expect(grid.items.map((x) => x.id)).toEqual(['sweep', 'relaunch']);
    expect(shown(grid, 0)).toEqual({ pct: '', label: '', dim: true });
    expect(shown(grid, 1)).toEqual({ pct: '9:48', label: '', dim: false }); // 0:12 into the match
    f.history.length = 0;
    f.click(cellRect(l.sidebar.grid, 0));
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.history.filter((i) => i.t === 'Sweep' || i.t === 'Relaunch')).toEqual([]);
    expect(f.state.mode).toBe('normal');
    // Researched, with a working Comms Array: the tab lights up, a click aims, a second click (or RMB) stops.
    push(f, comms);
    expect(f.hud['desktop']!.sidebar['tabs'][7].muted).toBe(false);
    expect(shown(grid, 0).dim).toBe(false);
    f.click(cellRect(l.sidebar.grid, 0));
    expect(f.state.mode).toBe('aim');
    expect(f.state.aim?.kind).toBe('sweep');
    expect(buildableTooltip(grid.items[0])).toMatchObject({ title: 'SWEEP', lines: [{ text: 'FREE TO USE' }, { text: 'HOTKEY S' }, { text: 'PICK A SPOT (RMB / ESC: CANCEL)' }, {}] });
    f.click(cellRect(l.sidebar.grid, 0));
    expect(f.state.mode).toBe('normal');
    f.click(cellRect(l.sidebar.grid, 0));
    f.click(cellRect(l.sidebar.grid, 0), { button: 2 });
    expect(f.state.mode).toBe('normal');
    // Recharging: the clock wipe with the time left, and a click does nothing.
    push(f, (v) => {
      comms(v);
      v.you.sweepReadyTick = v.tick + 20 * 42;
    });
    expect(shown(grid, 0)).toEqual({ pct: '0:42', label: '', dim: false });
    f.click(cellRect(l.sidebar.grid, 0));
    expect(f.state.mode).toBe('normal');
    expect(buildableTooltip(grid.items[0]).lines?.[2]).toMatchObject({ text: 'READY IN 0:42' });
  });

  it('desktop: Core Relaunch aims once it opens, then shows LAUNCH and IN FLIGHT with their clocks', () => {
    const f = setup('desktop');
    const l = f.hud.layout as DesktopLayout;
    const grid = f.hud['desktop']!.sidebar.grid;
    f.click(l.sidebar.tabs[7]);
    const live = (v: ViewSnapshot) => {
      (v as { phase: string }).phase = 'live';
      v.matchSec = 700;
      v.you.cash = 5_000_000;
      v.you.materials.steel = 200_000;
    };
    push(f, live);
    expect(shown(grid, 1)).toEqual({ pct: '', label: '', dim: false });
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.state.aim?.kind).toBe('relaunch');
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.state.mode).toBe('normal');
    // Short of steel: greyed out with the shortfall.
    push(f, (v) => {
      live(v);
      v.you.materials.steel = 0;
    });
    expect(shown(grid, 1).dim).toBe(true);
    expect(grid.items[1]).toMatchObject({ enabled: false, reason: 'NEEDS 150 STEEL' });
    // Under way: the stage, its clock, and taps do nothing (the prep can't be cancelled).
    push(f, (v) => {
      live(v);
      v.you.relaunch = { stage: 'prep', untilTick: v.tick + 20 * 15, tx: 30, ty: 30 } as PrivateState['relaunch'];
    });
    expect(shown(grid, 1)).toEqual({ pct: '0:15', label: 'LAUNCH', dim: false });
    push(f, (v) => {
      live(v);
      v.you.relaunch = { stage: 'flight', untilTick: v.tick + 20 * 4, tx: 30, ty: 30 } as PrivateState['relaunch'];
    });
    expect(shown(grid, 1)).toEqual({ pct: '0:04', label: 'IN FLIGHT', dim: false });
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.state.mode).toBe('normal');
  });

  it("desktop: after a click, the next cameo's tooltip shows without leaving the grid", () => {
    const f = setup('desktop');
    const l = f.hud.layout as DesktopLayout;
    f.click(l.sidebar.tabs[7]);
    push(f, comms);
    const ptr = f.hud['pointer']!;
    const due = () => ptr.tooltipDue(f.hud['lastNow']) && ptr.hoverRegion?.tooltip?.()?.title;
    const p0 = f.at(cellRect(l.sidebar.grid, 0));
    const p1 = f.at(cellRect(l.sidebar.grid, 1));
    f.canvas.fire('pointermove', p0.x, p0.y);
    f.frame(500);
    expect(due()).toBe('SWEEP');
    // A click hides it while the pointer stays on that cameo...
    f.click(cellRect(l.sidebar.grid, 0));
    f.frame(500);
    expect(due()).toBe(false);
    // ...and the next cameo's shows at once (the hover delay already ran), as on reaching another region.
    f.canvas.fire('pointermove', p1.x, p1.y);
    f.frame(16);
    expect(due()).toBe('CORE RELAUNCH');
  });

  it('phone: SPC → Sweep aims (the USE card covers the panel); a blocked Relaunch tap opens its info card; the info row names it', () => {
    const f = setup('phone', 2556, 1179, 3);
    const l = f.hud.layout as PhoneLayout;
    const grid = f.hud.phone!.grid;
    push(f, comms);
    f.click(l.cats[7], { pointerType: 'touch' });
    expect(f.state.sidebar.tab).toBe('SPC');
    f.frame();
    expect(grid.items.map((x) => x.id)).toEqual(['sweep', 'relaunch']);
    // Waiting for 10:00: a tap shows why (touch has no hover tooltips), and the info row says it.
    f.click(cellRect(l.grid, 1), { pointerType: 'touch' });
    expect(f.state.infoCard?.defId).toBe('relaunch');
    expect(f.hud['common']!.info['spec']({ defId: 'relaunch' })).toMatchObject({ title: 'CORE RELAUNCH', lines: [{ text: '$2,500 St150' }, { text: 'HOTKEY L' }, { text: 'AVAILABLE AT 10:00' }, {}] });
    f.frame();
    expect(f.hud.phone!['info'].text).toBe('CORE RELAUNCH  AVAILABLE AT 10:00');
    const view = f.at({ x: 300, y: 150, w: 0, h: 0 }); // the game view: any press dismisses the card
    f.canvas.fire('pointerdown', view.x, view.y, { pointerType: 'touch' });
    f.canvas.fire('pointerup', view.x, view.y, { pointerType: 'touch' });
    expect(f.state.infoCard).toBeNull();
    f.frame();
    f.click(cellRect(l.grid, 0), { pointerType: 'touch' });
    expect(f.state.mode).toBe('aim');
    expect(f.state.aim?.kind).toBe('sweep');
    expect(f.hud.phone!['info'].text).toBe('SWEEP  READY');
    f.frame();
    expect(f.hud.ctx.buttons.find((b) => b.region.name === 'aim-use')?.visible).toBe(true);
  });
});
