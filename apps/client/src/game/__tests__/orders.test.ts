// What a click on something means for the units that are selected (§11.3, §11.9, §15.5, D-CLIENT-58): Engineers capture, infantry
// mans buildings and rides along, Linesmen mend, and nobody is sent to shoot at what it can't hit (D-CLIENT-69). The rules are
// checked against the simulation itself, the orders as the controller gives them.
import '@fallpoint/shared';
import { SUB_PER_TILE, allStructureDefs, allUnitDefs, registerFaction, unitDef } from '@fallpoint/shared';
import { reskin } from '@fallpoint/shared/data/structures';
import { SF, UF, buildView, createViewerState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { canBoard, canCaptureStructure, canMend as mends } from '@fallpoint/shared/sim/systems/behavior';
import type { Structure, StructureState, Unit } from '@fallpoint/shared/sim/types';
import { addStructure, spawnUnit } from '@fallpoint/shared/sim/world';
import { PLAIN, benchCommander, placeUnit, see, testSim, weaponsFree } from '@fallpoint/shared/sim/__tests__/helpers';
import { describe, expect, it } from 'vitest';
import { BARRACKS, CORE, ENEMY_BARRACKS, HARVESTER, RIFLE_A, RIFLE_B, setup } from '../../input/__tests__/helpers';
import { alertText } from '../../hud/model';
import type { IntentOf } from '../intents';
import { attackRefusal, captureRefusal, canGetIn, canMend, type OrderWorld } from '../orders';

const [ENGINEER, TANK, BUGGY, SKYLIFTER] = [10, 11, 12, 13];
const ALLY = 2;
// A Superweapon of a faction's own, as each will have one (§13.9).
registerFaction({ faction: 'bulwark', structures: [reskin('superweapon', { id: 'test_dome', faction: 'bulwark', name: 'Dome' })] });
// A vehicle that mends vehicles, but not itself.
registerFaction({ faction: 'bulwark', units: [{ ...unitDef('gun_buggy'), id: 'test_mender', faction: 'bulwark', mends: unitDef('linesman').mends }] });

/** The input fixture's match with an ally in it, an Engineer, a tank, a Gun Buggy and a Skylifter of yours, and whatever else. */
function field(edit: (v: ViewSnapshot) => void = () => {}) {
  const f = setup({ controller: true });
  f.client.info!.players.push({ id: ALLY, name: 'Friend', faction: 'bulwark', team: 0, color: 2, isBot: true });
  const [rifle, barracks] = [f.client.units.get(RIFLE_A)!, f.client.structures.get(ENEMY_BARRACKS)!];
  const unit = (id: number, def: string, o: Partial<UnitView> = {}): UnitView => ({ ...rifle, id, def, x: (4 + id) * 4096, y: 30 * 4096, ...o });
  const struct = (id: number, def: string, o: Partial<StructureView> = {}): StructureView => ({ ...barracks, id, def, tx: id - 50, ty: 34, w: 3, h: 3, hp: 1000, maxHp: 1000, ...o });
  const last = f.client.view!;
  const v: ViewSnapshot = { ...last, tick: last.tick + 1, units: [...last.units, unit(ENGINEER, 'engineer'), unit(TANK, 'battle_tank'), unit(BUGGY, 'gun_buggy'), unit(SKYLIFTER, 'skylifter')], structures: [...last.structures] };
  edit(v);
  const push = (e: (n: ViewSnapshot) => void) => {
    const n: ViewSnapshot = { ...f.client.view!, tick: f.client.view!.tick + 1 };
    e(n);
    f.transport.views.emit(n);
  };
  f.transport.views.emit(v);
  /** What these are told by a right click on it, and what the player is. */
  const click = (ids: number[], target: number, more: Partial<IntentOf<'Command'>> = {}) => {
    const s = f.client.structures.get(target);
    const u = f.client.units.get(target);
    f.st.selection = new Set(ids);
    f.transport.sent.length = f.st.alerts.length = f.st.markers.length = 0;
    f.client.intents.emit({ t: 'Command', x: s ? (s.tx + s.w / 2) * 16 : u!.x / 256, y: s ? (s.ty + s.h / 2) * 16 : u!.y / 256, target, ...more });
    const told = f.st.alerts.map((a) => alertText(a.kind));
    // Either somebody is sent, and the spot is marked, or the player is told why not.
    expect(f.st.markers.length > 0).toBe(told.length === 0);
    return [...f.transport.sent.map((c) => [c.t, ...('units' in c && c.units ? c.units : [])]), ...told];
  };
  return { ...f, unit, struct, push, click };
}

describe('Engineers (§11.3)', () => {
  const FOE = 70;

  it('take an enemy’s building once it is below half its HP; whoever is with them shoots at it as told', () => {
    let hp = 499;
    const f = field((v) => v.structures.push(f0.struct(FOE, 'refinery', { hp })));
    expect(f.click([ENGINEER], FOE)).toEqual([['capture', ENGINEER]]);
    expect(f.click([ENGINEER], FOE, { queue: true })).toEqual([['capture', ENGINEER]]);
    expect(f.transport.sent[0]).toMatchObject({ target: FOE, queue: true });
    expect(f.click([ENGINEER, RIFLE_A, TANK], FOE)).toEqual([['capture', ENGINEER], ['attack', RIFLE_A, TANK]]);
    expect(f.click([ENGINEER, RIFLE_A], FOE, { forceMove: true })).toEqual([['move', ENGINEER, RIFLE_A]]);
    hp = 500;
    f.push((v) => (v.structures = v.structures.map((s) => (s.id === FOE ? { ...s, hp } : s))));
    expect(f.click([ENGINEER], FOE)).toEqual(['CAPTURE BELOW 50% HP']);
    expect(f.click([ENGINEER, RIFLE_A], FOE)).toEqual([['attack', ENGINEER, RIFLE_A]]);
    f.push((v) => (v.phase = 'grace'));
    expect(f.click([ENGINEER], FOE)).toEqual(['WEAPONS FREE FIRST']);
    // Said otherwise, they do otherwise.
    expect(f.click([ENGINEER], FOE, { forceMove: true })).toEqual([['move', ENGINEER]]);
    expect(f.click([ENGINEER, RIFLE_A], FOE, { forceFire: true })).toEqual([['attack', ENGINEER, RIFLE_A]]);
  });

  it('never take a Core, a Locator or a Superweapon, nor what is still being built', () => {
    const f = field((v) => {
      ['core', 'locator_array', 'superweapon', 'test_dome'].forEach((def, i) => v.structures.push(f0.struct(70 + i, def, { hp: 10 })));
      v.structures.push(f0.struct(74, 'refinery', { hp: 10, state: 'building' }));
    });
    expect([70, 71, 72, 73, 74].map((id) => f.click([ENGINEER], id))).toEqual([...Array<string[]>(4).fill(["CAN'T BE CAPTURED"]), ["CAN'T BE CAPTURED NOW"]]);
  });

  it('fetch what lies in front of a building they can’t take', () => {
    const f = field((v) => {
      v.structures.push(f0.struct(FOE, 'refinery'), f0.struct(80, 'relic_site', { owner: -1, site: 'relic_site' }), f0.struct(90, 'refinery', { owner: -1 }));
      v.pickups = [FOE, 80, 90].map((id) => ({ id: 100 + id, kind: 'wreck', x: (id - 50 + 1.5) * SUB_PER_TILE, y: 35.5 * SUB_PER_TILE, beacon: false, relic: false, claim: 0, landTick: 0 }));
    });
    expect([FOE, 80].map((id) => f.click([ENGINEER], id))).toEqual([[['claim', ENGINEER]], [['claim', ENGINEER]]]);
    // One they can take they take, and whoever can shoot at an enemy's does.
    expect([f.click([ENGINEER], 90), f.click([TANK], FOE)]).toEqual([[['capture', ENGINEER]], [['attack', TANK]]]);
  });

  it('take what is nobody’s: a Derrick, or a building a fallen player left. The others come along and leave it whole', () => {
    const f = field((v) => {
      v.structures.push(f0.struct(FOE, 'refinery', { owner: -1, flags: SF.NEUTRAL | SF.DERELICT }), f0.struct(80, 'derrick', { owner: -1, site: 'derrick' }));
    });
    for (const id of [FOE, 80]) {
      expect(f.click([ENGINEER], id)).toEqual([['capture', ENGINEER]]);
      expect(f.click([ENGINEER, RIFLE_A, TANK], id)).toEqual([['capture', ENGINEER], ['move', RIFLE_A, TANK]]);
    }
    // Without one it is a target, or a place to go to.
    expect([f.click([RIFLE_A, TANK], FOE), f.click([RIFLE_A, TANK], 80)]).toEqual([[['attack', RIFLE_A, TANK]], [['move', RIFLE_A, TANK]]]);
    // Not while somebody neutral guards it.
    f.push((v) => v.units.push(f.unit(20, 'sentinel', { owner: -1, flags: UF.NEUTRAL, x: 23 * 4096, y: 33 * 4096 })));
    expect([f.click([ENGINEER], FOE), f.click([ENGINEER], 80)]).toEqual([['DEFEAT THE GUARDS FIRST'], [['capture', ENGINEER]]]);
  });

  it('by the same rules as the simulation, for every building there is', () => {
    const sim = testSim({ factions: ['bulwark', 'plunder', PLAIN] });
    const w = sim.world;
    w.players[2].team = 0;
    for (const p of w.players) benchCommander(w, p.id);
    placeUnit(spawnUnit(w, 'scout_bike', 0, 0, 0), 120, 120);
    const neutral = [spawnUnit(w, 'merc_rifle', -1, 0, 0), spawnUnit(w, 'engineer', -1, 0, 0)];
    const met = new Set<string>();
    for (const phase of ['grace', 'live'] as const) {
      if (phase === 'live') weaponsFree(w);
      // Somebody neutral near by: with a weapon, without one, nobody.
      for (const near of [0, 1, 2]) {
        neutral.forEach((u, i) => placeUnit(u, i === near ? 124 : 134, 120));
        for (const d of allStructureDefs()) {
          for (const [owner, holder] of [[-1, -1], ...(d.garrison ? [[-1, 0], [-1, 1], [-1, 2]] : []), [0, -1], [1, -1], [2, -1]]) {
            for (const state of ['active', 'building'] as StructureState[]) {
              const s: Structure = addStructure(w, d.id, owner, 122, 122, 0, state);
              const man = holder >= 0 ? spawnUnit(w, 'rifleman', holder, s.x, s.y) : null;
              if (man) s.garrison.push(man.id);
              if (man) man.inside = s.id;
              see(w);
              const view = buildView(w, 0, createViewerState(w, 0));
              const seen = view.structures.find((x) => x.id === s.id);
              for (const pct of seen ? [100, 50, 49] : []) {
                s.hp = seen!.hp = Math.max(1, Math.floor((s.maxHp * pct) / 100));
                const why = owner === 0 || owner === 2 ? 'yours' : captureRefusal(world(view, [0, 1, 0]), seen!);
                met.add(why);
                expect(why === '', `${d.id} of ${owner} held by ${holder}, ${state}, ${pct}%, ${phase}, neutral ${near}`).toBe(canCaptureStructure(w, 0, s));
              }
              if (man) w.units.delete(man.id);
              w.structures.delete(s.id);
              w.occ.fill(0);
            }
          }
        }
      }
    }
    expect([...met].sort()).toEqual(['', "CAN'T BE CAPTURED", "CAN'T BE CAPTURED NOW", 'CAPTURE BELOW 50% HP', 'DEFEAT THE GUARDS FIRST', 'WEAPONS FREE FIRST', 'yours']);
  });
});

/** A view as the orders see it. */
function world(view: ViewSnapshot, teams: number[]): OrderWorld {
  return {
    view, me: 0, units: new Map(view.units.map((u) => [u.id, u])), structures: new Map(view.structures.map((s) => [s.id, s])),
    relation: (owner) => (owner < 0 ? 'neutral' : owner === 0 ? 'own' : teams[owner] === teams[0] ? 'ally' : 'enemy'),
  };
}

const f0 = field();

describe('getting into things (§11.9)', () => {
  const KEEP = 70;
  const keep = (o: Partial<StructureView>) => field((v) => v.structures.push(f0.struct(KEEP, 'keep', o)));

  it('infantry goes into buildings of yours and your allies’, and into those that are nobody’s', () => {
    for (const [owner, holder] of [[0, -1], [ALLY, -1], [-1, -1], [-1, 0], [-1, ALLY]]) {
      const f = keep({ owner, holder });
      expect(f.click([RIFLE_A, RIFLE_B], KEEP), `${owner} held by ${holder}`).toEqual([['enter', RIFLE_A, RIFLE_B]]);
      // Whoever can't get in comes along: the simulation sees to it (D-BEHAV-15).
      expect(f.click([RIFLE_A, TANK], KEEP)).toEqual([['enter', RIFLE_A, TANK]]);
      expect(f.click([RIFLE_A, RIFLE_B], KEEP, { forceMove: true })).toEqual([['move', RIFLE_A, RIFLE_B]]);
    }
    // Your own when it is full: there may be others near by.
    expect(keep({ owner: 0, men: 10 }).click([RIFLE_A], KEEP)).toEqual([['enter', RIFLE_A]]);
    // One an enemy is in is a target, whoever built it, also if it belongs to the map.
    for (const [owner, holder] of [[1, -1], [-1, 1]]) {
      expect(keep({ owner, holder }).click([RIFLE_A], KEEP)).toEqual([['attack', RIFLE_A]]);
      expect(keep({ owner, holder, hp: 100 }).click([ENGINEER, RIFLE_A], KEEP)).toEqual([['capture', ENGINEER], ['attack', RIFLE_A]]);
    }
    expect([1, -1].map((holder) => keep({ owner: -1, holder, site: 'ruins' }).click([TANK], KEEP))).toEqual([[['attack', TANK]], [['move', TANK]]]);
  });

  it('whoever can’t get in drives there, or shoots at one that is nobody’s as before', () => {
    expect(keep({ owner: 0 }).click([TANK, BUGGY], KEEP)).toEqual([['move', TANK, BUGGY]]);
    expect(keep({ owner: ALLY }).click([TANK, SKYLIFTER], KEEP)).toEqual([['move', TANK, SKYLIFTER]]);
    expect(keep({ owner: -1 }).click([TANK, BUGGY], KEEP)).toEqual([['attack', TANK, BUGGY]]);
    expect(keep({ owner: 0, state: 'building' }).click([RIFLE_A], KEEP)).toEqual([['move', RIFLE_A]]);
  });

  it('an Engineer takes one that is nobody’s for good, the others man it meanwhile; in one of yours it is a man like the others', () => {
    expect(keep({ owner: -1 }).click([ENGINEER, RIFLE_A, TANK], KEEP)).toEqual([['capture', ENGINEER], ['enter', RIFLE_A, TANK]]);
    expect(keep({ owner: -1, holder: 0 }).click([ENGINEER], KEEP)).toEqual([['capture', ENGINEER]]);
    for (const owner of [0, ALLY]) expect(keep({ owner }).click([ENGINEER], KEEP)).toEqual([['enter', ENGINEER]]);
  });

  it('into a transport goes what it has room for, and the others come along', () => {
    const aboard = (...defs: string[]) => field((v) => defs.forEach((def, i) => v.units.push(f0.unit(30 + i, def, { inside: SKYLIFTER, flags: UF.OWN | UF.INSIDE }))));
    const f = aboard('rifleman');
    expect(f.click([RIFLE_A, RIFLE_B], SKYLIFTER)).toEqual([['enter', RIFLE_A, RIFLE_B]]);
    expect(f.click([RIFLE_A, TANK, SKYLIFTER], SKYLIFTER)).toEqual([['enter', RIFLE_A], ['move', TANK]]);
    expect(f.click([TANK], SKYLIFTER)).toEqual([['move', TANK]]);
    // A Gun Buggy takes all of it.
    expect(f.click([BUGGY], SKYLIFTER)).toEqual(['NO ROOM ABOARD']);
    expect(f.click([BUGGY, RIFLE_A], SKYLIFTER)).toEqual([['enter', RIFLE_A], ['move', BUGGY]]);
    expect(aboard().click([BUGGY], SKYLIFTER)).toEqual([['enter', BUGGY]]);
    expect(aboard('gun_buggy').click([RIFLE_A], SKYLIFTER)).toEqual(['NO ROOM ABOARD']);
    expect(aboard(...Array<string>(8).fill('rifleman')).click([RIFLE_A, TANK], SKYLIFTER)).toEqual([['move', RIFLE_A, TANK]]);
    // Whoever is in another one takes no room in this one.
    const second = field((v) => v.units.push(f0.unit(30, 'skylifter'), f0.unit(31, 'gun_buggy', { inside: 30, flags: UF.OWN | UF.INSIDE })));
    expect([30, SKYLIFTER].map((id) => second.click([RIFLE_A], id))).toEqual([['NO ROOM ABOARD'], [['enter', RIFLE_A]]]);
    // An ally's: what is in it only the ally knows. An enemy's is a target for whoever can hit it.
    const theirs = (owner: number) => field((v) => v.units.push(f0.unit(30, 'skylifter', { owner, flags: UF.AIR, inside: 0 }), f0.unit(31, 'rocket_trooper')));
    expect(theirs(ALLY).click([RIFLE_A], 30)).toEqual([['enter', RIFLE_A]]);
    expect(theirs(1).click([RIFLE_A, 31], 30)).toEqual([['attack', RIFLE_A, 31]]);
  });

  it('by the same rules as the simulation, for every kind of unit and every place', () => {
    const sim = testSim({ factions: ['bulwark', 'plunder', PLAIN] });
    const w = sim.world;
    weaponsFree(w);
    w.players[2].team = 0;
    const who = ['rifleman', 'engineer', 'mortar_team', 'gun_buggy', 'battle_tank', 'harvester', 'skylifter', 'kraken'].map((def, i) => {
      const u = spawnUnit(w, def, 0, 0, 0);
      placeUnit(u, 118, 118 + i);
      return u;
    });
    const places: (Structure | Unit)[] = [];
    let x = 122;
    for (const def of ['keep', 'keep_tower', 'bastion_large_copper_wall', 'bastion_copper_wall', 'barracks']) {
      for (const owner of [-1, 0, 1, 2]) places.push(addStructure(w, def, owner, x, 112, 0, owner === 2 ? 'building' : 'active'), addStructure(w, def, owner, x, 116, 0, 'active'));
      x += 4;
    }
    for (const def of ['skylifter', 'kraken', 'gun_buggy']) {
      for (const owner of [0, 1, 2]) {
        const u = spawnUnit(w, def, owner, 0, 0);
        placeUnit(u, 122 + owner, 124);
        places.push(u);
      }
    }
    // Men of an enemy in one that is nobody's, and of an ally in another.
    const ruins = places.filter((e): e is Structure => e.kind === 'structure' && e.owner < 0 && e.def === 'keep');
    [1, 2].forEach((pid, i) => {
      const u = spawnUnit(w, 'rifleman', pid, 0, 0);
      u.inside = ruins[i].id;
      ruins[i].garrison.push(u.id);
    });
    see(w);
    const view = buildView(w, 0, createViewerState(w, 0));
    const c = world(view, [0, 1, 0]);
    let yes = 0;
    for (const u of [...who, w.units.get(w.players[0].commanderId)!]) {
      for (const e of places) {
        if (!c.units.has(e.id) && !c.structures.has(e.id)) continue;
        const can = canGetIn(c, c.units.get(u.id)!, e.id);
        expect(can, `${u.def} into ${e.def} of ${e.owner}`).toBe(canBoard(w, u, e));
        if (can) yes++;
      }
    }
    expect(yes).toBeGreaterThan(20);
    expect(canGetIn(c, c.units.get(who[0].id)!, who[0].id)).toBe(false);
  });

  it('Linesmen mend a damaged vehicle of their side; the others come along (§15.5)', () => {
    const [MAN, HURT, WHOLE, GUNSHIP] = [30, 31, 32, 33];
    const f = field((v) => v.units.push(
      f0.unit(MAN, 'linesman'), f0.unit(HURT, 'battle_tank', { hp: 300, maxHp: 750 }), f0.unit(WHOLE, 'battle_tank'),
      f0.unit(GUNSHIP, 'gunship', { hp: 100, maxHp: 600, flags: UF.OWN | UF.SELECTABLE | UF.AIR }),
    ));
    expect(f.click([MAN], HURT)).toEqual([['repair', MAN]]);
    expect(f.transport.sent[0]).toEqual({ t: 'repair', units: [MAN], target: HURT, queue: false });
    expect(f.click([MAN, RIFLE_A, TANK], HURT)).toEqual([['repair', MAN], ['move', RIFLE_A, TANK]]);
    // The one that is to be mended stays where it is.
    expect(f.click([MAN, HURT], HURT)).toEqual([['repair', MAN]]);
    f.click([MAN, RIFLE_A], HURT, { queue: true });
    expect(f.transport.sent.map((c) => 'queue' in c && c.queue)).toEqual([true, true]);
    // Nothing to mend, nothing they can mend, nobody who can, or sent there on purpose.
    for (const [ids, target, more] of [[[MAN], WHOLE, {}], [[MAN], GUNSHIP, {}], [[RIFLE_A], HURT, {}], [[MAN], HURT, { forceMove: true }]] as const) {
      expect(f.click([...ids], target, more)).toEqual([['move', ...ids]]);
    }
    // An ally's as well.
    const g = field((v) => v.units.push(f0.unit(MAN, 'linesman'), f0.unit(HURT, 'battle_tank', { owner: ALLY, hp: 300, maxHp: 750, flags: UF.ALLY })));
    expect(g.click([MAN], HURT)).toEqual([['repair', MAN]]);
  });

  it('by the same rules as the simulation, for every kind of unit', () => {
    const sim = testSim({ factions: ['voltwrights', 'plunder', PLAIN] });
    const w = sim.world;
    weaponsFree(w);
    w.players[2].team = 0;
    const men = ['linesman', 'rifleman', 'test_mender'].map((def, i) => {
      const u = spawnUnit(w, def, 0, 0, 0);
      placeUnit(u, 118, 118 + i);
      return u;
    });
    const all = allUnitDefs().flatMap((d, i) => [0, 1, 2].flatMap((owner) => [0, 1].map((whole) => {
      const u = spawnUnit(w, d.id, owner, 0, 0);
      placeUnit(u, 100 + (i % 30), 112 + 2 * owner + whole);
      if (!whole) u.hp = Math.floor(u.maxHp / 2);
      return u;
    })));
    see(w);
    const c = world(buildView(w, 0, createViewerState(w, 0)), [0, 1, 0]);
    let yes = 0;
    for (const t of all) {
      if (!c.units.has(t.id)) continue;
      const can = men.map((u) => canMend(c, c.units.get(u.id)!, c.units.get(t.id)!));
      expect(can, `${t.def} of ${t.owner}, ${t.hp}/${t.maxHp}`).toEqual(men.map((u) => t.hp < t.maxHp && mends(w, u, t)));
      if (can[0]) yes++;
    }
    expect(yes).toBeGreaterThan(20);
    const self = { ...c.units.get(men[2].id)!, hp: 1 };
    expect([canMend(c, self, self), canMend(c, self, { ...self, id: 999 })]).toEqual([false, true]);
  });

  it('nobody is sent to shoot at what none of them can hit: the player is told why', () => {
    const [ROOK, CROW, SHIP, FOE] = [30, 31, 32, 33];
    const f = field((v) => v.units.push(
      f0.unit(ROOK, 'rook'), f0.unit(CROW, 'stormcrow', { flags: UF.OWN | UF.SELECTABLE | UF.AIR }),
      f0.unit(SHIP, 'gunship', { owner: 1, flags: UF.HOSTILE | UF.AIR }), f0.unit(FOE, 'battle_tank', { owner: 1, flags: UF.HOSTILE }),
    ));
    for (const more of [{}, { queue: true }, { forceFire: true }]) {
      expect(f.click([TANK, RIFLE_A, CROW], SHIP, more)).toEqual(["CAN'T HIT AIRCRAFT"]);
      expect([f.click([ROOK], FOE, more), f.click([ROOK], ENEMY_BARRACKS, more)]).toEqual([['ONLY HITS AIRCRAFT'], ['ONLY HITS AIRCRAFT']]);
      expect(f.click([CROW], ENEMY_BARRACKS, more)).toEqual(["CAN'T HIT BUILDINGS"]);
      // With somebody who can, all of them have the order: the simulation sees to who goes along.
      for (const [ids, target] of [[[ROOK], SHIP], [[TANK, ROOK], SHIP], [[TANK, ROOK], FOE], [[CROW], FOE], [[CROW, ROOK, RIFLE_A], ENEMY_BARRACKS]] as const) {
        expect(f.click([...ids], target, more)).toEqual([['attack', ...ids]]);
      }
    }
    // Sent there on purpose, they go; and what lies under it they fetch.
    expect(f.click([TANK], SHIP, { forceMove: true })).toEqual([['move', TANK]]);
    f.push((v) => {
      const s = v.units.find((u) => u.id === SHIP)!;
      v.pickups = [{ id: 200, kind: 'wreck', x: s.x, y: s.y, beacon: false, relic: false, claim: 0, landTick: 0 }];
    });
    expect([f.click([TANK], SHIP), f.click([ROOK], SHIP)]).toEqual([[['claim', TANK]], [['attack', ROOK]]]);
    f.push((v) => (v.pickups = []));
    // So with the button or the key for it, on the ground too; then the mode is over, as when they fire.
    const fire = (ids: number[], target: number) => {
      f.client.intents.emit({ t: 'SetMode', mode: 'force_fire' });
      const says = f.click(ids, target);
      return [...says, f.st.mode];
    };
    expect([fire([TANK], SHIP), fire([ROOK], FOE), fire([TANK], FOE)]).toEqual([["CAN'T HIT AIRCRAFT", 'normal'], ['ONLY HITS AIRCRAFT', 'normal'], [['attack', TANK], 'normal']]);
    const ground = (ids: number[]) => {
      f.st.selection = new Set(ids);
      f.transport.sent.length = f.st.alerts.length = 0;
      f.client.intents.emit({ t: 'Command', x: 500, y: 500, forceFire: true });
      return [...f.transport.sent.map((c) => c.t), ...f.st.alerts.map((a) => alertText(a.kind))];
    };
    expect([ground([ROOK]), ground([TANK, ROOK]), ground([CROW]), ground([HARVESTER])]).toEqual([['ONLY HITS AIRCRAFT'], ['attack_ground'], ['attack_ground'], ['UNARMED']]);
    // On your own by force, whatever is the matter with it.
    f.push((v) => (v.structures = v.structures.map((s) => (s.id === BARRACKS ? { ...s, flags: s.flags | SF.PRIMARY } : s))));
    expect(f.click([TANK], BARRACKS, { forceFire: true })).toEqual([['attack', TANK]]);
  });

  it('by the same rules as the simulation, for every kind of unit and of target', () => {
    const sim = testSim({ factions: ['voltwrights', 'plunder'] });
    const w = sim.world;
    weaponsFree(w);
    const stand = (def: string, owner: number, x: number, y: number) => {
      const u = spawnUnit(w, def, owner, 0, 0);
      placeUnit(u, x, y);
      u.fx.scripted = true;
      return u;
    };
    const own = allUnitDefs().filter((d) => !d.flags?.includes('commander')).map((d, i) => stand(d.id, 0, 100 + 2 * (i % 20), 104 + 2 * Math.floor(i / 20)));
    const at = (def: string, x: number) => addStructure(w, def, 1, x, 116, 0, 'active');
    const targets: (Structure | Unit)[] = [
      ...['gunship', 'stormcrow', 'strike_jet', 'rifleman', 'gun_buggy', 'battle_tank', 'commander_t1'].map((def, i) => stand(def, 1, 100 + 3 * i, 113)),
      at('barracks', 100), at('copper_wall', 106), at('tank_trap', 110),
    ];
    for (const t of targets) t.hp = t.maxHp = 90_000;
    see(w);
    const c = world(buildView(w, 0, createViewerState(w, 0)), [0, 1]);
    const seen = { yes: 0, no: new Set<string>() };
    for (const t of targets) {
      const v = c.units.get(t.id) ?? c.structures.get(t.id);
      if (!v) throw new Error(`${t.def} isn't in sight`);
      for (const u of own) {
        u.order = null;
        u.queue.length = 0;
        sim.command(0, { t: 'attack', units: [u.id], target: t.id, queue: false });
      }
      sim.step();
      for (const u of own) {
        const why = attackRefusal([c.units.get(u.id)!], v);
        expect(why === '', `${u.def} at ${t.def}: ${why}`).toBe((u.order as { k: string } | null)?.k === 'attack');
        if (why) seen.no.add(why);
        else seen.yes++;
      }
    }
    expect(seen.yes).toBeGreaterThan(200);
    expect([...seen.no].sort()).toEqual(["CAN'T HIT AIRCRAFT", "CAN'T HIT BUILDINGS", 'ONLY HITS AIRCRAFT', 'UNARMED']);
  });

  it('units without a weapon go there: an order to attack would mean nothing to them', () => {
    const f = field();
    expect(f.click([HARVESTER, SKYLIFTER], ENEMY_BARRACKS)).toEqual([['move', HARVESTER, SKYLIFTER]]);
    expect(f.click([HARVESTER, RIFLE_A], ENEMY_BARRACKS)).toEqual([['attack', HARVESTER, RIFLE_A]]);
  });

  it('what was there before goes on as it was', () => {
    const f = field();
    expect(f.click([HARVESTER, RIFLE_A], CORE)).toEqual([['move', HARVESTER, RIFLE_A]]);
    expect(f.click([RIFLE_A], ENEMY_BARRACKS)).toEqual([['attack', RIFLE_A]]);
    expect(unitDef('engineer').flags).toContain('canCapture');
  });
});
