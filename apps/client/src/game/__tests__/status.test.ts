// Ongoing states (D-CLIENT-33): the pure rules (game/status.ts) on plain view data, then H's jump targets on the input
// fixture (real GameClient + GameController, fake transport).
import '@fallpoint/shared';
import { EXILE, RELAUNCH, TICK_RATE, defaultSettings } from '@fallpoint/shared';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE, SF, UF, type GhostView, type MatchInfo, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { setup as inputSetup } from '../../input/__tests__/helpers';
import type { Intent } from '../intents';
import { EXILE_URGENT_SEC, commanderPos, exileSites, exileTarget, landingSpotOf, nearestSite, statusRows, type StatusWorld } from '../status';

const N = 64;
const TILE = 16;
const T0 = 20_000;

function struct(id: number, def: string, tx: number, ty: number, w: number, h: number): StructureView {
  return { id, owner: -1, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 500, maxHp: 500, flags: SF.NEUTRAL, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 0, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest' };
}

const SITES = [
  { type: 'derelict_core', tx: 40, ty: 8, w: 4, h: 4 },
  { type: 'relic_site', tx: 30, ty: 30, w: 3, h: 3 },
  { type: 'derelict_core', tx: 8, ty: 50, w: 4, h: 4 },
];

interface Opts {
  you?: Partial<PrivateState>;
  structures?: StructureView[];
  ghosts?: Partial<GhostView>[];
  phase?: ViewSnapshot['phase'];
  /** Commander's tile (null: none). */
  at?: [number, number] | null;
  sites?: { type: string; tx: number; ty: number; w: number; h: number }[];
}

/** A 64×64 map with two Derelict Core sites, all shroud; your commander over tile (10, 10). */
function world(o: Opts = {}): StatusWorld & { view: ViewSnapshot; info: MatchInfo; fog: Uint8Array } {
  const n = N * N;
  const at = o.at === undefined ? ([10, 10] as const) : o.at;
  const cm = at && ({ id: 1, owner: 0, def: 'commander_t1', x: (at[0] * TILE + 8) * 256, y: (at[1] * TILE + 8) * 256, flags: UF.COMMANDER | UF.OWN } as unknown as UnitView);
  const fog = new Uint8Array(n).fill(FOG_SHROUD);
  const structures = o.structures ?? [];
  const view = {
    tick: T0, phase: o.phase ?? 'live', matchSec: 1000, units: cm ? [cm] : [], structures, ghosts: (o.ghosts ?? []) as GhostView[], fog,
    you: { pid: 0, commanderId: cm ? 1 : 0, coreId: 0, relaunch: null, exile: null, salvage: null, channel: null, ...o.you },
  } as unknown as ViewSnapshot;
  return {
    info: { you: 0, players: [{ id: 0, faction: 'plunder' }], mapW: N, mapH: N, settings: defaultSettings(), sites: o.sites ?? SITES } as unknown as MatchInfo,
    view,
    fog,
    units: new Map(cm ? [[1, cm]] : []),
    structures: new Map(structures.map((s) => [s.id, s])),
  };
}

const exile = (sec: number, channel = -1) => ({ exile: { untilTick: T0 + sec * TICK_RATE, channel } }) as Partial<PrivateState>;

describe('Derelict Core sites (§13.5)', () => {
  it('takes every derelict_core site of the map while its spot was never seen', () => {
    const w = world();
    expect(exileSites(w.view, w.info).map((s) => [s.tx, s.ty, s.seen])).toEqual([
      [40, 8, false],
      [8, 50, false],
    ]);
    expect(exileSites(w.view, w.info)[0]).toMatchObject({ w: 4, h: 4, x: 42 * TILE, y: 10 * TILE });
  });

  it('keeps a site you see or remember, and drops a spot you have seen without its Derelict Core', () => {
    const w = world({ structures: [struct(70, 'derelict_core', 40, 8, 4, 4)] });
    w.fog.fill(FOG_VISIBLE);
    expect(exileSites(w.view, w.info).map((s) => [s.tx, s.seen])).toEqual([[40, true]]); // the other one is gone
    const g = world({ ghosts: [{ id: 71, def: 'derelict_core', tx: 8, ty: 50, w: 4, h: 4 }] });
    g.fog.fill(FOG_EXPLORED);
    expect(exileSites(g.view, g.info).map((s) => [s.tx, s.seen])).toEqual([[8, true]]);
    // Something else on the spot (a rebooted Core) is not a site.
    const r = world({ structures: [struct(72, 'core', 40, 8, 4, 4)] });
    r.fog.fill(FOG_VISIBLE);
    expect(exileSites(r.view, r.info)).toEqual([]);
  });

  it('reuses the list it is given', () => {
    const w = world();
    const out = exileSites(w.view, w.info);
    expect(exileSites(w.view, w.info, out)).toBe(out);
    expect(out).toHaveLength(2);
  });

  it('finds the nearest site to a point', () => {
    const w = world();
    const s = exileSites(w.view, w.info);
    expect(nearestSite(s, 60 * TILE, 0)?.tx).toBe(40);
    expect(nearestSite(s, 0, 60 * TILE)?.tx).toBe(8);
    expect(nearestSite([], 0, 0)).toBeNull();
  });

  it('targets the open site nearest your commander, only while you are an Exile', () => {
    expect(exileTarget(world())).toBeNull();
    const t = exileTarget(world({ you: exile(60) }))!;
    expect(t.site.tx).toBe(40); // 31.5 tiles east beats 41.5 south
    expect(t.tiles).toBe(Math.round(Math.hypot(42 - 10.5, 10 - 10.5)));
    expect(exileTarget(world({ you: exile(60), at: [10, 48] }))!.site.tx).toBe(8);
    expect(exileTarget(world({ you: exile(60), at: null }))).toBeNull();
    expect(exileTarget(world({ you: exile(60), sites: [] }))).toBeNull();
  });

  it("reads the commander's position in world px", () => {
    expect(commanderPos(world())).toEqual({ x: 168, y: 168 });
    expect(commanderPos(world({ at: null }))).toBeNull();
  });
});

describe('landing spot', () => {
  it('is the centre of the Core-sized footprint a Relaunch comes down on', () => {
    expect(landingSpotOf(world().view)).toBeNull();
    const w = world({ you: { relaunch: { stage: 'prep', untilTick: T0 + 40, ticks: 400, tx: 30, ty: 20 } } });
    expect(landingSpotOf(w.view)).toEqual({ tx: 30, ty: 20, x: 32 * TILE, y: 22 * TILE });
  });
});

describe('status rows', () => {
  it('shows nothing without a state, before the match and after it', () => {
    expect(statusRows(world())).toEqual([]);
    expect(statusRows({ view: null, info: null, units: new Map(), structures: new Map() })).toEqual([]);
    for (const phase of ['drop', 'landing', 'ended'] as ViewSnapshot['phase'][]) expect(statusRows(world({ phase, you: exile(60) }))).toEqual([]);
    expect(statusRows(world({ phase: 'grace', you: exile(60) }))).toHaveLength(1);
  });

  it('Exile: the clock drains toward the nearest Derelict Core, and the last seconds are urgent', () => {
    const [r] = statusRows(world({ you: exile(EXILE.durationSec / 2) }));
    expect(r).toMatchObject({ kind: 'exile', title: 'EXILE', value: '0:45', tone: 'bad', barTone: 'bad', urgent: false, bar: 0.5 });
    expect(r.sub).toBe('REACH A DERELICT CORE: 32 TILES');
    expect(r.brief).toBe('DERELICT CORE: 32 TILES');
    expect(r.look).toEqual({ x: 42 * TILE, y: 10 * TILE });
    expect(statusRows(world({ you: exile(EXILE_URGENT_SEC + 1) }))[0].urgent).toBe(false);
    expect(statusRows(world({ you: exile(EXILE_URGENT_SEC) }))[0].urgent).toBe(true);
  });

  it('Exile: rebooting shows the channel, with a warning that damage resets it', () => {
    const [r] = statusRows(world({ you: exile(30, 456) }));
    expect(r).toMatchObject({ value: '0:30', sub: 'REBOOTING 45%: DAMAGE RESETS IT', brief: 'REBOOTING: 45%', bar: 0.456, barTone: 'good', tone: 'bad' });
  });

  it('Exile: says when every Derelict Core is gone; a dead commander has no distance', () => {
    const w = world({ you: exile(60) });
    w.fog.fill(FOG_VISIBLE);
    expect(statusRows(w)[0]).toMatchObject({ sub: 'NO DERELICT CORE LEFT', brief: 'NO DERELICT CORE LEFT', look: null });
    expect(statusRows(world({ you: exile(60), at: null }))[0]).toMatchObject({ sub: 'REACH A DERELICT CORE', look: null });
  });

  it('Core Relaunch: the prep warns, the flight informs; both count down their own stage', () => {
    const at = { tx: 30, ty: 20 };
    const spot = { x: 32 * TILE, y: 22 * TILE };
    const [p] = statusRows(world({ you: { relaunch: { stage: 'prep', untilTick: T0 + 15 * TICK_RATE, ticks: RELAUNCH.prepSec * TICK_RATE, ...at } } }));
    expect(p).toMatchObject({ kind: 'relaunch', title: 'CORE RELAUNCH', value: '0:15', bar: 0.25, tone: 'warn', sub: 'PRODUCTION HALTED, CORE EXPOSED', look: spot });
    const [f] = statusRows(world({ you: { relaunch: { stage: 'flight', untilTick: T0 + 4 * TICK_RATE, ticks: RELAUNCH.flightSec * TICK_RATE, ...at } } }));
    expect(f).toMatchObject({ title: 'CORE IN FLIGHT', value: '0:04', tone: 'info', sub: 'LANDING ON THE MARKED SPOT', look: spot });
    expect(f.bar).toBeCloseTo(0.6);
    // Emergency Thrusters: a 5 s prep starts with an empty bar too.
    const [e] = statusRows(world({ you: { relaunch: { stage: 'prep', untilTick: T0 + 100, ticks: 100, ...at } } }));
    expect(e).toMatchObject({ value: '0:05', bar: 0 });
  });

  it('salvage: the share done, and what the derelict is', () => {
    const core = struct(70, 'derelict_core', 40, 8, 4, 4);
    const [a] = statusRows(world({ structures: [core], you: { salvage: { id: 70, progress: 456 } } }));
    expect(a).toMatchObject({ kind: 'salvage', title: 'SALVAGING', value: '45%', bar: 0.456, sub: 'DERELICT CORE: STEEL, CIRCUITS', brief: 'DERELICT CORE', look: { x: 42 * TILE, y: 10 * TILE } });
    const [b] = statusRows(world({ structures: [struct(71, 'barracks', 20, 20, 2, 3)], you: { salvage: { id: 71, progress: 0 } } }));
    expect(b.sub).toBe('DERELICT BARRACKS');
    // Out of sight for a tick: no name and nowhere to look, still the progress.
    expect(statusRows(world({ you: { salvage: { id: 99, progress: 500 } } }))[0]).toMatchObject({ value: '50%', sub: 'DERELICT', look: null });
  });

  it('a theft: the share done, and what your ship has to stay close to (§15.1)', () => {
    const channel = (id: number, progress: number, ability = 'smash_and_grab') => ({ you: { channel: { ability, id, progress } } });
    const a = world({ structures: [struct(70, 'black_market', 20, 10, 2, 2)], ...channel(70, 456) });
    expect(statusRows(a)[0]).toMatchObject({ kind: 'channel', title: 'SMASH & GRAB', value: '45%', bar: 0.456, sub: 'BLACK MARKET: STAY CLOSE', brief: 'STAY CLOSE', look: { x: 21 * TILE, y: 11 * TILE } });
    // A Harvester may drive on: the place to look at goes with it.
    const b = world(channel(80, 999));
    (b.units as Map<number, UnitView>).set(80, { id: 80, owner: 1, def: 'harvester', x: 300 * 256, y: 200 * 256 } as UnitView);
    expect(statusRows(b)[0]).toMatchObject({ value: '99%', sub: 'HARVESTER: STAY CLOSE', look: { x: 300, y: 200 } });
    // Out of sight for a tick; and an ability that isn't your faction's signature.
    expect(statusRows(world(channel(99, 500)))[0]).toMatchObject({ value: '50%', sub: 'STAY CLOSE', look: null });
    expect(statusRows(world(channel(99, 500, 'long_hack')))[0].title).toBe('LONG HACK');
  });

  it('stacks them in order: Exile, Relaunch, salvage, theft', () => {
    const w = world({
      you: { ...exile(60), relaunch: { stage: 'prep', untilTick: T0 + 40, ticks: 400, tx: 1, ty: 1 }, salvage: { id: 1, progress: 1 }, channel: { ability: 'smash_and_grab', id: 1, progress: 1 } },
    });
    const out = statusRows(w);
    expect(out.map((r) => r.kind)).toEqual(['exile', 'relaunch', 'salvage', 'channel']);
    expect(statusRows(w, out)).toBe(out);
    expect(out).toHaveLength(4);
  });
});

describe('H (JumpCore) follows your base', () => {
  /** Where the camera ends up after an intent, with that state of yours. */
  const camera = (intent: Intent, you: Partial<PrivateState> = {}, sites = SITES) => {
    const f = inputSetup({ controller: true });
    const v = f.client.view!;
    v.you = { ...v.you, ...you };
    v.fog!.fill(FOG_SHROUD);
    (f.client.info as { sites: unknown }).sites = sites;
    f.client.intents.emit(intent);
    return { x: f.st.camera.x, y: f.st.camera.y };
  };
  const jump = (you?: Partial<PrivateState>, sites?: typeof SITES) => camera({ t: 'JumpCore' }, you, sites);
  const over = (tx: number, ty: number) => camera({ t: 'PanTo', x: tx * TILE, y: ty * TILE });

  it('goes to your Core, and in flight to where it comes down', () => {
    expect(jump()).toEqual(over(6, 6));
    const spot = { tx: 38, ty: 38 };
    expect(jump({ relaunch: { stage: 'prep', untilTick: 999, ticks: 400, ...spot } })).toEqual(over(6, 6)); // still on the ground
    expect(jump({ relaunch: { stage: 'flight', untilTick: 999, ticks: 200, ...spot } })).toEqual(over(40, 40));
    expect(over(40, 40)).not.toEqual(over(6, 6));
  });

  it('goes to the nearest Derelict Core while you are an Exile, and to your old Core with none left', () => {
    const ex = { exile: { untilTick: 9999, channel: -1 } };
    expect(jump(ex)).toEqual(over(42, 10));
    expect(over(42, 10)).not.toEqual(over(6, 6));
    expect(jump(ex, [])).toEqual(over(6, 6));
  });
});
