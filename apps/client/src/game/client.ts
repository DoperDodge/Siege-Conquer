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
import { SUB_PER_PX, SUB_PER_TILE, TICK_MS, type Command } from '@fallpoint/shared';
import { UF, type GhostView, type MatchInfo, type MatchSummary, type PickupView, type ProjectileView, type PublicPlayer, type StructureView, type UnitView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import type { InitExtras, MatchTransport, TransportStatus } from '../net/transport';
import { IntentBus } from './intents';
import { SnapshotTimeline } from './interp';
import { CommanderPredictor, commanderState, facingOf } from './predict';
import { ALERTS_MAX, BANNER_MS, CHAT_MAX, KILL_FEED_MAX, putAway, type ClientState } from './state';

export type Relation = 'own' | 'ally' | 'enemy' | 'neutral';

export interface GameClientOptions {
  transport: MatchTransport;
  state: ClientState;
  /** Wall clock (performance.now by default; tests inject their own). */
  now?: () => number;
  /**
   * Predict the own commander (§21.7). Default: on for remote transports (the server is a round trip away),
   * off offline (the local sim answers within a tick).
   */
  predict?: boolean;
}

type Fn<T> = (v: T) => void;

/** Camera reports to the server (remote): at most this often, and only after moving this far (native px). */
const CAMERA_REPORT_MS = 2000;
const CAMERA_REPORT_PX = 32;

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
  /** Last transport status (pause/speed/errors; remote: link state, RTT, bandwidth). */
  status: TransportStatus | null = null;
  /** Highest command seq the server had applied in the newest snapshot (remote only). */
  ack = 0;
  /** Commander prediction (remote matches), null when off. */
  readonly predictor: CommanderPredictor | null;
  /**
   * Camera centre (native px) the server stored for this player, from a remote MATCH_INIT (a rejoin after a
   * reload restores it, §22.4). The match view uses it instead of centring on the Core; null otherwise.
   */
  initialCamera: { x: number; y: number } | null = null;
  /** How many times the match stream was re-synchronized (reconnects). */
  resyncs = 0;
  /**
   * The post-match summary (§3.3). It never changes: the first one is kept, so the results screen works it out only
   * once. A local match sends it a single time, a server with every snapshot after the end.
   */
  summary: MatchSummary | null = null;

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
  /** Whose view the newest snapshot is (−1 before MATCH_INIT). */
  private pov = -1;

  constructor(opts: GameClientOptions) {
    this.transport = opts.transport;
    this.state = opts.state;
    this.now = opts.now ?? (() => performance.now());
    const remote = this.transport.kind === 'remote';
    this.predictor = (opts.predict ?? remote) ? new CommanderPredictor() : null;
    // Network snapshots arrive at 10 Hz with jitter: let the render delay adapt (§21.7).
    this.unitTimeline.adaptive = remote;
    this.projectileTimeline.adaptive = remote;
    this.unsubs.push(
      this.transport.onInit((info, extras) => this.receiveInit(info, extras)),
      this.transport.onView((v, ack) => this.receiveView(v, ack)),
      this.transport.onStatus((s) => this.receiveStatus(s)),
    );
    const stick = this.transport.onStick?.((seq, cmd, at) => this.predictor?.input(seq, cmd.fx, cmd.fy, cmd.boost, at));
    if (stick) this.unsubs.push(stick);
  }

  // ------------------------------------------------------------------------------------------ public API
  /** True once MATCH_INIT and the first snapshot arrived. */
  get ready(): boolean {
    return this.info !== null && this.view !== null;
  }

  /**
   * The player whose view this is (−1 before MATCH_INIT): you, or once you are out whoever you watch (§13.10). What is
   * "own", visible or affordable on this screen is theirs.
   */
  get me(): number {
    return this.pov;
  }

  /** Your own player id, whoever you watch (−1 before MATCH_INIT). */
  get self(): number {
    return this.info ? this.info.you : -1;
  }

  /** You and your whole team are out: those who still play don't get your chat (§13.10, net/view.ts filterEvents). */
  get teamOut(): boolean {
    const { info } = this;
    const s = this.view?.you.spectate;
    return !!info && !!s && !s.options.some((o) => info.players[o.player]?.team === info.team);
  }

  player(id: number): PublicPlayer | undefined {
    return this.info?.players[id];
  }

  relation(owner: number): Relation {
    if (owner < 0 || !this.info) return 'neutral';
    if (owner === this.pov) return 'own';
    const { players } = this.info;
    return players[owner]?.team === players[this.pov]?.team ? 'ally' : 'enemy';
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
    if (this.transport.kind === 'remote') this.reportCamera(now);
  }

  private camReportAt = -Infinity;
  private camReportX = NaN;
  private camReportY = NaN;

  /** Remote matches: tell the server where we look now and then, so a rejoin after a reload restores it (§22.4). */
  private reportCamera(now: number): void {
    if (!this.ready || now - this.camReportAt < CAMERA_REPORT_MS) return;
    const { x, y } = this.state.camera;
    if (Math.abs(x - this.camReportX) + Math.abs(y - this.camReportY) < CAMERA_REPORT_PX) return;
    this.camReportAt = now;
    this.camReportX = x;
    this.camReportY = y;
    this.send({ t: 'camera', x: Math.round(x * SUB_PER_PX), y: Math.round(y * SUB_PER_PX) });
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
    if (!this.unitTimeline.sample(unitId, this.renderTick(now), o)) {
      const u = this.units.get(unitId);
      if (!u) return null;
      o.x = Math.round(u.x / SUB_PER_PX);
      o.y = Math.round(u.y / SUB_PER_PX);
    }
    // The own commander is predicted ahead of the interpolated world (§21.7).
    if (this.predictor && unitId === this.view?.you.commanderId) this.predictor.apply(now, o);
    return o;
  }

  /** Facing to draw a unit with: the predicted ship turns with the stick at once, everything else as the server says. */
  displayFacing(u: UnitView, now: number): number {
    const p = this.predictor;
    if (p && u.id === this.view?.you.commanderId && p.active(now)) {
      const c = p.current();
      if (c && (c.fx !== 0 || c.fy !== 0)) return facingOf(c.fx, c.fy);
    }
    return u.facing;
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
  receiveInit(info: MatchInfo, extras?: InitExtras): void {
    const resync = !!extras?.resync && this.info !== null;
    this.info = info;
    if (!resync) this.pov = info.you;
    this.fog = new Uint8Array(info.mapW * info.mapH);
    this.terrainVersion++;
    this.predictor?.reset();
    this.predictor?.setMap(info.mapW, info.mapH);
    this.ack = 0;
    if (resync) {
      // A reconnect: a fresh stream follows (FULL_SYNC). Positions restart from it; the new Build Area version is
      // taken whatever its number (a restored match may reuse one we saw).
      this.resyncs++;
      this.unitTimeline.clear();
      this.projectileTimeline.clear();
      this.buildableVersion = -1;
      if (extras) this.mergeChat(extras.chat);
    } else if (extras) {
      // Rejoin after a reload: the server's camera, the last chat lines and the active alerts (§22.4).
      const cam = extras.camera;
      this.initialCamera = cam.x > 0 || cam.y > 0 ? { x: Math.round(cam.x / SUB_PER_PX), y: Math.round(cam.y / SUB_PER_PX) } : null;
      const now = this.now();
      for (const e of extras.chat) this.applyEventToState(e, now - 60_000);
      for (const e of extras.alerts) this.applyEventToState(e, now);
    }
    for (const fn of this.initFns.slice()) fn(info);
    this.notifyUi();
  }

  /** After a reconnect: append the chat lines we missed (the server resends its last 50; ours end somewhere in them). */
  private mergeChat(lines: ViewEvent[]): void {
    const chat = this.state.chat;
    const server = lines.filter((e): e is Extract<ViewEvent, { t: 'chat' }> => e.t === 'chat');
    let from = 0;
    if (chat.length) {
      // Find where our newest lines sit in the server's list (match the last up-to-3 lines).
      const k = Math.min(3, chat.length);
      const tail = chat.slice(-k);
      for (let j = server.length - k; j >= 0; j--) {
        let ok = true;
        for (let m = 0; m < k && ok; m++) ok = server[j + m].from === tail[m].from && server[j + m].text === tail[m].text && server[j + m].team === tail[m].team;
        if (ok) {
          from = j + k;
          break;
        }
      }
    }
    const now = this.now();
    for (let i = from; i < server.length; i++) this.applyEventToState(server[i], now);
  }

  /** SNAPSHOT handler: materialize deltas, rebuild lookups, feed interpolation, queue events. */
  receiveView(v: ViewSnapshot, ack?: number): void {
    const now = this.now();
    if (ack !== undefined) this.ack = ack;
    const info = this.info;
    const turned = this.takeSeat(v);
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
    // ---- commander prediction: re-base on the server's position ----
    const pr = this.predictor;
    if (pr && this.state.spectate) pr.clearBase(); // somebody else's ship, or a wreck
    else if (pr && info) {
      const cm = v.you.commanderId ? this.units.get(v.you.commanderId) : undefined;
      if (cm && cm.hp > 0 && !(cm.flags & UF.INSIDE)) {
        pr.viewLagMs = this.unitTimeline.delayMs + this.unitTimeline.tickMs * 2;
        const me = info.players[info.you];
        const closed = v.you.veils.filter((g) => info.players[g.owner].team !== me.team);
        pr.snapshot(commanderState(cm, me.faction, v.tick, this.ack, now, v.you.abilities.boost, closed, info.coreRadius * SUB_PER_TILE), now);
      } else pr.clearBase();
    }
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
      // Whoever goes once it's over has only left the results.
      if (e.t !== 'presence' || v.phase !== 'ended') this.applyEventToState(e, now);
    }
    const summed = !this.summary && !!v.you.summary;
    if (summed) this.summary = v.you.summary;
    const endedNow = v.phase === 'ended' && this.view?.phase !== 'ended';
    this.prevView = this.view;
    this.prevViewTime = this.viewTime;
    this.view = v;
    this.viewTime = now;
    for (const fn of this.viewFns.slice()) fn(v);
    if (endedNow || summed || turned || this.prevView === null) this.notifyUi();
  }

  /**
   * Whose view a new snapshot is (§13.10): yours while you play, then that of whoever you watch, live or some time back.
   * Returns true when that changed: positions start over there, and nothing of the last view stays open.
   */
  private takeSeat(v: ViewSnapshot): boolean {
    const st = this.state;
    const was = this.view;
    const spec = v.you.spectate ?? null;
    const before = was?.you.spectate ?? null;
    if (!spec && !before) return false;
    const pid = v.you.pid;
    if (spec && !st.spectate) st.spectate = { pick: -1 };
    const sp = st.spectate;
    if (!spec) st.spectate = null;
    // What you asked for is here, or no longer to be had.
    else if (sp && sp.pick >= 0 && (sp.pick === pid || !spec.options.some((o) => o.player === sp.pick))) sp.pick = -1;
    const moved = pid !== this.pov || (spec?.behind ?? 0) !== (before?.behind ?? 0) || (was !== null && v.tick < was.tick);
    this.pov = pid;
    if (moved) {
      this.unitTimeline.clear();
      this.projectileTimeline.clear();
      this.predictor?.reset();
    }
    const turned = moved || !spec !== !before;
    if (turned) putAway(st);
    return turned;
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
    if (s.net && this.predictor && s.net.rtt > 0) this.predictor.rtt = s.net.rtt;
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
        // The sim tells the player who fell; those who watched them hear it here (§13.10).
        if (e.player === this.me && this.me !== this.self) {
          st.banners.push({ text: this.player(e.player)?.name ?? `P${e.player + 1}`, sub: `ELIMINATED #${e.placement} OF ${this.info?.players.length ?? 0}`, time: now, until: now + BANNER_MS });
        }
        break;
      case 'medal':
        if (e.player === this.me) st.medals.push({ player: e.player, id: e.id, since: -1 });
        else {
          st.killFeed.push({ killer: -1, victim: e.player, what: e.id, big: true, medal: true, time: now });
          if (st.killFeed.length > KILL_FEED_MAX) st.killFeed.shift();
        }
        break;
      case 'vote':
        st.killFeed.push({ killer: -1, victim: -1, what: 'vote', big: true, vote: { zone: e.zone, votes: e.votes }, time: now });
        if (st.killFeed.length > KILL_FEED_MAX) st.killFeed.shift();
        break;
      case 'chat':
        st.chat.push({ from: e.from, text: e.text, team: e.team, time: now });
        if (st.chat.length > CHAT_MAX) st.chat.shift();
        break;
      case 'presence':
        // §22.4: everyone sees who lost their link (and who is back, on Caretaker or Abandoned).
        if (e.player === this.self) break;
        st.killFeed.push({ killer: -1, victim: e.player, what: 'presence', big: e.state === 'abandoned', presence: e.state, time: now });
        if (st.killFeed.length > KILL_FEED_MAX) st.killFeed.shift();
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
