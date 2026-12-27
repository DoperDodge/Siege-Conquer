// HUD test fixture in node (no rendering): createHud on a fake Application / canvas and a GameClient fed synthetic
// snapshots, with pointer events and the emitted intents recorded.
import '@fallpoint/shared';
import { MATERIALS, defaultSettings, type Command, type MaterialId } from '@fallpoint/shared';
import { FOG_VISIBLE, SF, UF, type BuildableView, type MatchInfo, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { Container, type Application } from 'pixi.js';
import { expect } from 'vitest';
import { GameClient } from '../../game/client';
import { GameController } from '../../game/controller';
import type { Intent } from '../../game/intents';
import { NO_INSETS } from '../../game/layout';
import { DEFAULT_SETTINGS, type Layout } from '../../game/settings';
import { createClientState } from '../../game/state';
import { Listeners, type MatchTransport, type TransportStatus } from '../../net/transport';
import { createHud, type HudImpl } from '../index';
import type { Rect } from '../layout';
import type { Region } from '../regions';
import type { PixelText } from '../text';
import type { Button } from '../widgets';

const W = 64;
const H = 64;
export const PX = 256;

/** PC and iPad canvases (HUD px), then phones between their strips (docs/DECISIONS.md D-CLIENT-37), lying down and upright. */
export const WIDE: readonly [string, Layout, number, number][] = [
  ['PC', 'desktop', 640, 360],
  ['PC 4:3', 'desktop', 682, 512],
  ['iPad', 'tablet', 796, 531],
  ['iPad upright', 'tablet', 546, 737],
  ['iPad mini upright', 'tablet', 496, 706],
  ['iPad Pro upright', 'tablet', 683, 910],
  ['the smallest window with a tablet’s HUD', 'tablet', 490, 490],
];
export const PHONES: readonly [string, Layout, number, number][] = [
  ['iPhone 13 lying down', 'phone', 450, 197],
  ['iPhone SE lying down', 'phone', 444, 220],
  ['Pixel lying down', 'phone', 570, 270],
  ['iPhone 13', 'phone', 234, 398],
  ['iPhone 13 app', 'phone', 234, 457],
  ['iPhone 13 mini', 'phone', 225, 377],
  ['Galaxy S7', 'phone', 205, 320],
  ['iPad, half the screen', 'phone', 393, 497],
];
/** Some of them for `setup`: layout, physical px and HUD scale. */
export const SCREENS = [
  ['desktop', 1920, 1080, 3],
  ['tablet', 2388, 1593, 3],
  ['tablet', 1488, 2118, 3],
  ['phone', 2250, 985, 5],
  ['phone', 1170, 1990, 5],
  ['phone', 985, 1600, 5],
] as const;

export class FakeTransport implements MatchTransport {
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
export class FakeCanvas {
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

export function info(): MatchInfo {
  const n = W * H;
  return {
    version: 1, mapId: 't', mapName: 'T', seed: 1, settings: defaultSettings(),
    players: [
      { id: 0, name: 'Me', faction: 'plunder', team: 0, color: 0, isBot: false },
      { id: 1, name: 'Foe', faction: 'bulwark', team: 1, color: 1, isBot: true },
    ],
    you: 0, team: 0, mapW: W, mapH: H,
    terrain: new Uint8Array(n), elevation: new Uint8Array(n), ore: new Uint8Array(n), oreAmount: new Uint8Array(n), coreRadius: 18, sites: [], tick: 0,
  } as MatchInfo;
}

export function unit(id: number, owner: number, def: string, tx: number, ty: number, flags = 0): UnitView {
  const rel = owner === 0 ? UF.OWN | UF.SELECTABLE : UF.HOSTILE;
  return { id, owner, def, x: (tx * 16 + 8) * PX, y: (ty * 16 + 8) * PX, facing: 0, turret: 0, hp: 100, maxHp: 100, rank: 0, flags: flags | rel, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0, cast: null, charge: -1 } as UnitView;
}

export function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, o: Partial<StructureView> = {}): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 900, maxHp: 1000, flags: owner === 0 ? SF.OWN : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest', ...o } as StructureView;
}

export function b(id: string, kind: 'unit' | 'structure', tab: string, o: Partial<BuildableView> = {}): BuildableView {
  return { id, kind, tab, cat: kind === 'unit' ? 'infantry' : null, cost: { cash: 100 }, enabled: true, reason: null, afford: true, hotkey: id[0].toUpperCase(), queued: 0, progress: 0, ...o } as BuildableView;
}

function zeros(): Record<MaterialId, number> {
  const o = {} as Record<MaterialId, number>;
  for (const m of MATERIALS) o[m] = 0;
  return o;
}

export function view(tick: number): ViewSnapshot {
  const n = W * H;
  const materials = zeros();
  materials.copper = 300_000;
  const you = {
    pid: 0, alive: true, placement: 0, cash: 4_350_000, cashRate: 42_000, materials, materialRates: zeros(), storageCap: 0, waterCap: 0, trade: null, autoBuy: false,
    power: { gen: 100_000, demand: 50_000, stored: 0, cap: 0, satisfaction: 1000 }, supply: { used: 4, cap: 20 }, harvesters: 0,
    coreTier: 1, coreId: 50, coreUpgrade: null, commanderId: 1, commanderRespawnTick: -1, commanderDeaths: 0,
    abilities: { boost: 0, flare: 100, signature: 0, payload: 0 }, signature: 'x', cmdr: { assist: true, priority: 0, mineTile: -1 },
    abilityReady: {}, charge: {}, contraband: [], clouds: [], shields: [], channel: null,
    queues: [{ cat: 'infantry', paused: false, items: [], producers: [60], primary: 0, maintain: null }],
    buildables: [b('barracks', 'structure', 'CMD'), b('refinery', 'structure', 'CMD', { enabled: false, reason: 'Requires Core' }), b('rifleman', 'unit', 'INF')],
    buildableVersion: 1, buildable: new Uint8Array(n).fill(1), severed: null, upgrades: [], rebuildGhosts: [], controlGroups: [], primary: {},
    relics: [], pings: [], locatorNextTick: -1, locatorPaused: false, sweepReadyTick: 0, smoke: [], surge: null, vote: null, veils: [], beams: [], outposts: [], superweapon: null,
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

export function setup(layout: Layout = 'desktop', w = 1280, h = 720, dpr = 1, hudScale?: number) {
  const t = new FakeTransport();
  const scale = hudScale ?? Math.max(1, Math.floor(Math.min(w / 640, h / 360)));
  const state = createClientState(DEFAULT_SETTINGS, layout, { w, h, cssW: w / dpr, cssH: h / dpr, dpr, safe: NO_INSETS }, scale, scale);
  let now = 1000;
  const client = new GameClient({ transport: t, state, now: () => now });
  const ctl = new GameController(client);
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
  return { t, client, ctl, state, hud, canvas, app, history, frame, at, phys, click, advance: (ms: number) => (now += ms), now: () => now };
}

export type Setup = ReturnType<typeof setup>;

/** Texts on the HUD, or in one part of it, and where they are (HUD px). */
export function texts(s: Setup, from: Container = s.hud.root): { text: string; r: Rect }[] {
  const g = s.hud.layout!.canvas;
  const list: { text: string; r: Rect }[] = [];
  const walk = (c: Container) => {
    if (!c.visible) return;
    const t = c as PixelText;
    if ('textW' in c && t.text) {
      const at = c.getBounds();
      list.push({ text: t.text, r: { x: (at.x - g.ox) / g.scale, y: (at.y - g.oy) / g.scale, w: at.width / g.scale, h: at.height / g.scale } });
    } else for (const ch of c.children) walk(ch as Container);
  };
  walk(from);
  return list;
}

export const says = (s: Setup, text: string): boolean => texts(s).some((t) => t.text === text);

/** The button of that name (whether or not it shows). */
export function button(s: Setup, name: string): Button {
  const b = s.hud.ctx.buttons.find((x) => x.region.name === name);
  if (!b) throw new Error(`no button ${name}`);
  return b;
}

/** Hold a finger (or the mouse) on it for longer than a tap, then let go. */
export function hold(s: Setup, name: string, o: Record<string, unknown> = { pointerType: 'touch' }): void {
  const r = region(s, name);
  expect(r.active, name).toBe(true);
  const p = s.at({ x: r.x, y: r.y, w: r.w, h: r.h });
  s.canvas.fire('pointerdown', p.x, p.y, o);
  s.advance(400);
  s.frame();
  s.canvas.fire('pointerup', p.x, p.y, o);
  s.frame();
}

/** What the tooltip over it says, line by line. */
export function tip(s: Setup, name: string): string[] {
  const t = region(s, name).tooltip?.();
  return t ? [t.title, ...(t.lines ?? []).map((l) => l.text)] : [];
}

export function region(s: Setup, name: string): Region {
  const r = (s.hud.regions as unknown as { list: Region[] }).list.find((x) => x.name === name);
  if (!r) throw new Error(`no region ${name}`);
  return r;
}

export function press(s: Setup, name: string, o: Record<string, unknown> = {}): void {
  const r = region(s, name);
  expect(r.active, name).toBe(true);
  s.click({ x: r.x, y: r.y, w: r.w, h: r.h }, o);
}
