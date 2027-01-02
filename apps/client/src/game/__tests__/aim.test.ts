// Aim mode (D-CLIENT-29): the pure target rules (game/aim.ts) on plain view data, then the controller's relic /
// Sweep / Relaunch flows on the input fixture (real GameClient + GameController, fake transport).
import '@fallpoint/shared';
import { CONTRABAND, RELAUNCH, RELIC_EFFECTS, T, TICK_RATE, UPGRADES, contrabandDef, defaultSettings, factionDef, unitDef, type Command } from '@fallpoint/shared';
import { registerFaction } from '@fallpoint/shared/data/registry';
import { U } from '@fallpoint/shared/data/units';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE, SF, UF, type GhostView, type MatchInfo, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { setup as inputSetup } from '../../input/__tests__/helpers';
import type { Intent } from '../intents';
import { setSelection } from '../state';
import {
  DENIED_FLASH_MS,
  LANDING_SNAP,
  aimBlocked,
  aimCheck,
  aimEffect,
  aimFootprint,
  aimRadius,
  aimState,
  aimStatus,
  aimTitle,
  deniedFlash,
  knownEnemyCores,
  landingReason,
  landingSpot,
  relaunchBlockedView,
  relaunchLandsIn,
  scramblerTargets,
  signatureMark,
  sweepBlocked,
  type AimTarget,
  type AimWorld,
} from '../aim';

const N = 64;
const TILE = 16;
/** Your ship's id. */
const SHIP = 1;

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, o: Partial<StructureView> = {}): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 500, maxHp: 500, flags: owner === 0 ? SF.OWN : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest', ...o };
}

function ghost(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number): GhostView {
  return { id, owner, def, tx, ty, w, h, hp: 1, maxHp: 1, state: 'active', seenTick: 1, stale: false };
}

/** A unit in the middle of a tile; ids from 100 on. */
function unit(id: number, owner: number, def: string, tx: number, ty: number, flags = 0): UnitView {
  return { id, owner, def, x: px(tx) * 256, y: px(ty) * 256, hp: 100, maxHp: 100, flags } as UnitView;
}

interface WorldOpts {
  you?: Partial<PrivateState>;
  units?: UnitView[];
  structures?: StructureView[];
  ghosts?: GhostView[];
  fog?: number;
  phase?: ViewSnapshot['phase'];
  matchSec?: number;
  tick?: number;
  faction?: string;
  /** Player 2 is your ally (team 0). */
  ally?: boolean;
  alive?: boolean[];
}

/** A 64×64 grass map: you (player 0) with a Core at (4, 4), an enemy (1) and a third player (2). */
function world(o: WorldOpts = {}): AimWorld & { info: MatchInfo; view: ViewSnapshot; fog: Uint8Array } {
  const n = N * N;
  const info = {
    version: 1, mapId: 't', mapName: 'T', seed: 1, settings: defaultSettings(),
    players: [
      { id: 0, name: 'Me', faction: o.faction ?? 'plunder', team: 0, color: 0, isBot: false },
      { id: 1, name: 'Foe', faction: 'bulwark', team: 1, color: 1, isBot: true },
      { id: 2, name: 'Third', faction: 'bulwark', team: o.ally ? 0 : 2, color: 2, isBot: true },
    ],
    you: 0, team: 0, mapW: N, mapH: N,
    terrain: new Uint8Array(n), elevation: new Uint8Array(n), ore: new Uint8Array(n), oreAmount: new Uint8Array(n), coreRadius: 18, sites: [], tick: 0,
  } as MatchInfo;
  const alive = o.alive ?? [true, true, true];
  const you = {
    pid: 0, alive: alive[0], coreId: 50, cash: 10_000_000, materials: { steel: 1_000_000 }, upgrades: [], relics: [], pings: [], sweepReadyTick: 0,
    relaunch: null, relaunchReadyTick: 0, relaunchFree: false, exile: null, commanderId: SHIP, commanderRespawnTick: -1, abilities: { signature: 0, flare: 0 }, abilityReady: {}, contraband: [], ...o.you,
  } as unknown as PrivateState;
  const view = {
    tick: o.tick ?? 20_000, phase: o.phase ?? 'live', matchSec: o.matchSec ?? 1000, touchdownTick: 0, graceEndTick: 0, night: false, winnerTeam: -1, exposure: false,
    players: alive.map((a, id) => ({ id, alive: a, placement: 0, connected: true, wanted: false })),
    units: o.units ?? [], structures: o.structures ?? [struct(50, 0, 'core', 4, 4, 4, 4)], ghosts: o.ghosts ?? [], projectiles: [], pickups: [],
    fogVersion: 1, fog: null, tilePatches: null, events: [], you,
  } as unknown as ViewSnapshot;
  const fog = new Uint8Array(n).fill(o.fog ?? FOG_VISIBLE);
  return {
    info,
    view,
    fog,
    me: 0,
    relation: (owner) => (owner < 0 ? 'neutral' : owner === 0 ? 'own' : info.players[owner].team === 0 ? 'ally' : 'enemy'),
    now: () => 0,
    interpolatedPos: (id) => {
      const u = view.units.find((x) => x.id === id);
      return u ? { x: u.x / 256, y: u.y / 256 } : null;
    },
    commander: () => view.units.find((u) => u.id === SHIP),
  };
}

const relic = (id: string, slot: 0 | 1 = 0): AimTarget => ({ kind: 'relic', slot, relic: id });
const SWEEP: AimTarget = { kind: 'sweep', slot: 0, relic: '' };
const RELAUNCH_T: AimTarget = { kind: 'relaunch', slot: 0, relic: '' };
const px = (t: number) => t * TILE + 8;
/** A Relaunch under way with `sec` seconds left of its stage (world() starts at tick 20,000). */
const under = (stage: 'prep' | 'flight', sec: number) => ({
  relaunch: { stage, untilTick: 20_000 + sec * TICK_RATE, ticks: (stage === 'prep' ? RELAUNCH.prepSec : RELAUNCH.flightSec) * TICK_RATE, tx: 30, ty: 30 },
});

describe('aim shapes and words', () => {
  it('lands a Core for Relaunch and Emergency Thrusters, else hits a point with the power radius', () => {
    expect(aimFootprint(RELAUNCH_T)).toBe(true);
    expect(aimFootprint(relic('emergency_thrusters'))).toBe(true);
    expect(aimFootprint(relic('orbital_strike'))).toBe(false);
    expect(aimRadius(SWEEP)).toBe(UPGRADES.sweep.radius);
    expect(aimRadius(relic('orbital_strike'))).toBe(RELIC_EFFECTS.orbitalStrike.radius);
    expect(aimRadius(relic('cloak_field'))).toBe(RELIC_EFFECTS.cloakField.radius);
    expect(aimRadius(RELAUNCH_T)).toBe(0);
    expect(aimTitle(relic('orbital_strike'))).toBe('ORBITAL STRIKE BEACON');
    expect(aimTitle(SWEEP)).toBe('SWEEP');
    expect(aimTitle(RELAUNCH_T)).toBe('CORE RELAUNCH');
    expect(aimTitle(RELAUNCH_T, true)).toBe('MOVE THE LANDING');
  });

  it('says why not in red, what a valid pick does in green, and what to pick with nothing under the reticle', () => {
    const w = world();
    const a = aimState(relic('orbital_strike'));
    aimCheck(w, a, NaN, NaN, a.preview);
    expect(aimStatus(a)).toEqual({ text: 'PICK A SPOT YOU CAN SEE', tone: 'text' });
    w.fog.fill(FOG_EXPLORED);
    aimCheck(w, a, px(30), px(30), a.preview);
    expect(aimStatus(a)).toEqual({ text: 'NEEDS VISION', tone: 'bad' });
    w.fog.fill(FOG_VISIBLE);
    aimCheck(w, a, px(30), px(30), a.preview);
    expect(aimStatus(a)).toEqual({ text: `${RELIC_EFFECTS.orbitalStrike.damage} DAMAGE IN RADIUS 3`, tone: 'good' });
    const r = aimState(RELAUNCH_T);
    aimCheck(w, r, px(40), px(40), r.preview);
    expect(aimStatus(r).text).toBe(`LANDS IN ${RELAUNCH.prepSec + RELAUNCH.flightSec}S, $${RELAUNCH.cost.cash} + ${RELAUNCH.cost.materials.steel} STEEL`);
    expect(aimStatus(r, world({ you: { relaunchFree: true } }).view).text).toBe(`LANDS IN ${RELAUNCH.prepSec + RELAUNCH.flightSec}S, FREE`);
    // One under way: the spot is where it lands now, in what is left of the prep plus the flight, at no cost.
    expect(aimStatus(r, world({ you: under('prep', 12) }).view)).toEqual({ text: 'LANDS HERE IN 0:22', tone: 'good' });
    expect(aimStatus(r, world({ you: under('flight', 3) }).view).text).toBe('LANDS HERE IN 0:03');
    expect([relaunchLandsIn(world().view), relaunchLandsIn(world({ you: under('flight', 0) }).view)]).toEqual([-1, 0]);
    expect(aimEffect({ kind: 'relic', relic: 'cloak_field', preview: { ...r.preview, hits: [1] } })).toMatch(/^HIDES 1 STRUCTURE FOR/);
    // Blocked wins over everything.
    const s = aimState(SWEEP);
    aimCheck(w, s, px(30), px(30), s.preview);
    expect(aimStatus(s)).toEqual({ text: 'RESEARCH SWEEP AT A COMMS ARRAY', tone: 'bad' });
  });

  it('a refused fire blinks for DENIED_FLASH_MS', () => {
    expect(deniedFlash({ denied: 0 }, 10)).toBe(false);
    expect(deniedFlash({ denied: 1000 }, 1000)).toBe(true);
    expect(deniedFlash({ denied: 1000 }, 1080)).toBe(false); // the off beat
    expect(deniedFlash({ denied: 1000 }, 1160)).toBe(true);
    expect(deniedFlash({ denied: 1000 }, 1000 + DENIED_FLASH_MS)).toBe(false);
  });
});

describe('point targets (§13.3, §9.2)', () => {
  it('Orbital Strike needs a tile you can see now', () => {
    const w = world();
    w.fog[30 * N + 30] = FOG_EXPLORED;
    w.fog[31 * N + 30] = FOG_SHROUD;
    expect(aimCheck(w, relic('orbital_strike'), px(20), px(20)).ok).toBe(true);
    expect(aimCheck(w, relic('orbital_strike'), px(30), px(30)).reason).toBe('NEEDS VISION');
    expect(aimCheck(w, relic('orbital_strike'), px(30), px(31)).reason).toBe('NEEDS VISION');
    expect(aimCheck(w, relic('orbital_strike'), -5, px(3)).reason).toBe('OFF THE MAP');
  });

  it('Cloak Field needs own structures within 10 tiles and lists them', () => {
    const w = world({ structures: [struct(50, 0, 'core', 4, 4, 4, 4), struct(51, 0, 'barracks', 20, 4, 2, 3), struct(52, 0, 'barracks', 40, 4, 2, 3, { state: 'plan' }), struct(60, 1, 'barracks', 22, 8, 2, 3)] });
    const p = aimCheck(w, relic('cloak_field'), px(14), px(6));
    expect(p.ok).toBe(true);
    expect([...p.hits].sort()).toEqual([50, 51]); // the Core's centre (6, 6) and the barracks' (21, 5.5); not plans or enemies
    const far = aimCheck(w, relic('cloak_field'), px(40), px(40));
    expect(far.reason).toBe('NO STRUCTURES OF YOURS IN RANGE');
    expect(far.hits).toEqual([]);
  });

  it('Gold Seeder needs explored, open, ore-free ground without a structure on it', () => {
    const w = world({ structures: [struct(50, 0, 'core', 4, 4, 4, 4)] });
    w.fog[20 * N + 20] = FOG_SHROUD;
    w.info.terrain[21 * N + 20] = T.ShallowWater;
    w.info.ore[22 * N + 20] = 1;
    expect(aimCheck(w, relic('gold_seeder'), px(20), px(20)).reason).toBe('UNEXPLORED');
    expect(aimCheck(w, relic('gold_seeder'), px(20), px(21)).reason).toBe('NEEDS OPEN GROUND');
    expect(aimCheck(w, relic('gold_seeder'), px(20), px(22)).reason).toBe('ORE IS ALREADY HERE');
    expect(aimCheck(w, relic('gold_seeder'), px(5), px(5)).reason).toBe('BLOCKED');
    expect(aimCheck(w, relic('gold_seeder'), px(20), px(23)).ok).toBe(true);
    // Explored (not visible) is enough.
    w.fog.fill(FOG_EXPLORED);
    expect(aimCheck(w, relic('gold_seeder'), px(20), px(23)).ok).toBe(true);
  });

  it('Sweep needs the research, a working Comms Array, the cooldown and an explored spot', () => {
    const comms = (o: Partial<StructureView> = {}) => struct(70, 0, 'comms_array', 10, 10, 2, 2, o);
    expect(sweepBlocked(world().view, 0)).toBe('RESEARCH SWEEP AT A COMMS ARRAY');
    expect(sweepBlocked(world({ you: { upgrades: ['sweep'] } }).view, 0)).toBe('NEEDS A POWERED COMMS ARRAY');
    expect(sweepBlocked(world({ you: { upgrades: ['sweep'] }, structures: [comms({ flags: SF.OWN | SF.OFF })] }).view, 0)).toBe('NEEDS A POWERED COMMS ARRAY');
    expect(sweepBlocked(world({ you: { upgrades: ['sweep'] }, structures: [comms({ satisfaction: 0 })] }).view, 0)).toBe('NEEDS A POWERED COMMS ARRAY');
    expect(sweepBlocked(world({ you: { upgrades: ['sweep'] }, structures: [comms({ state: 'building' })] }).view, 0)).toBe('NEEDS A POWERED COMMS ARRAY');
    expect(sweepBlocked(world({ you: { upgrades: ['sweep'], sweepReadyTick: 20_000 + 30 * TICK_RATE }, structures: [comms()] }).view, 0)).toBe('READY IN 0:30');
    const w = world({ you: { upgrades: ['sweep'] }, structures: [comms()] });
    expect(sweepBlocked(w.view, 0)).toBe('');
    w.fog[30 * N + 30] = FOG_SHROUD;
    expect(aimCheck(w, SWEEP, px(30), px(30)).reason).toBe('UNEXPLORED');
    w.fog[30 * N + 30] = FOG_EXPLORED;
    expect(aimCheck(w, SWEEP, px(30), px(30)).ok).toBe(true);
    expect(aimBlocked(world({ alive: [false, true, true] }), relic('orbital_strike'))).toBe('ELIMINATED');
  });
});

describe('Core Relaunch (§13.8)', () => {
  it('mirrors the sim: Core, weapons free, one at a time, the Caravan, the clock, the cooldown, then the cost', () => {
    const v = (o: WorldOpts) => world(o);
    expect(relaunchBlockedView(v({ you: { exile: { untilTick: 1, channel: 0 } } }).view, null)).toBe('NO CORE');
    expect(relaunchBlockedView(v({ phase: 'grace' }).view, null)).toBe('WEAPONS FREE FIRST');
    expect(relaunchBlockedView(v({ structures: [] }).view, null)).toBe('NO CORE');
    const caravan = v({ faction: 'iron_caravan' });
    expect(relaunchBlockedView(caravan.view, caravan.info)).toBe('THE CARAVAN DRIVES INSTEAD');
    expect(relaunchBlockedView(v({ matchSec: RELAUNCH.availableSec - 1 }).view, null)).toBe('AVAILABLE FROM 10:00');
    expect(relaunchBlockedView(v({ you: { relaunchReadyTick: 20_000 + 61 * TICK_RATE } }).view, null)).toBe('COOLING DOWN 1:01');
    expect(relaunchBlockedView(v({ you: { cash: RELAUNCH.cost.cash * 1000 - 1 } }).view, null)).toBe('INSUFFICIENT FUNDS');
    expect(relaunchBlockedView(v({ you: { materials: { steel: 0 } as PrivateState['materials'] } }).view, null)).toBe('INSUFFICIENT MATERIALS');
    expect(relaunchBlockedView(v({ you: { cash: 0, materials: {} as PrivateState['materials'], relaunchFree: true } }).view, null)).toBe('');
    // Emergency Thrusters skip the clock, the cooldown and the cost, not the rest.
    const early = v({ matchSec: 10, you: { cash: 0, relaunchReadyTick: 1e9 } });
    expect(relaunchBlockedView(early.view, early.info, true)).toBe('');
    expect(aimBlocked(early, relic('emergency_thrusters'))).toBe('');
    expect(aimBlocked(early, RELAUNCH_T)).toBe('AVAILABLE FROM 10:00');
  });

  it('under way, the same command moves the landing for free; Emergency Thrusters can\'t start a second one (D-BR-16)', () => {
    const packed = [struct(50, 0, 'core', 4, 4, 4, 4, { state: 'packed' })];
    for (const w of [world({ you: { ...under('prep', 5), cash: 0 } }), world({ you: { ...under('flight', 5), cash: 0 }, structures: packed })]) {
      expect(aimBlocked(w, RELAUNCH_T)).toBe('');
      expect(aimCheck(w, RELAUNCH_T, px(40), px(40)).ok).toBe(true);
      expect(aimBlocked(w, relic('emergency_thrusters'))).toBe('ALREADY RELAUNCHING');
    }
    // The pod is on its way down (its last 2.5 s): too late.
    expect(aimBlocked(world({ you: under('flight', 2) }), RELAUNCH_T)).toBe('ALREADY COMING DOWN');
    // The match ended mid-air: nothing to move any more.
    expect(aimBlocked(world({ you: under('flight', 5), phase: 'ended' }), RELAUNCH_T)).not.toBe('');
  });

  it('lands on explored, landable, open ground 30+ tiles from known enemy Cores', () => {
    const w = world({ structures: [struct(50, 0, 'core', 4, 4, 4, 4), struct(60, 1, 'core', 50, 50, 4, 4)], ghosts: [ghost(61, 2, 'core', 50, 4, 4, 4)] });
    expect(landingReason(w, -1, 10)).toBe('OFF THE MAP');
    expect(landingReason(w, 61, 10)).toBe('OFF THE MAP');
    expect(landingReason(w, 20, 20)).toBe('');
    w.fog[23 * N + 23] = FOG_SHROUD;
    expect(landingReason(w, 20, 20)).toBe('UNEXPLORED');
    w.info.terrain[25 * N + 25] = T.Cliff;
    expect(landingReason(w, 24, 24)).toBe("CAN'T LAND HERE");
    expect(landingReason(w, 3, 3)).toBe('BLOCKED'); // overlaps your Core
    // Enemy Cores you see or remember (a ghost) keep landings 30 tiles from their centres; allies' don't.
    expect(knownEnemyCores(w)).toEqual([
      { x: 52 * TILE, y: 52 * TILE },
      { x: 52 * TILE, y: 6 * TILE },
    ]);
    expect(landingReason(w, 30, 30)).toBe('TOO CLOSE TO AN ENEMY CORE'); // centre (32, 32): 20√2 ≈ 28.3 tiles
    expect(landingReason(w, 20, 30)).toBe(''); // centre (22, 32): 36.1 and 39.7 tiles away
    const ally = world({ ally: true, ghosts: [ghost(61, 2, 'core', 50, 4, 4, 4)] });
    expect(knownEnemyCores(ally)).toEqual([]);
    // Packed wagons and plans don't block.
    const packed = world({ structures: [struct(50, 0, 'core', 4, 4, 4, 4), struct(80, 0, 'barracks', 20, 20, 2, 2, { state: 'packed' }), struct(81, 0, 'barracks', 22, 22, 2, 2, { state: 'plan' })] });
    expect(landingReason(packed, 20, 20)).toBe('');
  });

  it(`snaps a pick to the nearest valid spot within ${LANDING_SNAP} tiles and reports the Core's centre`, () => {
    const w = world();
    // A cliff column at x = 22: a Core centred on (21, 20) would cover it; one tile west is clear.
    for (let y = 0; y < N; y++) w.info.terrain[y * N + 22] = T.Cliff;
    expect(landingSpot(w, 21, 20)).toEqual({ tx: 18, ty: 18, reason: '' });
    const p = aimCheck(w, RELAUNCH_T, 21 * TILE + 3, 20 * TILE - 2);
    expect(p).toMatchObject({ ok: true, tx: 18, ty: 18, x: 20 * TILE, y: 20 * TILE });
    // Nothing valid nearby: the spot itself with its reason.
    for (let y = 0; y < N; y++) for (let x = 14; x < 30; x++) w.info.terrain[y * N + x] = T.DeepWater;
    expect(landingSpot(w, 21, 20)).toEqual({ tx: 19, ty: 18, reason: "CAN'T LAND HERE" });
    expect(aimCheck(w, RELAUNCH_T, 21 * TILE, 20 * TILE).ok).toBe(false);
  });
});

describe('abilities of units and contraband (§15.1, D-CLIENT-51)', () => {
  const ability = (def: string, units: number[] = [100]): AimTarget => ({ kind: 'ability', slot: 0, relic: '', ability: unitDef(def).abilities[0], units });
  const piece = (id: string): AimTarget => ({ kind: 'contraband', slot: 0, relic: '', ability: contrabandDef(id)! });
  const HARPOON = ability('scrapjack');
  const HEIST = ability('cutthroat');
  const GRAPPLE = ability('kraken');
  const OVERCHARGE: AimTarget = { kind: 'ship', slot: 0, relic: '', ability: factionDef('voltwrights').commander.signature };
  const ship = unit(SHIP, 0, 'commander_t1', 20, 20, UF.COMMANDER | UF.AIR);

  it('a Harpoon takes the enemy vehicle nearest to the reticle, if one is close', () => {
    const w = world({
      units: [
        unit(100, 0, 'scrapjack', 10, 10), unit(101, 0, 'battle_tank', 20, 20), // your own
        unit(102, 1, 'rifleman', 21, 20), unit(103, 1, 'gunship', 20, 21), // no vehicles
        unit(104, 1, 'harvester', 22, 20), unit(105, 1, 'gun_buggy', 24, 20),
        unit(106, -1, 'battle_tank', 30, 30), unit(107, 1, 'battle_tank', 34, 30, UF.INSIDE),
      ],
    });
    const p = aimCheck(w, HARPOON, px(20), px(20), undefined, 3 * TILE);
    expect(p).toMatchObject({ has: true, ok: true, reason: '', x: px(22), y: px(20), target: 104, hits: [104] });
    expect(aimCheck(w, HARPOON, px(24), px(21), undefined, 3 * TILE)).toMatchObject({ ok: true, target: 105 });
    // Within reach of the hand only; nobody's and carried ones never.
    for (const [x, y] of [[20, 14], [30, 30], [34, 30]]) {
      expect(aimCheck(w, HARPOON, px(x), px(y), undefined, TILE), `${x}, ${y}`).toMatchObject({ ok: false, reason: 'NO ENEMY VEHICLE HERE', x: px(x), y: px(y), target: 0, hits: [] });
    }
  });

  it('the reach is counted from the edge: a big vehicle is hit wherever you see it', () => {
    const w = world({ units: [unit(104, 1, 'titan_walker', 30, 30)] }); // 32 px across
    expect(aimCheck(w, HARPOON, px(30) + 20, px(30), undefined, 5)).toMatchObject({ ok: true, target: 104 });
    expect(aimCheck(w, HARPOON, px(30) + 22, px(30), undefined, 5)).toMatchObject({ ok: false, target: 0 });
  });

  it('of two that overlap under the reticle it is the one whose middle is nearer', () => {
    const two = [unit(104, 1, 'titan_walker', 30, 30), unit(105, 1, 'titan_walker', 31, 30)];
    for (const units of [two, [...two].reverse()]) {
      const w = world({ units });
      expect(aimCheck(w, HARPOON, px(30) + 6, px(30), undefined, 5).target).toBe(104);
      expect(aimCheck(w, HARPOON, px(30) + 10, px(30), undefined, 5).target).toBe(105);
    }
  });

  it('a Heist goes for a finished Refinery, market or Core of an enemy, one it remembers too', () => {
    const w = world({
      structures: [
        struct(50, 0, 'core', 4, 4, 4, 4), struct(60, 1, 'refinery', 20, 20, 3, 3), struct(61, 1, 'black_market', 30, 20, 2, 2), struct(62, 1, 'barracks', 40, 20, 2, 3),
        struct(63, 1, 'refinery', 20, 30, 3, 3, { state: 'building' }), struct(64, 2, 'refinery', 30, 30, 3, 3),
      ],
      ghosts: [ghost(70, 1, 'core', 40, 40, 4, 4)],
      ally: true,
    });
    const at = (tx: number, ty: number) => aimCheck(w, HEIST, px(tx), px(ty), undefined, TILE);
    expect(at(21, 21)).toMatchObject({ ok: true, target: 60, x: 21.5 * TILE, y: 21.5 * TILE });
    expect(at(19, 21)).toMatchObject({ ok: true, target: 60 }); // beside it
    expect(at(30, 20).target).toBe(61);
    expect(at(41, 41)).toMatchObject({ ok: true, target: 70, x: 42 * TILE, y: 42 * TILE });
    for (const [tx, ty] of [[5, 5], [40, 21], [21, 31], [31, 31]]) expect(at(tx, ty), `${tx}, ${ty}`).toMatchObject({ ok: false, reason: 'NO ENEMY REFINERY, EXCHANGE OR CORE HERE' });
  });

  it('of two buildings side by side it is the one under the reticle', () => {
    const w = world({ structures: [struct(60, 1, 'refinery', 20, 20, 3, 3), struct(61, 1, 'exchange', 23, 20, 2, 2)] });
    expect(aimCheck(w, HEIST, px(23), px(21), undefined, 2 * TILE).target).toBe(61);
    expect(aimCheck(w, HEIST, px(22), px(21), undefined, 2 * TILE).target).toBe(60);
  });

  it('a Grapple shows whom it would catch: the three nearest within 3 tiles that can be pulled', () => {
    const foes = [unit(110, 1, 'rifleman', 33, 30), unit(111, 1, 'battle_tank', 32, 30), unit(112, 1, 'harvester', 31, 30), unit(113, 1, 'rifleman', 30, 31)];
    const others = [unit(114, 1, 'gunship', 30, 30), unit(115, 1, 'titan_walker', 30, 30), unit(116, 0, 'rifleman', 30, 30), unit(117, 1, 'rifleman', 30, 30, UF.BURROWED), unit(118, 1, 'rifleman', 30, 30, UF.DEPLOYED), unit(119, 1, 'rifleman', 30, 30, UF.DEPLOYING)];
    const w = world({ units: [...foes, ...others] });
    expect(aimCheck(w, GRAPPLE, px(30), px(30))).toMatchObject({ ok: true, x: px(30), y: px(30), hits: [112, 113, 111] });
    expect(aimCheck(w, GRAPPLE, px(36), px(30))).toMatchObject({ ok: true, hits: [110] });
    expect(aimCheck(w, GRAPPLE, px(37), px(30))).toMatchObject({ ok: false, reason: 'NO ENEMY GROUND UNIT HERE', hits: [] });
    expect(aimCheck(w, GRAPPLE, -5, px(30))).toMatchObject({ ok: false, reason: 'OFF THE MAP' });
    expect(aimRadius(GRAPPLE)).toBe(3);
  });

  it('contraband goes as far as the ship reaches', () => {
    const w = world({ units: [ship, unit(104, 1, 'harvester', 26, 20), unit(105, 1, 'harvester', 27, 20), unit(106, 1, 'battle_tank', 20, 24, UF.MINED)] });
    const smoke = (tx: number, ty: number) => aimCheck(w, piece('smoke_bomb'), px(tx), px(ty));
    expect(smoke(32, 20)).toMatchObject({ ok: true, x: px(32), y: px(20), target: 0 });
    expect(smoke(33, 20)).toMatchObject({ ok: false, reason: 'TOO FAR FROM YOUR SHIP' });
    expect(smoke(29, 28).ok).toBe(false); // 9 and 8 tiles: 12.04
    expect(aimRadius(piece('smoke_bomb'))).toBe(4);
    const mine = (tx: number, ty: number) => aimCheck(w, piece('sticky_mine'), px(tx), px(ty), undefined, 8);
    expect(mine(26, 20)).toMatchObject({ ok: true, target: 104 });
    expect(mine(27, 20)).toMatchObject({ ok: false, reason: 'TOO FAR FROM YOUR SHIP', target: 105 });
    expect(mine(20, 24)).toMatchObject({ ok: false, reason: 'IT HAS A MINE ALREADY' });
    expect(mine(20, 20)).toMatchObject({ ok: false, reason: 'NO ENEMY VEHICLE HERE' });
  });

  it('Overcharge goes to whatever gets something done, unit or building, on your side', () => {
    const w = world({
      ally: true,
      units: [
        ship, unit(100, 0, 'battle_tank', 24, 20), unit(101, 2, 'harvester', 16, 20), // yours and your ally's
        unit(102, 1, 'battle_tank', 24, 24), unit(103, 0, 'skylifter', 16, 24), unit(104, 0, 'rifleman', 20, 24, UF.INSIDE), // an enemy's; nothing to speed up; aboard something
      ],
      structures: [
        struct(60, 0, 'barracks', 24, 14, 2, 3), struct(61, 2, 'spark', 16, 15, 1, 1),
        struct(62, 0, 'copper_wall', 20, 15, 1, 1), struct(63, 0, 'spark', 22, 15, 1, 1, { state: 'building' }), struct(64, -1, 'derrick', 28, 20, 2, 2), struct(65, 1, 'spark', 18, 15, 1, 1),
      ],
    });
    const at = (tx: number, ty: number) => aimCheck(w, OVERCHARGE, px(tx), px(ty), undefined, 4);
    for (const [id, tx, ty] of [[100, 24, 20], [101, 16, 20], [60, 24, 15], [61, 16, 15]]) expect(at(tx, ty), `${id}`).toMatchObject({ ok: true, reason: '', target: id, hits: [id] });
    for (const [tx, ty] of [[24, 24], [16, 24], [20, 24], [20, 15], [22, 15], [28, 20], [18, 15], [20, 20], [20, 28]]) {
      expect(at(tx, ty), `${tx}, ${ty}`).toMatchObject({ ok: false, reason: 'NO UNIT OR BUILDING TO SPEED UP HERE', target: 0, hits: [] });
    }
  });

  it('it reaches 10 tiles from the ship: to a unit\'s middle, to a building\'s edge', () => {
    const w = world({ units: [ship, unit(100, 0, 'battle_tank', 30, 20), unit(101, 0, 'battle_tank', 20, 31)], structures: [struct(60, 0, 'barracks', 9, 19, 2, 3), struct(61, 0, 'spark', 20, 8, 1, 1)] });
    const at = (tx: number, ty: number) => aimCheck(w, OVERCHARGE, px(tx), px(ty), undefined, 4);
    expect([at(30, 20), at(9, 20)]).toMatchObject([{ ok: true, target: 100 }, { ok: true, target: 60 }]);
    expect([at(20, 31), at(20, 8)]).toMatchObject([{ ok: false, reason: 'TOO FAR FROM YOUR SHIP', target: 101 }, { ok: false, reason: 'TOO FAR FROM YOUR SHIP', target: 61 }]);
  });

  it('of a unit above a building it is the one whose middle is nearer', () => {
    const w = world({ units: [ship, unit(100, 0, 'gunship', 24, 14)], structures: [struct(60, 0, 'barracks', 24, 14, 2, 3)] });
    expect(aimCheck(w, OVERCHARGE, px(24), px(14), undefined, 4).target).toBe(100);
    expect(aimCheck(w, OVERCHARGE, 25 * TILE, 15.5 * TILE, undefined, 4).target).toBe(60);
    expect(aimCheck(w, OVERCHARGE, px(24), px(14) - 12, undefined, 8).target).toBe(100); // above the roof's edge
  });

  it('knows what Smash & Grab would take from where the ship is, as long as it could', () => {
    const cart = unit(104, 1, 'harvester', 21, 20);
    const refinery = struct(60, 1, 'refinery', 22, 19, 3, 3); // 1.5 tiles from the ship
    const at = (you: Record<string, unknown> = {}, o: WorldOpts = {}) => signatureMark(world({ units: [ship, cart], structures: [refinery], ...o, you: { abilities: { signature: 0, flare: 0 }, channel: null, ...you } as never }));
    expect(at()).toBe(104);
    expect(at({}, { units: [ship] })).toBe(60);
    expect(at({}, { units: [ship], structures: [] })).toBe(0);
    expect(at({ abilities: { signature: 1, flare: 0 } })).toBe(0);
    expect(at({ channel: { ability: 'smash_and_grab', id: 60, progress: 10 } })).toBe(0);
    expect(at({ commanderRespawnTick: 20_100 })).toBe(0);
    expect(at({}, { phase: 'grace' })).toBe(0);
    expect(at({}, { alive: [false, true, true] })).toBe(0);
    expect(at({}, { faction: 'fog_disciples' })).toBe(0); // a Fog Bank goes where you put it
  });

  it('of all there is to rob it is the nearest: what is finished, and isn\'t aboard something', () => {
    const at = (units: UnitView[], structures: StructureView[]) => signatureMark(world({ units: [ship, ...units], structures, you: { abilities: { signature: 0, flare: 0 }, channel: null } as never }));
    const [near, far] = [struct(60, 1, 'refinery', 21, 19, 3, 3), struct(61, 1, 'exchange', 18, 21, 2, 2)]; // 0.5 and 0.71 tiles from the ship
    expect([at([], [near, far]), at([], [far, near])]).toEqual([60, 60]);
    const [cart, van] = [unit(104, 1, 'harvester', 21, 20), unit(105, 1, 'harvester', 21, 21)]; // 1 and 1.41
    expect([at([cart, van], []), at([van, cart], []), at([cart], [near])]).toEqual([104, 104, 60]);
    expect(at([], [{ ...near, state: 'building' }, far])).toBe(61);
    expect(at([{ ...cart, flags: UF.INSIDE }, van], [])).toBe(105);
  });

  it('is shut while you are out, in the Grace Period if it does harm, and without the ship', () => {
    const at = (o: WorldOpts, t: AimTarget) => aimBlocked(world({ units: [ship], ...o }), t);
    for (const t of [HARPOON, GRAPPLE, piece('sticky_mine'), piece('informant')]) expect([at({ phase: 'grace' }, t), at({}, t)]).toEqual(['WEAPONS FREE FIRST', '']);
    expect(at({ phase: 'grace' }, piece('smoke_bomb'))).toBe('');
    for (const d of CONTRABAND) expect(at({ you: { commanderRespawnTick: 20_100 } }, piece(d.id)), d.id).toBe('YOUR SHIP IS DOWN');
    expect(at({ you: { commanderRespawnTick: 20_100 } }, HARPOON)).toBe('');
    for (const t of [HARPOON, piece('smoke_bomb')]) expect(at({ alive: [false, true, true] }, t)).toBe('ELIMINATED');
  });

  it('waits for the first of the selected units to be ready', () => {
    const w = world({ you: { abilityReady: { 100: { harpoon: 20_000 + 9 * TICK_RATE }, 101: { harpoon: 20_000 + 7 * TICK_RATE - 5, heist: 99_999 } } } });
    expect(aimBlocked(w, ability('scrapjack', [100, 101]))).toBe('READY IN 0:07');
    expect(aimBlocked(w, ability('scrapjack', [100, 101, 102]))).toBe('');
    expect(aimBlocked(w, ability('scrapjack', [100]))).toBe('READY IN 0:09');
  });

  it('waits for nothing while there is one left in store', () => {
    const left = (sec: number) => {
      const w = world({ you: { abilityReady: { 100: { field_mine: 20_000 + sec * TICK_RATE } } } });
      return aimBlocked(w, { kind: 'ability', slot: 0, relic: '', ability: unitDef('sapper').abilities[2], units: [100] });
    };
    expect([left(0), left(30), left(31), left(60)]).toEqual(['', '', 'READY IN 0:01', 'READY IN 0:30']);
  });

  it('has its own words', () => {
    const w = world({ units: [ship, unit(104, 1, 'harvester', 22, 20)] });
    const says = (t: AimTarget, x = NaN) => {
      const a = aimState(t);
      aimCheck(w, a, x, px(20), a.preview, TILE);
      return [aimTitle(t), aimStatus(a).text, aimStatus(a).tone];
    };
    expect(says(HARPOON)).toEqual(['HARPOON', 'PICK AN ENEMY VEHICLE', 'text']);
    expect(says(HARPOON, px(22))).toEqual(['HARPOON', 'PULLS IT 2 TILES, -50% SPEED FOR 6S', 'good']);
    expect(says(HARPOON, px(40))).toEqual(['HARPOON', 'NO ENEMY VEHICLE HERE', 'bad']);
    expect(says(HEIST)).toEqual(['HEIST', 'PICK AN ENEMY REFINERY, EXCHANGE OR CORE', 'text']);
    expect(says(GRAPPLE)).toEqual(['GRAPPLE', 'PICK ENEMY GROUND UNITS', 'text']);
    expect(says(GRAPPLE, px(22))).toEqual(['GRAPPLE', 'PULLS UP TO 3 OF THEM IN', 'good']);
    expect(says(piece('smoke_bomb'))).toEqual(['SMOKE BOMB', 'PICK A SPOT NEAR YOUR SHIP', 'text']);
    expect(says(piece('smoke_bomb'), px(22))).toEqual(['SMOKE BOMB', 'BLOCKS THE SIGHT FOR 12S', 'good']);
    expect(says(piece('sticky_mine'), px(22))).toEqual(['STICKY MINE', '400 DAMAGE AFTER 5S', 'good']);
    expect(says(OVERCHARGE)).toEqual(['OVERCHARGE', 'PICK A UNIT OR BUILDING TO SPEED UP', 'text']);
    expect(says(OVERCHARGE, px(22))).toEqual(['OVERCHARGE', 'NO UNIT OR BUILDING TO SPEED UP HERE', 'bad']);
    w.view.units.push(unit(105, 0, 'harvester', 22, 20));
    expect(says(OVERCHARGE, px(22))).toEqual(['OVERCHARGE', 'TWICE AS FAST FOR 8 S', 'good']);
  });
});

describe('Signal Scrambler targets (§13.3)', () => {
  it('lists pinged enemies once each, alive, in ping order; not allies or superweapon pings', () => {
    const pings = [
      { target: 2, x: 0, y: 0, r: 1, tick: 1 },
      { target: 1, x: 0, y: 0, r: 1, tick: 2 },
      { target: 2, x: 0, y: 0, r: 1, tick: 3 },
      { target: 1, x: 0, y: 0, r: 1, tick: 4, kind: 'superweapon' },
    ];
    expect(scramblerTargets(world({ you: { pings } }))).toEqual([2, 1]);
    expect(scramblerTargets(world({ you: { pings }, alive: [true, false, true] }))).toEqual([2]);
    expect(scramblerTargets(world({ you: { pings }, ally: true }))).toEqual([1]);
    expect(scramblerTargets(world({ you: { pings: [pings[3]] } }))).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------ controller
function relicFixture(layout: 'desktop' | 'phone' = 'desktop', relics: string[] = ['orbital_strike', 'cloak_field']) {
  const f = inputSetup({ controller: true, layout });
  const v = f.client.view!;
  v.you.relics = relics;
  v.matchSec = 1000;
  v.you.cash = 10_000_000;
  v.you.materials = { steel: 1_000_000 } as PrivateState['materials'];
  return f;
}

/** Commands sent, without the commander's flight updates (the phone's follow camera sends those each frame). */
const sent = (f: { transport: { sent: Command[] } }) => f.transport.sent.filter((c) => c.t !== 'cmdr');

describe('controller: relics, Sweep and Relaunch (D-CLIENT-29)', () => {
  it('desktop: a point relic aims at the cursor; a click fires it and leaves aim mode', () => {
    const f = relicFixture();
    const { client, st } = f;
    client.intents.emit({ t: 'Relic', slot: 0 });
    expect(st.mode).toBe('aim');
    expect(st.aim).toMatchObject({ kind: 'relic', slot: 0, relic: 'orbital_strike', at: null });
    expect(sent(f)).toEqual([]);
    // The reticle follows the cursor; nothing to aim at over the HUD.
    st.hover.wx = px(20);
    st.hover.wy = px(12);
    st.hover.overHud = false;
    f.ctl!.update(f.clock.t, 16);
    expect(st.aim!.preview).toMatchObject({ has: true, ok: true, x: px(20), y: px(12) });
    st.hover.overHud = true;
    f.ctl!.update(f.clock.t, 16);
    expect(st.aim!.preview.has).toBe(false);
    client.intents.emit({ t: 'AimFire', x: px(20), y: px(12) });
    expect(sent(f).at(-1)).toEqual({ t: 'relic_use', slot: 0, x: px(20) * 256, y: px(12) * 256 });
    expect(st.mode).toBe('normal');
    expect(st.aim).toBeNull();
    expect(st.markers.at(-1)).toMatchObject({ kind: 'attack' });
  });

  it('the same relic key again fires at the cursor; an invalid spot keeps the relic and flashes', () => {
    const f = relicFixture();
    const { client, st } = f;
    client.intents.emit({ t: 'Relic', slot: 0 });
    // Unexplored under the cursor: refused, still aiming, the refusal stamped for the flash.
    client.view!.fog!.fill(FOG_SHROUD);
    st.hover.wx = px(30);
    st.hover.wy = px(30);
    st.hover.overHud = false;
    client.intents.emit({ t: 'Relic', slot: 0 });
    expect(sent(f)).toEqual([]);
    expect(st.mode).toBe('aim');
    expect(st.aim!.denied).toBe(f.clock.t);
    expect(st.aim!.preview.reason).toBe('NEEDS VISION');
    client.view!.fog!.fill(FOG_VISIBLE);
    client.intents.emit({ t: 'Relic', slot: 0 });
    expect(sent(f).at(-1)).toEqual({ t: 'relic_use', slot: 0, x: px(30) * 256, y: px(30) * 256 });
    expect(st.mode).toBe('normal');
  });

  it('the other slot switches aims; Cancel and setting another mode end it', () => {
    const f = relicFixture();
    const { client, st } = f;
    client.intents.emit({ t: 'Relic', slot: 0 });
    client.intents.emit({ t: 'Relic', slot: 1 });
    expect(st.aim).toMatchObject({ slot: 1, relic: 'cloak_field' });
    client.intents.emit({ t: 'Cancel' });
    expect(st.mode).toBe('normal');
    expect(st.aim).toBeNull();
    expect(st.menuOpen).toBe(false);
    client.intents.emit({ t: 'Relic', slot: 0 });
    client.intents.emit({ t: 'Build', id: 'barracks' });
    expect(st.mode).toBe('place');
    expect(st.aim).toBeNull();
    client.intents.emit({ t: 'Relic', slot: 0 });
    expect(st.placement).toBeNull();
    expect(st.mode).toBe('aim');
  });

  it('instant relics go at once; the Signal Scrambler opens a picker, then fires at the player picked', () => {
    const f = relicFixture('desktop', ['chrono_battery', 'signal_scrambler']);
    const { client, st } = f;
    client.intents.emit({ t: 'Relic', slot: 0 });
    expect(sent(f).at(-1)).toEqual({ t: 'relic_use', slot: 0 });
    expect(st.mode).toBe('normal');
    client.intents.emit({ t: 'Relic', slot: 1 });
    expect(st.picker).toEqual({ slot: 1, relic: 'signal_scrambler' });
    client.intents.emit({ t: 'Relic', slot: 1 });
    expect(st.picker).toBeNull();
    client.intents.emit({ t: 'Relic', slot: 1 });
    client.intents.emit({ t: 'Cancel' });
    expect(st.picker).toBeNull();
    expect(st.menuOpen).toBe(false);
    client.intents.emit({ t: 'Relic', slot: 1 });
    client.intents.emit({ t: 'Relic', slot: 1, player: 1 });
    expect(sent(f).at(-1)).toEqual({ t: 'relic_use', slot: 1, player: 1 });
    expect(st.picker).toBeNull();
  });

  it('touch: the reticle starts at the view centre, taps move it, USE / OK fire at it', () => {
    const f = relicFixture('phone');
    const { client, st } = f;
    client.intents.emit({ t: 'Relic', slot: 0 });
    expect(st.aim!.at).toEqual({ x: st.camera.x, y: st.camera.y });
    client.intents.emit({ t: 'AimAt', x: px(25), y: px(9) });
    f.ctl!.update(f.clock.t, 16);
    expect(st.aim!.preview).toMatchObject({ has: true, ok: true, x: px(25), y: px(9) });
    client.intents.emit({ t: 'ConfirmPlans' }); // the phone's OK
    expect(sent(f).at(-1)).toEqual({ t: 'relic_use', slot: 0, x: px(25) * 256, y: px(9) * 256 });
    expect(st.mode).toBe('normal');
    client.intents.emit({ t: 'Relic', slot: 1 });
    client.intents.emit({ t: 'AimAt', x: px(50), y: px(50) }); // nothing of yours within 10 tiles
    client.intents.emit({ t: 'AimFire' });
    expect(sent(f).length).toBe(1);
    expect(st.aim!.denied).toBeGreaterThan(0);
    client.intents.emit({ t: 'AimAt', x: px(8), y: px(8) });
    client.intents.emit({ t: 'AimFire' });
    expect(sent(f).at(-1)).toMatchObject({ t: 'relic_use', slot: 1, x: px(8) * 256, y: px(8) * 256 });
  });

  it('aiming ends when the relic leaves its slot, and fires from the slot it moved to', () => {
    const f = relicFixture();
    const { client, st } = f;
    client.intents.emit({ t: 'Relic', slot: 1 });
    // The slot-0 relic was used (from another device): cloak_field shifts to slot 0.
    client.view!.you.relics = ['cloak_field'];
    f.ctl!.update(f.clock.t, 16);
    expect(st.mode).toBe('aim');
    client.intents.emit({ t: 'AimFire', x: px(8), y: px(8) });
    expect(sent(f).at(-1)).toMatchObject({ t: 'relic_use', slot: 0 });
    client.intents.emit({ t: 'Relic', slot: 0 });
    client.view!.you.relics = [];
    f.ctl!.update(f.clock.t, 16);
    expect(st.mode).toBe('normal');
    expect(st.aim).toBeNull();
  });

  it('Sweep and Relaunch: blocked powers aim but refuse to fire; valid ones send the command', () => {
    const f = relicFixture();
    const { client, st } = f;
    client.intents.emit({ t: 'Sweep' });
    expect(st.aim).toMatchObject({ kind: 'sweep' });
    expect(st.aim!.preview.blocked).toBe('RESEARCH SWEEP AT A COMMS ARRAY');
    client.intents.emit({ t: 'AimFire', x: px(30), y: px(30) });
    expect(sent(f)).toEqual([]);
    const v = client.view!;
    v.you.upgrades = ['sweep'];
    v.structures.push(struct(70, 0, 'comms_array', 30, 4, 2, 2));
    client.intents.emit({ t: 'AimFire', x: px(30), y: px(30) });
    expect(sent(f).at(-1)).toEqual({ t: 'sweep', x: px(30) * 256, y: px(30) * 256 });
    expect(st.mode).toBe('normal');
    // Relaunch: the Core lands centred on the nearest tile corner; the command carries that centre.
    client.intents.emit({ t: 'Relaunch' });
    expect(st.aim).toMatchObject({ kind: 'relaunch' });
    client.intents.emit({ t: 'AimFire', x: 40 * TILE + 5, y: 30 * TILE - 6 });
    expect(sent(f).at(-1)).toEqual({ t: 'relaunch', x: 40 * TILE * 256, y: 30 * TILE * 256 });
    expect(st.markers.at(-1)).toMatchObject({ kind: 'rally' });
    // Under way: the same power moves the landing, and the aim ends by itself when the Core lands.
    const r = under('flight', 8).relaunch;
    v.you.relaunch = { ...r, untilTick: v.tick + 8 * TICK_RATE };
    v.you.cash = 0;
    client.intents.emit({ t: 'Relaunch' });
    expect(st.aim).toMatchObject({ kind: 'relaunch', moving: true });
    client.intents.emit({ t: 'AimFire', x: 34 * TILE, y: 26 * TILE });
    expect(sent(f).at(-1)).toEqual({ t: 'relaunch', x: 34 * TILE * 256, y: 26 * TILE * 256 });
    expect(st.mode).toBe('normal');
    client.intents.emit({ t: 'Relaunch' });
    f.ctl!.update(f.clock.t, 16);
    expect(st.mode).toBe('aim');
    v.you.relaunch = null;
    v.you.relaunchReadyTick = v.tick + RELAUNCH.cooldownSec * TICK_RATE;
    f.ctl!.update(f.clock.t, 16);
    expect(st.mode).toBe('normal');
    expect(st.aim).toBeNull();
    // Sweep with coordinates fires straight away (no aim mode).
    client.intents.emit({ t: 'Sweep', x: px(31), y: px(31) });
    expect(sent(f).at(-1)).toEqual({ t: 'sweep', x: px(31) * 256, y: px(31) * 256 });
    expect(st.mode).toBe('normal');
  });
});

// ------------------------------------------------------------------------------------------ abilities and contraband
const JACK = 100;
const MATE = 101;
const CUTTER = 102;
const KRAKEN = 103;
const BRACER = 104;
const PREY = 110;
const PREY2 = 111;
const REFINERY = 70;

/** An ability without a target, on a unit nobody else has. */
registerFaction({
  faction: 'bulwark',
  units: [U({ id: 'test_bracer', archetype: 'main', tier: 1, name: 'Bracer', cost: { cash: 900 }, buildTimeSec: 20, supply: 3, producedAt: 'war_factory', armor: 'heavy', move: 'tracked', hp: 750, speed: 1.6, vision: 8, weapons: [], abilities: [{ id: 'brace', hotkeySlot: 'X', cooldownSec: 10, targeting: 'self', params: {} }] })],
});

/** Raiders of yours in the west (your ship at 10, 10), the enemy's vehicles and Refinery in the east, all in view. */
function sortie(layout: 'desktop' | 'phone' = 'desktop', selected = [JACK, MATE]) {
  const f = inputSetup({ controller: true, layout });
  const { client, st } = f;
  const push = (edit: (v: ViewSnapshot) => void) => {
    const last = client.view!;
    const v: ViewSnapshot = { ...last, tick: last.tick + 1, events: [], units: last.units.map((u) => ({ ...u })), structures: [...last.structures], you: { ...last.you } };
    edit(v);
    f.transport.views.emit(v);
    f.clock.t += 500;
    client.beginFrame(f.clock.t);
  };
  const mine = (id: number, def: string, tx: number, ty: number) => unit(id, 0, def, tx, ty, UF.OWN | UF.SELECTABLE);
  push((v) => {
    v.units.push(mine(JACK, 'scrapjack', 12, 14), mine(MATE, 'scrapjack', 13, 14), mine(CUTTER, 'cutthroat', 12, 15), mine(KRAKEN, 'kraken', 14, 15), mine(BRACER, 'test_bracer', 15, 15));
    v.units.push(unit(PREY, 1, 'harvester', 20, 12, UF.HOSTILE), unit(PREY2, 1, 'gun_buggy', 22, 16, UF.HOSTILE));
    v.structures.push(struct(REFINERY, 1, 'refinery', 24, 8, 3, 3));
  });
  setSelection(st, selected);
  const emit = (i: Intent) => client.intents.emit(i);
  const hover = (tx: number, ty: number) => Object.assign(st.hover, { wx: px(tx), wy: px(ty), overHud: false });
  return {
    ...f, push, emit, hover,
    frame: () => f.ctl!.update(f.clock.t, 16),
    /** A key with the cursor there. */
    key(slot: 'Z' | 'X', tx: number, ty: number) {
      hover(tx, ty);
      emit({ t: 'Ability', slot, x: px(tx), y: px(ty) });
    },
  };
}

describe('controller: abilities of units (§17.1 Z / X / C, D-CLIENT-51)', () => {
  it('a key uses one at once on what it is for, at the cursor or right beside it', () => {
    for (const x of [20, 20.4, 21.2]) {
      const f = sortie();
      f.key('Z', x, 12);
      expect(sent(f), `${x}`).toEqual([{ t: 'ability', units: [JACK, MATE], ability: 'harpoon', x: px(20) * 256, y: px(12) * 256, target: PREY }]);
      expect(f.st.mode).toBe('normal');
      expect(f.st.markers.at(-1)).toMatchObject({ kind: 'attack', x: px(20), y: px(12) });
    }
  });

  it('over nothing it is for the key aims; a click or the key again uses it there', () => {
    const f = sortie();
    f.key('Z', 22, 12);
    expect(sent(f)).toEqual([]);
    expect(f.st.mode).toBe('aim');
    expect(f.st.aim).toMatchObject({ kind: 'ability', ability: { id: 'harpoon' }, units: [JACK, MATE], at: null, denied: 0 });
    // Refused on nothing, by click and by key.
    f.emit({ t: 'AimFire', x: px(17), y: px(20) });
    expect(f.st.aim!.denied).toBe(f.clock.t);
    f.clock.t += 1000;
    f.key('Z', 16, 20);
    expect(f.st.aim!.denied).toBe(f.clock.t);
    expect(sent(f)).toEqual([]);
    f.emit({ t: 'AimFire', x: px(22), y: px(16) });
    expect(sent(f)).toEqual([{ t: 'ability', units: [JACK, MATE], ability: 'harpoon', x: px(22) * 256, y: px(16) * 256, target: PREY2 }]);
    expect(f.st.mode).toBe('normal');
    f.key('Z', 16, 20);
    f.key('Z', 20, 12);
    expect(sent(f).at(-1)).toMatchObject({ target: PREY });
    expect(f.st.mode).toBe('normal');
    expect(f.st.aim).toBeNull();
  });

  it('a button aims, whatever the cursor was over', () => {
    const f = sortie();
    f.hover(20, 12);
    f.emit({ t: 'Ability', slot: 'Z' });
    expect(sent(f)).toEqual([]);
    expect(f.st.aim).toMatchObject({ kind: 'ability', ability: { id: 'harpoon' }, at: null });
    f.emit({ t: 'Cancel' });
    expect(f.st.mode).toBe('normal');
    expect(f.st.menuOpen).toBe(false);
  });

  it('touch: its button again uses it where the reticle is', () => {
    const f = sortie('phone');
    f.emit({ t: 'Ability', slot: 'Z' });
    f.emit({ t: 'Ability', slot: 'Z' });
    expect(sent(f)).toMatchObject([{ t: 'ability', units: [JACK, MATE], ability: 'harpoon', target: PREY }]);
    expect(f.st.mode).toBe('normal');
  });

  it('how far beside it counts for the hand: the same on a screen with finer pixels', () => {
    for (const [dpr, hits] of [[1, 0], [2, 1]]) {
      const f = sortie();
      f.st.screen.dpr = dpr;
      f.key('Z', 21.8, 12); // 21 px beside its edge
      expect(sent(f).length, `${dpr}`).toBe(hits);
    }
  });

  it('somebody else\'s unit that you look at takes no orders from you', () => {
    const f = sortie();
    f.push((v) => v.units.push(unit(120, 1, 'scrapjack', 18, 12, UF.HOSTILE)));
    setSelection(f.st, [120]);
    f.key('Z', 20, 12);
    f.emit({ t: 'Ability', slot: 'Z' });
    expect(sent(f)).toEqual([]);
    expect(f.st.mode).toBe('normal');
  });

  it('nothing happens while all of them wait; one that is ready is enough', () => {
    const f = sortie();
    const at = f.client.view!.tick + 100;
    f.push((v) => (v.you.abilityReady = { [JACK]: { harpoon: at }, [MATE]: { harpoon: at } }));
    f.key('Z', 20, 12);
    f.key('Z', 16, 20);
    f.emit({ t: 'Ability', slot: 'Z' });
    expect(sent(f)).toEqual([]);
    expect(f.st.mode).toBe('normal');
    f.push((v) => (v.you.abilityReady = { [JACK]: { harpoon: at } }));
    f.key('Z', 20, 12);
    expect(sent(f)).toMatchObject([{ units: [JACK, MATE], target: PREY }]);
  });

  it('is aimed for whoever is selected and has it', () => {
    const f = sortie();
    f.emit({ t: 'Ability', slot: 'Z' });
    setSelection(f.st, [CUTTER, MATE]);
    f.frame();
    expect(f.st.aim).toMatchObject({ ability: { id: 'harpoon' }, units: [MATE] });
    setSelection(f.st, [CUTTER]);
    f.frame();
    expect(f.st.mode).toBe('normal');
    expect(f.st.aim).toBeNull();
  });

  it('a Grapple goes to a spot with somebody to catch', () => {
    const f = sortie('desktop', [KRAKEN]);
    f.key('Z', 21, 14);
    expect(sent(f)).toEqual([{ t: 'ability', units: [KRAKEN], ability: 'grapple', x: px(21) * 256, y: px(14) * 256 }]);
    f.key('Z', 10, 20);
    expect(sent(f).length).toBe(1);
    expect(f.st.aim).toMatchObject({ ability: { id: 'grapple' } });
  });

  it('in a mixed group everybody does what fits there; what is aimed is the first that can', () => {
    const f = sortie('desktop', [JACK, CUTTER]);
    f.key('Z', 25, 9);
    expect(sent(f)).toEqual([{ t: 'ability', units: [CUTTER], ability: 'heist', x: 25.5 * TILE * 256, y: 9.5 * TILE * 256, target: REFINERY }]);
    expect(f.st.mode, 'whoever has nothing to do there stays out of it').toBe('normal');
    f.key('Z', 20, 12);
    expect(sent(f).at(-1)).toMatchObject({ ability: 'harpoon', units: [JACK], target: PREY });
    expect(sent(f).length).toBe(2);
    f.key('Z', 16, 20);
    expect(f.st.aim).toMatchObject({ ability: { id: 'harpoon' }, units: [JACK] });
    f.emit({ t: 'Cancel' });
    f.push((v) => (v.you.abilityReady = { [JACK]: { harpoon: v.tick + 100 } }));
    f.key('Z', 16, 20);
    expect(f.st.aim).toMatchObject({ ability: { id: 'heist' }, units: [CUTTER] });
  });

  it('two that fit there go out together', () => {
    const f = sortie('desktop', [JACK, KRAKEN]);
    f.key('Z', 20, 12);
    expect(sent(f)).toMatchObject([{ ability: 'harpoon', units: [JACK], target: PREY }, { ability: 'grapple', units: [KRAKEN], x: px(20) * 256, y: px(12) * 256 }]);
    expect(f.st.mode).toBe('normal');
  });

  it('says why not before weapons are free', () => {
    const f = sortie();
    f.push((v) => (v.phase = 'grace'));
    f.key('Z', 20, 12);
    expect(sent(f)).toEqual([]);
    expect(f.st.aim!.preview.blocked).toBe('WEAPONS FREE FIRST');
  });

  it('one without a target goes off at once, by key and by button', () => {
    const f = sortie('desktop', [BRACER, JACK]);
    f.key('X', 20, 12);
    f.emit({ t: 'Ability', slot: 'X' });
    expect(sent(f)).toEqual([{ t: 'ability', units: [BRACER], ability: 'brace' }, { t: 'ability', units: [BRACER], ability: 'brace' }]);
    expect(f.st.mode).toBe('normal');
  });

  it('touch: the reticle starts on the nearest thing it is for and goes with it; USE fires', () => {
    const f = sortie('phone');
    f.emit({ t: 'Ability', slot: 'Z' });
    expect(f.st.aim).toMatchObject({ at: { x: px(20), y: px(12) }, preview: { has: true, ok: true, target: PREY } });
    for (const x of [21, 22, 23]) {
      f.push((v) => Object.assign(v.units.find((u) => u.id === PREY)!, { x: px(x) * 256 }));
      f.frame();
    }
    expect(f.st.aim!.preview).toMatchObject({ x: px(23), y: px(12), target: PREY });
    expect(sent(f)).toEqual([]);
    f.emit({ t: 'AimFire' });
    expect(sent(f)).toEqual([{ t: 'ability', units: [JACK, MATE], ability: 'harpoon', x: px(23) * 256, y: px(12) * 256, target: PREY }]);
    expect(f.st.mode).toBe('normal');
  });

  it('touch: a tap on something uses it there; on nothing it says why not and the reticle stays there', () => {
    const f = sortie('phone');
    f.emit({ t: 'Ability', slot: 'Z' });
    f.emit({ t: 'AimFire', x: px(15), y: px(18) });
    expect(sent(f)).toEqual([]);
    expect(f.st.aim).toMatchObject({ at: { x: px(15), y: px(18) }, denied: f.clock.t });
    f.frame();
    expect(f.st.aim!.preview).toMatchObject({ has: true, ok: false, reason: 'NO ENEMY VEHICLE HERE' });
    f.emit({ t: 'AimFire', x: px(22) + 24, y: px(16) }); // a finger hits less exactly than a mouse
    expect(sent(f)).toMatchObject([{ t: 'ability', target: PREY2 }]);
    expect(f.st.mode).toBe('normal');
  });

  it('touch: with nothing of the kind in view it waits for a tap', () => {
    const f = sortie('phone');
    f.st.camera.x = px(50);
    f.st.camera.y = px(50);
    f.emit({ t: 'Ability', slot: 'Z' });
    expect(f.st.mode).toBe('aim');
    expect(f.st.aim!.preview.has).toBe(false);
    expect(aimStatus(f.st.aim!).text).toBe('PICK AN ENEMY VEHICLE');
    f.emit({ t: 'AimFire' });
    expect(f.st.mode).toBe('aim');
    // A long press only puts the reticle there.
    f.emit({ t: 'AimAt', x: px(20), y: px(12) });
    f.frame();
    expect(f.st.aim!.preview).toMatchObject({ ok: true, target: PREY });
    expect(sent(f)).toEqual([]);
  });

  it('touch: a Grapple starts at the nearest enemy and stays where it is put', () => {
    const f = sortie('phone', [KRAKEN]);
    f.emit({ t: 'Ability', slot: 'Z' });
    expect(f.st.aim).toMatchObject({ at: { x: px(20), y: px(12) }, preview: { ok: true, target: 0, hits: [PREY] } });
    f.emit({ t: 'AimAt', x: px(21), y: px(14) });
    f.frame();
    expect(f.st.aim).toMatchObject({ at: { x: px(21), y: px(14) }, preview: { x: px(21), y: px(14), ok: true } });
  });
});

describe('controller: contraband (§15.1, D-CLIENT-51)', () => {
  const NEAR = 112;

  function smuggler(layout: 'desktop' | 'phone' = 'desktop', held = ['smoke_bomb', 'sticky_mine', 'informant']) {
    const f = sortie(layout);
    f.push((v) => {
      v.you.contraband = held;
      v.units.push(unit(NEAR, 1, 'harvester', 14, 10, UF.HOSTILE));
    });
    return f;
  }

  it('is aimed like a relic: a click uses it, and so does the same key again', () => {
    const f = smuggler();
    f.emit({ t: 'Contraband', item: 'smoke_bomb' });
    expect(f.st.aim).toMatchObject({ kind: 'contraband', ability: { id: 'smoke_bomb' }, at: null });
    expect(sent(f)).toEqual([]);
    f.emit({ t: 'AimFire', x: px(15), y: px(12) });
    expect(sent(f)).toEqual([{ t: 'contraband', item: 'smoke_bomb', x: px(15) * 256, y: px(12) * 256 }]);
    expect(f.st.mode).toBe('normal');
    expect(f.st.markers.at(-1)).toMatchObject({ kind: 'ping', x: px(15), y: px(12) });
    f.hover(14.3, 10);
    f.emit({ t: 'Contraband', item: 'sticky_mine' });
    expect(sent(f).length).toBe(1);
    f.emit({ t: 'Contraband', item: 'sticky_mine' });
    expect(sent(f).at(-1)).toEqual({ t: 'contraband', item: 'sticky_mine', x: px(14) * 256, y: px(10) * 256, target: NEAR });
    expect(f.st.markers.at(-1)).toMatchObject({ kind: 'attack' });
  });

  it('another piece takes its place; too far from the ship it is refused', () => {
    const f = smuggler();
    f.emit({ t: 'Contraband', item: 'smoke_bomb' });
    f.emit({ t: 'Contraband', item: 'sticky_mine' });
    expect(f.st.aim).toMatchObject({ kind: 'contraband', ability: { id: 'sticky_mine' } });
    f.emit({ t: 'AimFire', x: px(20), y: px(12) });
    expect(sent(f)).toEqual([]);
    expect(f.st.aim!.denied).toBe(f.clock.t);
  });

  it('an Informant goes out at once, but not before weapons are free', () => {
    const f = smuggler();
    f.push((v) => (v.phase = 'grace'));
    f.emit({ t: 'Contraband', item: 'informant' });
    expect(sent(f)).toEqual([]);
    f.push((v) => (v.phase = 'live'));
    f.emit({ t: 'Contraband', item: 'smoke_bomb' });
    f.emit({ t: 'Contraband', item: 'informant' });
    expect(sent(f)).toEqual([{ t: 'contraband', item: 'informant' }]);
    expect(f.st.mode).toBe('normal');
  });

  it('you use only what you have, and the aim ends with the last piece', () => {
    const f = smuggler('desktop', ['smoke_bomb']);
    f.emit({ t: 'Contraband', item: 'sticky_mine' });
    f.emit({ t: 'Contraband', item: 'informant' });
    expect(f.st.mode).toBe('normal');
    expect(sent(f)).toEqual([]);
    f.emit({ t: 'Contraband', item: 'smoke_bomb' });
    f.frame();
    expect(f.st.mode).toBe('aim');
    f.push((v) => (v.you.contraband = []));
    f.frame();
    expect(f.st.mode).toBe('normal');
  });

  it('touch: a Smoke Bomb starts in the middle of the view, a mine on the nearest vehicle', () => {
    const f = smuggler('phone');
    f.emit({ t: 'Contraband', item: 'smoke_bomb' });
    expect(f.st.aim!.at).toEqual({ x: f.st.camera.x, y: f.st.camera.y });
    f.emit({ t: 'Contraband', item: 'sticky_mine' });
    expect(f.st.aim!.preview).toMatchObject({ ok: true, target: NEAR });
    f.emit({ t: 'AimFire', x: px(14), y: px(10) });
    expect(sent(f)).toMatchObject([{ t: 'contraband', item: 'sticky_mine', target: NEAR }]);
  });
});
