// What abilities put up in the field, shown before it stands there (§15.6, §9.1, D-CLIENT-56): Raise Rampart and a Sapper's
// rows, checked against the simulation itself, and so is what Overcharge takes (§15.5); and your ship's own abilities (Q and E)
// as the controller aims them.
import '@fallpoint/shared';
import { COMMANDER_FLARE, PX_PER_TILE, Rng, SUB_PER_PX, SUB_PER_TILE, T, TICK_RATE, allStructureDefs, allUnitDefs, factionDef, unitDef, type FactionId } from '@fallpoint/shared';
import { UF, buildMatchInfo, buildView, createViewerState, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { castAbility } from '@fallpoint/shared/sim/abilities';
import { deploy } from '@fallpoint/shared/sim/deploy';
import { placeBuilt } from '@fallpoint/shared/sim/systems/construction';
import type { Structure, StructureState, Unit, World } from '@fallpoint/shared/sim/types';
import { addRevealer } from '@fallpoint/shared/sim/visibility';
import { addStructure, areEnemies, removeStructure } from '@fallpoint/shared/sim/world';
import { PLAIN, moveCore, rich, run, see } from '@fallpoint/shared/sim/__tests__/helpers';
import { FX, FY, dummy, sortie, unit } from '@fallpoint/shared/sim/__tests__/plunder_helpers';
import { describe, expect, it } from 'vitest';
import { BARRACKS, COMMANDER, HARVESTER, RIFLE_B, setup } from '../../input/__tests__/helpers';
import { aimCheck, aimState, aimStatus, aimTitle, type AimPreview, type AimTarget, type AimWorld } from '../aim';
import type { AbilitySlot, Intent } from '../intents';
import { setSelection } from '../state';

const Q: AimTarget = { kind: 'ship', slot: 0, relic: '', ability: factionDef('bulwark').commander.signature };
const E: AimTarget = { kind: 'ship', slot: 0, relic: '', ability: COMMANDER_FLARE };
const OVERCHARGE: AimTarget = { kind: 'ship', slot: 0, relic: '', ability: factionDef('voltwrights').commander.signature };
/** What a Sapper puts up: Z = walls, X = Tank Traps, C = a mine. */
const sapper = (slot: 'Z' | 'X' | 'C', ...us: Unit[]): AimTarget => ({ kind: 'ability', slot: 0, relic: '', ability: unitDef('sapper').abilities.find((a) => a.hotkeySlot === slot)!, units: us.map((u) => u.id) });

/** World px of a spot so many tiles from the middle of the field. */
const px = (dx: number) => (FX + dx) * PX_PER_TILE;
const py = (dy: number) => (FY + dy) * PX_PER_TILE;
const sub = (p: number) => Math.round(p * SUB_PER_PX);

/** Your ship (Bulwark's, if nothing else is said) in the middle of an open field, with everything on board, and what your client sees. */
function field(factions: FactionId[] = ['bulwark', PLAIN]) {
  const { sim, w, ship } = sortie(true, { factions });
  rich(w);
  const look = (): AimWorld & { view: ReturnType<typeof buildView> } => {
    const view = buildView(w, 0, createViewerState(w, 0));
    return {
      info: buildMatchInfo(w, 0), view, fog: view.fog, me: 0,
      relation: (owner) => (owner < 0 ? 'neutral' : owner === 0 ? 'own' : areEnemies(w, 0, owner) ? 'enemy' : 'ally'),
      now: () => 0,
      interpolatedPos: (id) => {
        const u = view.units.find((x) => x.id === id);
        return u ? { x: u.x / SUB_PER_PX, y: u.y / SUB_PER_PX } : null;
      },
      commander: () => view.units.find((u) => u.flags & UF.COMMANDER && u.owner === 0),
    };
  };
  return { sim, w, ship, look, p: w.players[0] };
}

const tile = (q: { tx: number; ty: number }) => [q.tx - FX, q.ty - FY];
/** The pieces that will stand, in tiles from the middle of the field. */
const stands = (p: AimPreview) => p.pieces.filter((q) => q.ok).map(tile);
/** What the aim strip says. */
const says = (w: AimWorld, t: AimTarget, x = NaN, y = NaN) => {
  const a = aimState(t);
  aimCheck(w, a, x, y, a.preview);
  return aimStatus(a, w.view);
};
const walls = (w: World) => [...w.structures.values()].filter((s) => s.owner === 0 && s.fx.fieldWork);

describe('what an ability puts up, piece by piece', () => {
  it('Raise Rampart: five walls across the way from your ship, no further off than it reaches', () => {
    const { look } = field();
    const p = aimCheck(look(), Q, px(6.5), py(0));
    expect(p).toMatchObject({ has: true, ok: true, reason: '', x: px(6.5), y: py(0) });
    expect(p.pieces.map((q) => [q.def, q.ok, ...tile(q)])).toEqual([[0], [-1], [1], [-2], [2]].map(([dy]) => ['bastion_copper_wall', true, 6, dy]));
    const far = aimCheck(look(), Q, px(0), py(-30), p);
    expect([far.ok, far.x, far.y]).toEqual([true, px(0), py(-8)]);
    expect(stands(far)).toEqual([[0, -8], [-1, -8], [1, -8], [-2, -8], [2, -8]]);
  });

  it('a Sapper\'s row lies across the way from the one who goes: ready, not on another errand already, then the nearest', () => {
    const { sim, w, look } = field();
    const [west, north] = [unit(w, 'sapper', 0, -3.5, 0.5), unit(w, 'sapper', 0, 0.5, -5.5)];
    const upright = [[0, 0], [0, -1], [0, 1]]; // for somebody who comes from the west
    const flat = [[0, 0], [-1, 0], [1, 0]]; // from the north
    const row = (...us: Unit[]) => stands(aimCheck(look(), sapper('Z', ...us), px(0.5), py(0.5)));
    expect(row(west, north)).toEqual(upright);
    expect(row(north)).toEqual(flat);
    west.abilityReady.field_wall = w.tick + 100;
    expect(row(west, north)).toEqual(flat);
    west.abilityReady = {};
    sim.command(0, { t: 'ability', units: [west.id], ability: 'field_wall', x: (FX - 9) * SUB_PER_TILE, y: FY * SUB_PER_TILE });
    sim.step();
    expect(row(west, north)).toEqual(flat);
    sim.command(0, { t: 'ability', units: [north.id], ability: 'field_traps', x: FX * SUB_PER_TILE, y: (FY - 9) * SUB_PER_TILE });
    sim.step();
    expect(row(west, north)).toEqual(upright); // both are: the nearest
  });

  it('shows what can\'t stand there, and says why if nothing can', () => {
    const { w, look } = field();
    placeBuilt(w, 'copper_wall', 0, FX + 5, FY - 1);
    dummy(w, 'rifleman', 5.5, 1.5);
    see(w);
    const p = aimCheck(look(), Q, px(5.5), py(0));
    expect(p).toMatchObject({ ok: true, reason: '' });
    expect(p.pieces.map((q) => [tile(q)[1], q.ok, q.reason])).toEqual([[0, true, null], [-1, false, 'Blocked by a structure'], [1, false, 'Units in the way'], [-2, true, null], [2, true, null]]);
    expect(says(look(), Q, px(5.5), py(0))).toEqual({ text: '3 OF 5 COPPER WALLS: 13.5 COPPER', tone: 'good' });
    // The reason is that of the piece in the middle, not of the one at the end.
    for (const dy of [-2, 0, 1]) addStructure(w, 'copper_wall', 1, FX + 5, FY + dy, 0, 'active');
    dummy(w, 'rifleman', 5.5, 2.5);
    see(w);
    const none = aimCheck(look(), Q, px(5.5), py(0));
    expect(none).toMatchObject({ ok: false, reason: 'BLOCKED BY A STRUCTURE' });
    expect(none.pieces.at(-1)!.reason).toBe('Units in the way');
    const men = unit(w, 'sapper', 0, 4.5, 1.5);
    expect(says(look(), sapper('C', men), px(5.5), py(1.5))).toEqual({ text: 'BLOCKED BY A STRUCTURE', tone: 'bad' });
  });

  it('as many as there is enough for, from the middle on, and what they cost', () => {
    const { w, look, p } = field();
    const at = (copper: number) => {
      p.materials.copper = copper * 1000;
      return [stands(aimCheck(look(), Q, px(6.5), py(0))).length, says(look(), Q, px(6.5), py(0)).text];
    };
    expect(at(22.5)).toEqual([5, '5 COPPER WALLS: 22.5 COPPER']);
    expect(at(22)).toEqual([4, '4 OF 5 COPPER WALLS: 18 COPPER']);
    expect(at(4.5)).toEqual([1, '1 OF 5 COPPER WALLS: 4.5 COPPER']);
    expect(at(4)).toEqual([0, 'NEEDS 4.5 COPPER']);
    const men = unit(w, 'sapper', 0, 5.5, 0.5);
    expect(says(look(), sapper('X', men), px(6.5), py(0)).text).toBe('3 TANK TRAPS: 9 IRON');
    expect(says(look(), sapper('C', men), px(6.5), py(0)).text).toBe('LANDMINE: 10 IRON + 5 COAL');
  });

  it('auto-buy pays with cash what is missing', () => {
    const { sim, w, look, p } = field();
    placeBuilt(w, 'exchange', 0, 66, 60);
    p.autoBuy = true;
    p.materials.copper = 6000;
    sim.step();
    expect(look().view.you.trade!.buy.copper).toBe(1500);
    expect(says(look(), Q, px(6.5), py(0)).text).toBe('5 COPPER WALLS: 22.5 COPPER (AUTO-BUY $25)');
    p.cash = 13_000;
    expect(says(look(), Q, px(6.5), py(0)).text).toBe('3 OF 5 COPPER WALLS: 13.5 COPPER (AUTO-BUY $12)');
  });

  it('no more mines than you may have', () => {
    const { w, look } = field();
    const men = unit(w, 'sapper', 0, 5.5, 0.5);
    for (let i = 0; i < 29; i++) placeBuilt(w, 'landmine', 0, FX - 20 + i, FY + 10);
    expect(aimCheck(look(), sapper('C', men), px(6.5), py(0)).ok).toBe(true);
    placeBuilt(w, 'landmine', 0, FX + 9, FY + 10);
    expect(aimCheck(look(), sapper('C', men), px(6.5), py(0))).toMatchObject({ ok: false, reason: 'LIMIT REACHED' });
  });
});

describe('the preview and the simulation agree', () => {
  /** A field with everything that may be in the way, an enemy Core not far to the east. */
  function front() {
    const f = field();
    const { sim, w } = f;
    moveCore(w, 1, FX + 16, FY - 2);
    for (const [dx, dy, t] of [[-6, -3, T.Cliff], [-6, -2, T.Cliff], [-5, -2, T.DeepWater], [3, 4, T.DeepWater], [4, 4, T.DeepWater], [-2, 5, T.Forest]] as const) w.map.terrain[(FY + dy) * w.map.width + FX + dx] = t;
    w.map.version++;
    for (const [def, owner, dx, dy, state] of [
      ['copper_wall', 0, 0, -5, 'active'],
      ['spark', 1, 4, -3, 'active'],
      ['landmine', 0, -3, 3, 'active'],
      ['copper_wall', 0, 2, 2, 'plan'],
      ['derrick', -1, -8, 1, 'active'],
    ] as const) addStructure(w, def, owner, FX + dx, FY + dy, 0, state);
    const men = [[0, -4.5, 0.5], [0, 1.5, -3.5], [1, 2.5, -1.5], [1, -1.5, 6.5]].map(([pid, dx, dy]) => dummy(w, 'rifleman', dx, dy, pid));
    for (const [owner, dx, dy, facing] of [[0, -1.5, -7.5, 0], [1, 5.5, 1.5, 0]]) {
      const u = dummy(w, 'rampart_walker', dx, dy, owner);
      u.facing = facing;
      deploy(w, u, true);
    }
    addRevealer(w, 0, FX * SUB_PER_TILE, FY * SUB_PER_TILE, 30, 1_000_000, true);
    run(sim, 30);
    const at = men.map((u) => ({ u, x: u.x, y: u.y }));
    /** Everybody back where they were, what has been put up away, and the ship ready again. */
    const reset = () => {
      for (const s of walls(w)) removeStructure(w, s);
      for (const { u, x, y } of at) Object.assign(u, { x, y });
      rich(w);
      for (const u of w.units.values()) u.abilityReady = {};
      sim.step();
    };
    return { ...f, reset };
  }

  it('on every wall of Raise Rampart, wherever the ship is and the cursor points', () => {
    const { sim, w, ship, look, p, reset } = front();
    const rng = new Rng(5);
    const seen = new Set<number>();
    const why = new Set<string>();
    for (let i = 0; i < 150; i++) {
      reset();
      ship.x = sub(px(rng.range(-60, 60) / 10));
      ship.y = sub(py(rng.range(-60, 60) / 10));
      if (i % 3 === 0) p.materials.copper = rng.range(0, 24_000);
      const shown = aimCheck(look(), Q, px(rng.range(-130, 130) / 10), py(rng.range(-130, 130) / 10));
      sim.command(0, { t: 'cmdr_ability', slot: 'Q', x: sub(shown.x), y: sub(shown.y) });
      const told = sim.step().flatMap((e) => (e.t === 'alert' && e.kind.startsWith('placement:') ? [e.kind.slice(10).toUpperCase()] : []));
      expect(walls(w).map(tile), `try ${i}`).toEqual(stands(shown));
      expect(shown.ok, `try ${i}`).toBe(walls(w).length > 0);
      if (told.length) expect([shown.reason], `try ${i}`).toEqual(told);
      seen.add(stands(shown).length);
      for (const q of shown.pieces) if (q.reason) why.add(q.reason);
      if (!shown.ok) why.add(shown.reason);
    }
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    for (const r of ['Blocked terrain', 'Blocked by a structure', 'Overlaps a plan', 'Units in the way', 'Too close to an enemy Core', 'NEEDS 4.5 COPPER']) expect(why).toContain(r);
  });

  it('on a Sapper\'s row, which goes up when it gets there', () => {
    const { sim, w, look, reset } = front();
    const rng = new Rng(8);
    let walked = 0;
    for (let i = 0; i < 24; i++) {
      reset();
      const men = [0, 1].map(() => unit(w, 'sapper', 0, rng.range(-39, 19) / 10, rng.range(-15, 15) / 10));
      const t = sapper(i % 2 ? 'Z' : 'X', ...men);
      const shown = aimCheck(look(), t, px(rng.range(-50, 30) / 10), py(rng.range(-30, 40) / 10));
      sim.command(0, { t: 'ability', units: [...t.units!], ability: t.ability!.id, x: sub(shown.x), y: sub(shown.y) });
      sim.step();
      if (men.some((u) => u.fx.pendingCast)) walked++;
      for (let k = 0; k < 20 * TICK_RATE && men.some((u) => u.fx.pendingCast); k++) sim.step();
      expect(walls(w).map(tile), `try ${i}`).toEqual(stands(shown));
      for (const u of men) w.units.delete(u.id);
    }
    expect(walked).toBeGreaterThan(5);
  });
});

describe('Overcharge: the preview and the simulation agree', () => {
  const ability = OVERCHARGE.ability!;
  /** Would it take that one, by what you see and by the rules? */
  function both(f: ReturnType<typeof field>, e: Unit | Structure): [boolean, boolean] {
    f.ship.abilityReady = {};
    const shown = aimCheck(f.look(), OVERCHARGE, e.x / SUB_PER_PX, e.y / SUB_PER_PX);
    return [shown.ok && shown.target === e.id, castAbility(f.w, f.ship, ability, e.x, e.y, e.id)];
  }
  const allied = () => {
    const f = field(['voltwrights', 'bulwark', PLAIN]);
    f.w.players[2].team = 0;
    addRevealer(f.w, 0, FX * SUB_PER_TILE, FY * SUB_PER_TILE, 30, 1_000_000, true);
    return f;
  };

  it('on every unit and building there is, yours, an ally\'s, an enemy\'s and nobody\'s', () => {
    const f = allied();
    const { w } = f;
    const spots = [[0, -5, 0], [2, 5, 0], [1, 0, -5], [-1, 0, 5]] as const;
    const taken: string[] = [];
    for (const d of [...allUnitDefs(), ...allStructureDefs()]) {
      const four = spots.map(([owner, dx, dy]) => ('archetype' in d ? dummy(w, d.id, dx, dy, owner) : addStructure(w, d.id, owner, FX + dx - 1, FY + dy - 1, 0, 'active')));
      see(w);
      const got = four.map((e) => both(f, e));
      for (const [k, [shown, does]] of got.entries()) expect(shown, `${d.id} of ${spots[k][0]}`).toBe(does);
      expect(got.map(([shown]) => shown).slice(2), d.id).toEqual([false, false]);
      if (got[0][0]) taken.push(d.id);
      for (const e of four) {
        if (e.kind === 'unit') w.units.delete(e.id);
        else removeStructure(w, e);
      }
    }
    for (const id of ['rifleman', 'harvester', 'constructor_drone', 'linesman', 'aegis_drone', 'barracks', 'spark', 'foundry', 'wind_turbine', 'mechanical_drill', 'core']) expect(taken).toContain(id);
    for (const id of ['commander_t1', 'skylifter', 'copper_wall', 'power_node', 'battery', 'depot']) expect(taken).not.toContain(id);
  });

  it('only on finished buildings', () => {
    const f = allied();
    const states: StructureState[] = ['plan', 'building', 'active', 'selling', 'packed'];
    const got = states.map((state) => {
      const s = addStructure(f.w, 'spark', 0, FX + 3, FY, 0, state);
      see(f.w);
      const is = both(f, s);
      removeStructure(f.w, s);
      return is;
    });
    expect(got).toEqual(states.map((state) => [state === 'active', state === 'active']));
  });

  it('as far as the ship reaches', () => {
    const f = allied();
    const { w, ship } = f;
    const rng = new Rng(3);
    const tank = dummy(w, 'battle_tank', -4, 0, 0);
    const plant = addStructure(w, 'war_factory', 0, FX + 4, FY, 0, 'active');
    see(w);
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      ship.x = sub(px(rng.range(-150, 150) / 10));
      ship.y = sub(py(rng.range(-110, 110) / 10));
      for (const e of [tank, plant]) {
        const [shown, does] = both(f, e);
        expect(shown, `try ${i}, ${e.def}`).toBe(does);
        seen.add(`${e.def} ${does}`);
      }
    }
    expect([...seen].sort()).toEqual(['battle_tank false', 'battle_tank true', 'war_factory false', 'war_factory true']);
  });
});

describe('your ship\'s own abilities (Q and E)', () => {
  it('a Flare comes down as far off as it goes', () => {
    const { look } = field();
    expect(aimCheck(look(), E, px(12), py(5))).toMatchObject({ ok: true, x: px(12), y: py(5), pieces: [] });
    expect(aimCheck(look(), E, px(33), py(0))).toMatchObject({ ok: true, x: px(20), y: py(0) });
    expect(aimCheck(look(), E, px(-300), py(0))).toMatchObject({ ok: true, x: px(-20) });
  });

  it('isn\'t for beyond the edge of the map', () => {
    const { ship, look } = field();
    ship.x = 3 * SUB_PER_TILE;
    expect(aimCheck(look(), E, -40, ship.y / SUB_PER_PX)).toMatchObject({ ok: false, reason: 'OFF THE MAP' });
  });

  it('waits for the ship and for its time', () => {
    const { ship, look, p, w } = field();
    const blocked = (t: AimTarget) => aimCheck(look(), t, px(3), py(0)).blocked;
    expect([blocked(Q), blocked(E)]).toEqual(['', '']);
    ship.abilityReady.flare = w.tick + 7 * TICK_RATE;
    expect([blocked(Q), blocked(E)]).toEqual(['', 'READY IN 0:07']);
    ship.abilityReady = { raise_rampart: w.tick + 70 * TICK_RATE };
    expect([blocked(Q), blocked(E)]).toEqual(['READY IN 1:10', '']);
    p.commanderRespawnTick = w.tick + 100;
    expect([blocked(Q), blocked(E)]).toEqual(['YOUR SHIP IS DOWN', 'YOUR SHIP IS DOWN']);
  });

  it('has its own words', () => {
    const { look } = field();
    expect([aimTitle(Q), says(look(), Q)]).toEqual(['RAISE RAMPART', { text: 'PICK A SPOT', tone: 'text' }]);
    expect([aimTitle(E), says(look(), E).text, says(look(), E, px(2), py(0)).text]).toEqual(['FLARE', 'PICK A SPOT', 'REVEALS RADIUS 8 FOR 6S']);
  });
});

// ------------------------------------------------------------------------------------------ keys, buttons, fingers
const PREY = 110;
const tpx = (t: number) => t * PX_PER_TILE + 8;

/** The input fixture (your ship at tile 10, 10 looks east) with the ship of that faction and copper on board. */
function bridge(o: { layout?: 'desktop' | 'phone'; faction?: FactionId } = {}) {
  const f = setup({ controller: true, layout: o.layout });
  const { client, st } = f;
  client.info!.players[0].faction = o.faction ?? 'bulwark';
  const push = (edit: (v: ViewSnapshot) => void) => {
    const last = client.view!;
    const v: ViewSnapshot = { ...last, tick: last.tick + 1, events: [], units: last.units.map((u) => ({ ...u })), structures: [...last.structures], you: { ...last.you } };
    edit(v);
    f.transport.views.emit(v);
    f.clock.t += 500;
    client.beginFrame(f.clock.t);
  };
  push((v) => (v.you.materials = { ...v.you.materials, copper: 1_000_000 }));
  const hover = (tx: number, ty: number) => Object.assign(st.hover, { wx: tpx(tx), wy: tpx(ty), overHud: false });
  const press = (slot: AbilitySlot, hold: boolean | undefined, tx?: number, ty?: number) => {
    if (tx !== undefined) hover(tx, ty!);
    client.intents.emit({ t: 'Ability', slot, hold, ...(tx === undefined ? {} : { x: tpx(tx), y: tpx(ty!) }) });
  };
  return {
    ...f, push, hover,
    frame: () => f.ctl!.update(f.clock.t, 16),
    emit: (i: Intent) => client.intents.emit(i),
    sent: () => f.transport.sent.filter((c) => c.t !== 'camera' && c.t !== 'cmdr'),
    /** A key with the cursor over that tile, a button (without one); a key held down there; let go there. */
    tap: (slot: AbilitySlot, tx?: number, ty?: number) => press(slot, undefined, tx, ty),
    down: (slot: AbilitySlot, tx?: number, ty?: number) => press(slot, true, tx, ty),
    up: (slot: AbilitySlot, tx?: number, ty?: number) => press(slot, false, tx, ty),
    row: () => st.aim!.preview.pieces.filter((q) => q.ok).map((q) => [q.tx, q.ty]),
    alerts: () => st.alerts.map((a) => a.kind),
  };
}
const go = (slot: 'Q' | 'E', tx: number, ty: number) => ({ t: 'cmdr_ability', slot, x: tpx(tx) * SUB_PER_PX, y: tpx(ty) * SUB_PER_PX, target: undefined });
const broke = (v: ViewSnapshot) => (v.you.materials = { ...v.you.materials, copper: 0 });

describe('controller: what your ship does (Q and E)', () => {
  it('a key uses it at the cursor, no further off than it reaches', () => {
    const f = bridge();
    f.tap('Q', 14, 10);
    f.tap('E', 30, 10);
    f.tap('Q', 40, 10);
    expect(f.sent()).toEqual([go('Q', 14, 10), go('E', 30, 10), go('Q', 18, 10)]);
    expect(f.st.mode).toBe('normal');
    expect(f.st.markers.at(-1)).toMatchObject({ kind: 'ping', x: tpx(18), y: tpx(10) });
  });

  it('where it can\'t go the key aims instead, and the next click is the spot', () => {
    const f = bridge();
    f.push(broke);
    f.tap('Q', 14, 10);
    expect(f.sent()).toEqual([]);
    expect(f.st.aim).toMatchObject({ kind: 'ship', ability: { id: 'raise_rampart' }, at: null, preview: { ok: false, reason: 'NEEDS 6 COPPER' }, denied: 0 });
    f.tap('Q', 14, 10);
    expect(f.st.aim!.denied).toBe(f.clock.t);
    f.push((v) => (v.you.materials = { ...v.you.materials, copper: 100_000 }));
    f.emit({ t: 'AimFire', x: tpx(10), y: tpx(6) });
    expect(f.sent()).toEqual([go('Q', 10, 6)]);
    expect(f.st.aim).toBeNull();
  });

  it('its button always aims; the row turns with the cursor', () => {
    const f = bridge();
    f.st.hover.overHud = true;
    f.tap('Q');
    expect(f.sent()).toEqual([]);
    expect(f.st.aim).toMatchObject({ kind: 'ship', at: null, preview: { has: false } });
    f.hover(14, 10);
    f.frame();
    expect(f.row()).toEqual([[14, 10], [14, 9], [14, 11], [14, 8], [14, 12]]);
    f.hover(10, 14);
    f.frame();
    expect(f.row()).toEqual([[10, 14], [9, 14], [11, 14], [8, 14], [12, 14]]);
    // The Flare's takes its place.
    f.st.hover.overHud = true;
    f.tap('E');
    expect(f.st.aim).toMatchObject({ kind: 'ship', ability: { id: 'flare' } });
    f.emit({ t: 'Cancel' });
    expect([f.st.aim, f.st.mode, f.sent()]).toEqual([null, 'normal', []]);
  });

  it('touch: it starts ahead of the ship, and its button again uses it there', () => {
    const f = bridge({ layout: 'phone' });
    f.st.camera.x = tpx(10);
    f.st.camera.y = tpx(10);
    f.tap('Q');
    expect(f.st.aim).toMatchObject({ at: { x: tpx(14), y: tpx(10) }, preview: { ok: true } });
    f.tap('Q');
    expect(f.sent()).toEqual([go('Q', 14, 10)]);
    // To the south now, and a Flare further off, but well in the picture (it shows 11 tiles up and down).
    f.push((v) => (v.units.find((u) => u.id === COMMANDER)!.facing = 4));
    f.tap('E');
    expect(f.st.aim!.at!.x).toBe(tpx(10));
    expect(f.st.aim!.at!.y).toBeGreaterThan(tpx(18));
    expect(f.st.aim!.at!.y).toBeLessThan(tpx(20));
    // A tap anywhere is the target.
    f.emit({ t: 'AimFire', x: tpx(12), y: tpx(7) });
    expect(f.sent().at(-1)).toEqual(go('E', 12, 7));
  });

  it('Overcharge needs somebody of yours under the cursor, or it aims', () => {
    const f = bridge({ faction: 'voltwrights' });
    const over = (tx: number, ty: number, target: number) => ({ ...go('Q', tx, ty), target });
    f.tap('Q', 14, 12);
    expect([f.sent(), f.st.aim]).toEqual([[over(14, 12, HARVESTER)], null]);
    expect(f.st.markers.at(-1)).toMatchObject({ kind: 'ping', x: tpx(14), y: tpx(12) });
    f.tap('Q', 14, 16);
    expect(f.sent()).toHaveLength(1);
    expect(f.st.aim).toMatchObject({ kind: 'ship', ability: { id: 'overcharge' }, at: null, preview: { ok: false } });
    // A click on a building uses it there. The enemy's man doesn't get it.
    f.emit({ t: 'AimFire', x: tpx(26), y: tpx(20) });
    expect(f.sent()).toHaveLength(1);
    f.emit({ t: 'AimFire', x: tpx(16), y: tpx(6) });
    expect(f.sent().at(-1)).toMatchObject({ slot: 'Q', target: BARRACKS, x: 17 * PX_PER_TILE * SUB_PER_PX, y: 5.5 * PX_PER_TILE * SUB_PER_PX });
    expect(f.st.aim).toBeNull();
  });

  it('touch: Overcharge starts on the nearest it could take and goes with it; a tap gives it to another', () => {
    const f = bridge({ layout: 'phone', faction: 'voltwrights' });
    f.st.camera.x = tpx(15);
    f.st.camera.y = tpx(12);
    f.tap('Q');
    expect(f.st.aim).toMatchObject({ at: { x: tpx(14), y: tpx(12) }, preview: { ok: true, target: HARVESTER } });
    f.push((v) => (v.units.find((u) => u.id === HARVESTER)!.x = tpx(15) * SUB_PER_PX));
    f.frame();
    expect(f.st.aim).toMatchObject({ at: { x: tpx(15), y: tpx(12) }, preview: { ok: true, target: HARVESTER } });
    f.emit({ t: 'AimFire', x: tpx(13), y: tpx(10) });
    expect(f.sent()).toEqual([{ ...go('Q', 13, 10), target: RIFLE_B }]);
  });

  it('touch: with the ship out of the picture it starts in the middle', () => {
    const f = bridge({ layout: 'phone' });
    f.st.camera.x = tpx(45);
    f.st.camera.y = tpx(45);
    f.tap('E');
    expect(f.st.aim!.at).toEqual({ x: tpx(45), y: tpx(45) });
  });

  it('does nothing while it recharges, and says why not without the ship', () => {
    const f = bridge();
    f.push((v) => (v.you.abilities = { ...v.you.abilities, signature: 100, flare: 100 }));
    for (const slot of ['Q', 'E'] as const) {
      f.tap(slot, 14, 10);
      f.tap(slot);
      f.down(slot, 14, 10);
    }
    expect([f.sent(), f.st.aim, f.alerts()]).toEqual([[], null, []]);
    f.push((v) => {
      v.you.abilities = { ...v.you.abilities, signature: 0, flare: 0 };
      v.you.commanderRespawnTick = v.tick + 100;
    });
    f.tap('E', 14, 10);
    expect([f.sent(), f.st.aim, f.alerts()]).toEqual([[], null, ['YOUR SHIP IS DOWN']]);
  });

  it('ends with the ship', () => {
    const f = bridge();
    f.tap('Q');
    f.frame();
    expect(f.st.mode).toBe('aim');
    f.push((v) => (v.you.commanderRespawnTick = v.tick + 100));
    f.frame();
    expect([f.st.mode, f.st.aim]).toEqual(['normal', null]);
  });
});

describe('controller: a key that is held shows where it would go (D-CLIENT-56)', () => {
  it('and lets it go there', () => {
    const f = bridge();
    f.down('Q', 14, 10);
    expect(f.sent()).toEqual([]);
    expect(f.st.aim).toMatchObject({ kind: 'ship', held: 'Q', at: null });
    expect(f.row()[0]).toEqual([14, 10]);
    f.up('Q', 10, 5);
    expect(f.sent()).toEqual([go('Q', 10, 5)]);
    expect(f.st.aim).toBeNull();
  });

  it('where it can\'t go, or over the HUD, it stays aimed for a click', () => {
    const f = bridge();
    f.push(broke);
    f.down('Q', 14, 10);
    f.up('Q', 14, 10);
    expect(f.sent()).toEqual([]);
    expect(f.st.aim).toMatchObject({ held: null, denied: f.clock.t });
    const g = bridge();
    g.down('Q', 14, 10);
    g.st.hover.overHud = true;
    g.up('Q');
    expect(g.sent()).toEqual([]);
    expect(g.st.aim).toMatchObject({ held: null, denied: 0 });
    g.emit({ t: 'AimFire', x: tpx(10), y: tpx(6) });
    expect(g.sent()).toEqual([go('Q', 10, 6)]);
  });

  it('the last of several keys counts, whichever comes up first', () => {
    const f = bridge();
    f.down('Q', 14, 10);
    f.down('E', 14, 10);
    f.up('Q', 14, 10);
    expect(f.sent()).toEqual([]);
    expect(f.st.aim).toMatchObject({ held: 'E', ability: { id: 'flare' } });
    f.up('E', 14, 10);
    expect(f.sent()).toEqual([go('E', 14, 10)]);
  });

  it('calling it off leaves a window alone that was opened meanwhile', () => {
    const f = bridge();
    f.down('Q', 14, 10);
    f.st.trade = { material: 'copper' };
    f.emit({ t: 'Cancel' });
    expect([f.st.aim, f.st.mode, !!f.st.trade]).toEqual([null, 'normal', true]);
    f.emit({ t: 'Cancel' });
    expect(f.st.trade).toBeNull();
    // What waits for a click waits behind the window.
    f.tap('Q');
    f.st.trade = { material: 'copper' };
    f.emit({ t: 'Cancel' });
    expect([!!f.st.aim, f.st.trade]).toEqual([true, null]);
  });

  it('what picks its target itself goes off when the key goes down', () => {
    const f = bridge({ faction: 'plunder' });
    f.push((v) => v.units.push({ ...v.units.find((u) => u.id === HARVESTER)!, id: PREY, owner: 1, x: tpx(11) * SUB_PER_PX, y: tpx(10) * SUB_PER_PX, flags: UF.HOSTILE }));
    f.down('Q', 30, 10);
    expect(f.sent()).toMatchObject([{ t: 'cmdr_ability', slot: 'Q' }]);
    expect(f.st.aim).toBeNull();
  });

  it('shows of the selected units\' abilities one that could go there', () => {
    const f = bridge();
    const mine = (id: number, def: string, tx: number, ty: number) => (v: ViewSnapshot) => v.units.push({ ...v.units.find((u) => u.id === HARVESTER)!, id, def, x: tpx(tx) * SUB_PER_PX, y: tpx(ty) * SUB_PER_PX });
    f.push(mine(100, 'cutthroat', 12, 14));
    f.push(mine(101, 'sapper', 14, 14));
    setSelection(f.st, [100, 101]);
    f.down('Z', 18, 14);
    expect(f.st.aim).toMatchObject({ held: 'Z', ability: { id: 'field_wall' }, units: [101] });
    expect(f.row()).toEqual([[18, 14], [18, 13], [18, 15]]);
    f.up('Z'); // over the HUD it stays that one, for a click
    expect(f.st.aim).toMatchObject({ held: null, ability: { id: 'field_wall' } });
    f.down('Z', 18, 14);
    f.up('Z', 18, 14);
    expect(f.sent()).toEqual([{ t: 'ability', units: [101], ability: 'field_wall', x: tpx(18) * SUB_PER_PX, y: tpx(14) * SUB_PER_PX, target: undefined }]);
    // One without a target at the key's first touch, not twice, whoever else is there.
    f.push(mine(102, 'warden_mech', 14, 15));
    setSelection(f.st, [102]);
    f.down('Z', 18, 14);
    f.up('Z', 18, 14);
    const taunt = { t: 'ability', units: [102], ability: 'taunt' };
    expect(f.sent().slice(1)).toEqual([taunt]);
    setSelection(f.st, [101, 102]);
    f.down('Z', 18, 14);
    expect(f.sent().slice(2)).toEqual([taunt]);
    f.up('Z', 18, 14);
    expect(f.sent().slice(3)).toMatchObject([{ units: [101], ability: 'field_wall' }]);
  });

  it('what it interrupts goes on afterwards, however it ends', () => {
    const f = bridge();
    f.emit({ t: 'Build', id: 'barracks' });
    const site = f.st.placement;
    const placing = () => f.st.mode === 'place' && !!site && f.st.placement === site;
    f.down('Q', 14, 10);
    expect([f.st.mode, f.st.placement]).toEqual(['aim', null]);
    f.up('Q', 14, 10);
    expect(placing()).toBe(true);
    // Called off.
    f.down('Q', 14, 10);
    f.emit({ t: 'Cancel' });
    expect(placing()).toBe(true);
    // A second key takes the first one's place, and its aim is used by a click.
    f.push(broke);
    f.down('Q', 14, 10);
    f.up('Q', 14, 10);
    f.down('E', 14, 10);
    f.emit({ t: 'AimFire', x: tpx(20), y: tpx(10) });
    expect(placing()).toBe(true);
    expect(f.sent()).toEqual([go('Q', 14, 10), go('E', 20, 10)]);
    f.emit({ t: 'Cancel' });
    // Nothing is left of it when the ship goes down meanwhile.
    f.emit({ t: 'SetMode', mode: 'attack_move' });
    f.down('E', 14, 10);
    f.push((v) => (v.you.commanderRespawnTick = 200));
    f.frame();
    expect([f.st.mode, f.st.aim]).toEqual(['attack_move', null]);
    // What a button or a click aims takes over for good.
    f.push((v) => (v.you.commanderRespawnTick = -1));
    f.emit({ t: 'Build', id: 'barracks' });
    f.tap('E');
    f.emit({ t: 'Cancel' });
    expect([f.st.mode, f.st.placement]).toEqual(['normal', null]);
  });
});
