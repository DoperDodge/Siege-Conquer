// GameClient: the client's single source of truth during a match. Renderer, HUD, input and audio all
// code against this class (plus ClientState in state.ts and the contracts in contracts.ts).
//
// Data flow (§21.5, §21.7, §22.2):
//   transport.onInit  → info (MatchInfo; terrain/ore arrays are patched in place by tilePatches)
//   transport.onView  → "materialized" snapshot: fog / you.buildable / you.severed are always the
//                       latest known copies (the wire sends them only when they change), entity maps
//                       rebuilt, positions pushed to the interpolation timeline, events queued.
//   match loop        → beginFrame(now) moves queued events to `frameEvents` (every system sees the
//                       same events during one frame), then input/controller/renderer/HUD update.
//   intents           → GameController (controller.ts) turns them into ClientState changes + Commands.
//
// Ownership: the client mutates `state`; it never mutates `view` objects after materialization.
import { SUB_PER_PX, TICK_MS, type Command } from '@fallpoint/shared';
import type { GhostView, MatchInfo, PickupView, ProjectileView, PublicPlayer, StructureView, UnitView, ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import type { MatchTransport, TransportStatus } from '../net/transport';
import { IntentBus } from './intents';
import { SnapshotTimeline } from './interp';
import { ALERTS_MAX, BANNER_MS, CHAT_MAX, KILL_FEED_MAX, type ClientState } from './state';

export type Relation = 'own' | 'ally' | 'enemy' | 'neutral';

export interface GameClientOptions {
  transport: MatchTransport;
  state: ClientState;
  /** Wall clock (performance.now by default; tests inject their own). */
  now?: () => number;
}

type Fn<T> = (v: T) => void;

export class GameClient {
  readonly transport: MatchTransport;
  readonly state: ClientState;
  readonly intents = new IntentBus();
  readonly now: () => number;

  /** MATCH_INIT (null until received). */
  info: MatchInfo | null = null;
  /** Newest materialized snapshot and the one before it, with receive times (performance.now ms). */
  view: ViewSnapshot | null = null;
  prevView: ViewSnapshot | null = null;
  viewTime = 0;
  prevViewTime = 0;
  /** Last transport status (pause/speed/errors). */
  status: TransportStatus | null = null;

  /** Entity lookups for the newest snapshot (id → view). Rebuilt per snapshot; don't keep references across frames. */
  readonly units = new Map<number, UnitView>();
  readonly structures = new Map<number, StructureView>();
  readonly ghosts = new Map<number, GhostView>();
  readonly projectiles = new Map<number, ProjectileView>();
  readonly pickups = new Map<number, PickupView>();

  /** Materialized fog (FOG_* per tile) and its version (bumps when it changes). */
  fog: Uint8Array | null = null;
  fogVersion = 0;
  /** Build Area / Severed bitsets (1 byte per tile) and their version. */
  buildable: Uint8Array | null = null;
  severed: Uint8Array | null = null;
  buildableVersion = 0;
  /** Bumped when terrain/ore tiles change; `dirtyTiles` lists them until the renderer calls takeDirtyTiles(). */
  terrainVersion = 0;
  private dirtyTiles: number[] = [];

  /** Interpolation timelines for units and projectiles (§21.7). */
  readonly unitTimeline = new SnapshotTimeline();
  readonly projectileTimeline = new SnapshotTimeline();

  /** Events received since the last beginFrame(), and the ones being processed this frame. */
  private pendingEvents: ViewEvent[] = [];
  frameEvents: ViewEvent[] = [];

  private readonly initFns: Fn<MatchInfo>[] = [];
  private readonly viewFns: Fn<ViewSnapshot>[] = [];
  private readonly uiFns: (() => void)[] = [];
  private readonly unsubs: (() => void)[] = [];
  private frameNow = -1;
  private frameTick = 0;
  private scratch = { x: 0, y: 0 };
  private destroyed = false;

  constructor(opts: GameClientOptions) {
    this.transport = opts.transport;
    this.state = opts.state;
    this.now = opts.now ?? (() => performance.now());
    this.unsubs.push(
      this.transport.onInit((info) => this.receiveInit(info)),
      this.transport.onView((v) => this.receiveView(v)),
      this.transport.onStatus((s) => this.receiveStatus(s)),
    );
  }

  // ------------------------------------------------------------------------------------------ public API
  /** True once MATCH_INIT and the first snapshot arrived. */
  get ready(): boolean {
    return this.info !== null && this.view !== null;
  }

  /** The viewer's player id (−1 before MATCH_INIT). */
  get me(): number {
    return this.info ? this.info.you : -1;
  }

  player(id: number): PublicPlayer | undefined {
    return this.info?.players[id];
  }

  relation(owner: number): Relation {
    if (owner < 0 || !this.info) return 'neutral';
    if (owner === this.info.you) return 'own';
    return this.info.players[owner]?.team === this.info.team ? 'ally' : 'enemy';
  }

  /** Send a command to the sim/server (validated there; never trust the client). */
  send(cmd: Command): void {
    if (!this.destroyed) this.transport.send(cmd);
  }

  onInit(fn: Fn<MatchInfo>): () => void {
    this.initFns.push(fn);
    if (this.info) fn(this.info);
    return () => remove(this.initFns, fn);
  }

  onView(fn: Fn<ViewSnapshot>): () => void {
    this.viewFns.push(fn);
    return () => remove(this.viewFns, fn);
  }

  /** DOM/React-facing changes (menu open, match end, status). */
  onUi(fn: () => void): () => void {
    this.uiFns.push(fn);
    return () => remove(this.uiFns, fn);
  }

  notifyUi(): void {
    for (const fn of this.uiFns.slice()) fn();
  }

  /** Start of a render frame: publish queued events to `frameEvents` and fix the interpolation clock. */
  beginFrame(now: number): void {
    this.frameEvents.length = 0;
    if (this.pendingEvents.length) {
      const t = this.frameEvents;
      this.frameEvents = this.pendingEvents;
      this.pendingEvents = t;
    }
    this.frameNow = now;
    this.frameTick = this.unitTimeline.renderTick(now);
  }

  /** Fractional sim tick being rendered (≈100 ms behind the newest snapshot). */
  renderTick(now: number): number {
    return now === this.frameNow ? this.frameTick : this.unitTimeline.renderTick(now);
  }

  /**
   * Interpolated position of a unit in whole native px (§21.7), or null if unknown.
   * Without `out`, the returned object is shared scratch, valid until the next call.
   */
  interpolatedPos(unitId: number, now: number, out?: { x: number; y: number }): { x: number; y: number } | null {
    const o = out ?? this.scratch;
    if (this.unitTimeline.sample(unitId, this.renderTick(now), o)) return o;
    const u = this.units.get(unitId);
    if (!u) return null;
    o.x = Math.round(u.x / SUB_PER_PX);
    o.y = Math.round(u.y / SUB_PER_PX);
    return o;
  }

  /** Interpolated projectile position in whole native px (same rules as units). */
  interpolatedProjectilePos(id: number, now: number, out?: { x: number; y: number }): { x: number; y: number } | null {
    const o = out ?? this.scratch;
    const rt = this.projectileTimeline.renderTick(now);
    if (this.projectileTimeline.sample(id, rt, o)) return o;
    const p = this.projectiles.get(id);
    if (!p) return null;
    o.x = Math.round(p.x / SUB_PER_PX);
    o.y = Math.round(p.y / SUB_PER_PX);
    return o;
  }

  /** Tiles whose terrain/ore changed since the last call (renderer invalidates chunks). */
  takeDirtyTiles(): number[] {
    const d = this.dirtyTiles;
    this.dirtyTiles = [];
    return d;
  }

  /** The viewer's commander, if alive and known. */
  commander(): UnitView | undefined {
    const id = this.view?.you.commanderId;
    return id ? this.units.get(id) : undefined;
  }

  core(): StructureView | undefined {
    const id = this.view?.you.coreId;
    return id ? this.structures.get(id) : undefined;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const u of this.unsubs) u();
    this.intents.clear();
    this.initFns.length = 0;
    this.viewFns.length = 0;
    this.uiFns.length = 0;
    this.transport.close();
  }

  // ------------------------------------------------------------------------------------------ receive
  /** MATCH_INIT handler (public for tests / alternative transports). */
  receiveInit(info: MatchInfo): void {
    this.info = info;
    this.fog = new Uint8Array(info.mapW * info.mapH);
    this.terrainVersion++;
    for (const fn of this.initFns.slice()) fn(info);
    this.notifyUi();
  }

  /** SNAPSHOT handler: materialize deltas, rebuild lookups, feed interpolation, queue events. */
  receiveView(v: ViewSnapshot): void {
    const now = this.now();
    const info = this.info;
    // ---- materialize fog / Build Area (sent only when changed) ----
    if (v.fog) {
      this.fog = v.fog;
      this.fogVersion++;
    } else if (this.fog) v.fog = this.fog;
    if (v.you.buildableVersion !== this.buildableVersion) {
      // A new version always carries both bitsets (null = none on the server).
      this.buildable = v.you.buildable;
      this.severed = v.you.severed;
      this.buildableVersion = v.you.buildableVersion;
    }
    v.you.buildable = this.buildable;
    v.you.severed = this.severed;
    // ---- terrain / ore patches for visible tiles ----
    if (v.tilePatches && info) {
      const p = v.tilePatches;
      for (let i = 0; i + 3 < p.length; i += 4) {
        const t = p[i];
        info.terrain[t] = p[i + 1];
        info.ore[t] = p[i + 2];
        info.oreAmount[t] = p[i + 3];
        this.dirtyTiles.push(t);
      }
      this.terrainVersion++;
    }
    // ---- lookups ----
    fillMap(this.units, v.units);
    fillMap(this.structures, v.structures);
    fillMap(this.ghosts, v.ghosts);
    fillMap(this.projectiles, v.projectiles);
    fillMap(this.pickups, v.pickups);
    this.unitTimeline.push(v.tick, now, v.units);
    this.projectileTimeline.push(v.tick, now, v.projectiles);
    // ---- selection hygiene: drop ids that died or left vision ----
    const sel = this.state.selection;
    if (sel.size) {
      let changed = false;
      for (const id of sel) {
        if (!this.units.has(id) && !this.structures.has(id)) {
          sel.delete(id);
          changed = true;
        }
      }
      if (changed) this.state.selectionVersion++;
    }
    // ---- events → queue + HUD lists ----
    for (const e of v.events) {
      this.pendingEvents.push(e);
      this.applyEventToState(e, now);
    }
    const endedNow = v.phase === 'ended' && this.view?.phase !== 'ended';
    this.prevView = this.view;
    this.prevViewTime = this.viewTime;
    this.view = v;
    this.viewTime = now;
    for (const fn of this.viewFns.slice()) fn(v);
    if (endedNow || this.prevView === null) this.notifyUi();
  }

  private receiveStatus(s: TransportStatus): void {
    const prev = this.status;
    this.status = s;
    const now = this.now();
    this.unitTimeline.setTickMs(s.tickMs || TICK_MS);
    this.projectileTimeline.setTickMs(s.tickMs || TICK_MS);
    if (!prev || prev.paused !== s.paused) {
      this.unitTimeline.setPaused(s.paused, now);
      this.projectileTimeline.setPaused(s.paused, now);
    }
    this.state.paused = s.paused;
    this.state.speed = (s.speed === 2 || s.speed === 4 ? s.speed : 1) as 1 | 2 | 4;
    this.notifyUi();
  }

  private applyEventToState(e: ViewEvent, now: number): void {
    const st = this.state;
    switch (e.t) {
      case 'alert':
        st.alerts.push({ kind: e.kind, x: e.x, y: e.y, tick: this.view?.tick ?? 0, time: now });
        if (st.alerts.length > ALERTS_MAX) st.alerts.shift();
        st.alertCursor = -1;
        break;
      case 'banner':
        st.banners.push({ text: e.text, sub: e.sub, time: now, until: now + BANNER_MS });
        break;
      case 'kill':
        // §13.10: big kills + kills involving you; "Full kill feed" also shows your team's (D-CLIENT-2).
        if (!e.big && !st.settings.fullKillFeed && e.killer !== this.me && e.victim !== this.me) break;
        st.killFeed.push({ killer: e.killer, victim: e.victim, what: e.what, big: !!e.big, time: now });
        if (st.killFeed.length > KILL_FEED_MAX) st.killFeed.shift();
        break;
      case 'eliminated':
        st.killFeed.push({ killer: e.by, victim: e.player, what: 'core', big: true, eliminated: true, placement: e.placement, time: now });
        if (st.killFeed.length > KILL_FEED_MAX) st.killFeed.shift();
        break;
      case 'chat':
        st.chat.push({ from: e.from, text: e.text, team: e.team, time: now });
        if (st.chat.length > CHAT_MAX) st.chat.shift();
        break;
      default:
        break;
    }
  }
}

function fillMap<T extends { id: number }>(m: Map<number, T>, list: readonly T[]): void {
  m.clear();
  for (let i = 0; i < list.length; i++) m.set(list[i].id, list[i]);
}

function remove<T>(arr: T[], v: T): void {
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1);
}
