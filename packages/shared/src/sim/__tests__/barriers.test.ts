// Energy Barriers (§10.1, D-BUILD-15): pairs of emitters hold a beam that keeps enemies and their shots out.
import { describe, expect, it } from 'vitest';
import { DEFENSES } from '../../data/constants';
import { T } from '../../data/terrain';
import type { FactionId } from '../../data/types';
import { SUB_PER_TILE } from '../../math/fixed';
import { beams } from '../beams';
import { findPath, goalWasUnreachable, isMoving, issueMove, passable } from '../nav';
import type { Sim } from '../sim';
import { applyStatus } from '../status';
import { placeBuilt } from '../systems/construction';
import type { SimEvent, Structure, Unit, World } from '../types';
import { removeStructure, spawnUnit } from '../world';
import { benchCommander, collect, placeUnit, run, see, testSim, weaponsFree, wire } from './helpers';

const S = SUB_PER_TILE;
const mid = (t: number): number => t * S + (S >> 1);
const RAISE = DEFENSES.energyBarrierRaiseSec * 20;

/** An open field between the Cores (P0 60,60 · P1 190,190), commanders out of the way, enough power for a ring. */
function field(factions: FactionId[] = ['bulwark', 'voltwrights'], teams?: number[]) {
  const sim = testSim({ factions });
  const w = sim.world;
  if (teams) w.players.forEach((p, i) => (p.team = teams[i]));
  weaponsFree(w);
  for (const p of w.players) benchCommander(w, p.id);
  wire(w, placeBuilt(w, 'geothermal_tap', 0, 72, 60));
  return { sim, w };
}

function post(w: World, tx: number, ty: number, pid = 0): Structure {
  return wire(w, placeBuilt(w, 'energy_barrier', pid, tx, ty));
}

/** A beam across the way from west to east: emitters at (100,100) and (100,107), its tiles (100,101..106). */
function fence(sim: Sim): { a: Structure; b: Structure } {
  const a = post(sim.world, 100, 100);
  const b = post(sim.world, 100, 107);
  run(sim, RAISE + 2);
  expect(beams(sim.world)).toHaveLength(1);
  return { a, b };
}

/** Four beams around the tiles 101..106 in both directions. */
function ring(sim: Sim): Structure[] {
  const posts = [post(sim.world, 100, 100), post(sim.world, 107, 100), post(sim.world, 100, 107), post(sim.world, 107, 107)];
  run(sim, RAISE + 2);
  expect(beams(sim.world)).toHaveLength(4);
  return posts;
}

/** A unit that does nothing by itself: aimed by hand, or a mere target. */
function dummy(w: World, def: string, owner: number, tx: number, ty: number): Unit {
  const u = soldier(w, def, owner, tx, ty);
  u.fx.scripted = true;
  return u;
}

function soldier(w: World, def: string, owner: number, tx: number, ty: number): Unit {
  const u = spawnUnit(w, def, owner, 0, 0);
  placeUnit(u, tx, ty);
  return u;
}

const tileOf = (w: World, u: Unit): number => Math.floor(u.y / S) * w.map.width + Math.floor(u.x / S);
const column = (w: World, x: number, y0: number, y1: number): number[] => Array.from({ length: y1 - y0 + 1 }, (_, i) => (y0 + i) * w.map.width + x);
const fxOf = (id: string) => (ev: SimEvent) => ev.t === 'fx' && ev.id === id;

describe('Energy Barrier: when a beam stands (§10.1)', () => {
  it('rises between two powered emitters in one line, a second after they are ready', () => {
    const { sim, w } = field();
    post(w, 100, 100);
    post(w, 100, 107);
    run(sim, RAISE - 2);
    expect(beams(w)).toHaveLength(0);
    run(sim, 4);
    expect(beams(w)).toHaveLength(1);
    expect(beams(w)[0]).toMatchObject({ owner: 0, team: 0, south: true });
    expect(beams(w)[0].tiles).toEqual(column(w, 100, 101, 106));
  });

  it('announces where a beam rises and where one goes out', () => {
    const { sim, w } = field();
    const a = post(w, 100, 100);
    const b = post(w, 100, 107);
    const middle = { x: mid(100), y: 104 * S, owner: 0 };
    const up = collect(sim, RAISE + 5, fxOf('beam_up'));
    expect(up).toHaveLength(1);
    expect(up[0]).toMatchObject(middle);
    expect(beams(w)[0].since).toBe(w.tick - 5 + 1);
    a.on = false;
    const down = collect(sim, 5, fxOf('beam_down'));
    expect(down).toHaveLength(1);
    expect(down[0]).toMatchObject(middle);
    a.on = true;
    run(sim, RAISE + 5);
    b.hp = 0; // shot to pieces
    expect(collect(sim, 5, fxOf('beam_down'))).toHaveLength(1);
  });

  it('spans six tiles at most, only along a row or column, and not between neighbours', () => {
    const { sim, w } = field();
    post(w, 100, 100);
    post(w, 100, 108); // seven tiles between
    post(w, 110, 100);
    post(w, 113, 103); // diagonal
    post(w, 120, 100);
    post(w, 121, 100); // side by side
    run(sim, RAISE + 5);
    expect(beams(w)).toHaveLength(0);
  });

  it('links each emitter to the nearest one on every side, so a row of them makes a fence', () => {
    const { sim, w } = field();
    const a = post(w, 100, 100);
    const m = post(w, 100, 103);
    const b = post(w, 100, 106);
    const c = post(w, 104, 100);
    run(sim, RAISE + 2);
    const links = () => beams(w).map((x) => [x.a, x.b]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    expect(links()).toEqual([[a.id, m.id], [a.id, c.id], [m.id, b.id]]);
    // The middle one falls: the outer two are five tiles apart and take over after a second.
    removeStructure(w, m);
    run(sim, 1);
    expect(links()).toEqual([[a.id, c.id]]);
    run(sim, RAISE + 2);
    expect(links()).toEqual([[a.id, b.id], [a.id, c.id]]);
  });

  it('drops below 50% power and comes back with it', () => {
    const { sim, w } = field();
    fence(sim);
    const share = (n: number) => ((10 + 40) * 1_000_000) / (DEFENSES.energyBarrierPairPU + 8 * n);
    const hungry: Structure[] = [];
    const feed = (n: number) => {
      while (hungry.length < n) hungry.push(wire(w, placeBuilt(w, 'locator_array', 0, 20 + 4 * hungry.length, 40)));
      run(sim, 2);
      expect(hungry[0].satisfaction).toBeCloseTo(share(n), -1);
    };
    feed(11); // 52.1%
    expect(beams(w)).toHaveLength(1);
    feed(12); // 48.1%
    expect(beams(w)).toHaveLength(0);
    for (const s of hungry) removeStructure(w, s);
    run(sim, RAISE - 2);
    expect(beams(w)).toHaveLength(0);
    run(sim, 5);
    expect(beams(w)).toHaveLength(1);
  });

  it('is off while an emitter is switched off, hit by an EMP, sold or somebody else\'s', () => {
    const { sim, w } = field();
    const { a, b } = fence(sim);
    a.on = false;
    run(sim, 2);
    expect(beams(w)).toHaveLength(0);
    a.on = true;
    run(sim, RAISE + 3);
    expect(beams(w)).toHaveLength(1);
    applyStatus(w, b, 'emp', 1, 40);
    run(sim, 2);
    expect(beams(w)).toHaveLength(0);
    run(sim, 40 + RAISE + 3);
    expect(beams(w)).toHaveLength(1);
    b.owner = 1;
    run(sim, 1);
    expect(beams(w)).toHaveLength(0);
  });

  it('needs a free line: a building on it breaks the beam, a landmine doesn\'t', () => {
    const { sim, w } = field();
    fence(sim);
    placeBuilt(w, 'landmine', 0, 100, 102);
    run(sim, 2);
    expect(beams(w)).toHaveLength(1);
    const wall = placeBuilt(w, 'copper_wall', 0, 100, 104);
    run(sim, 1);
    expect(beams(w)).toHaveLength(0);
    removeStructure(w, wall);
    run(sim, RAISE + 3);
    expect(beams(w)).toHaveLength(1);
  });

  it('waits until no enemy stands in its way', () => {
    const { sim, w } = field();
    post(w, 100, 100);
    post(w, 100, 107);
    const own = dummy(w, 'battle_tank', 0, 100, 102);
    const foe = dummy(w, 'battle_tank', 1, 100, 105);
    run(sim, RAISE * 2);
    expect(beams(w)).toHaveLength(0);
    placeUnit(foe, 97, 105);
    run(sim, 2);
    expect(beams(w)).toHaveLength(1);
    expect(tileOf(w, own)).toBe(102 * w.map.width + 100);
  });
});

describe('Energy Barrier: who gets through (§10.1)', () => {
  it('enemies drive around it, the owner and allies straight through', () => {
    const { sim, w } = field(['bulwark', 'voltwrights', 'plunder'], [0, 1, 0]);
    fence(sim);
    const barred = new Set(beams(w)[0].tiles);
    for (const t of barred) {
      expect(passable(w, t, 'tracked', 0)).toBe(true);
      expect(passable(w, t, 'foot', 2)).toBe(true);
      expect(passable(w, t, 'tracked', 1)).toBe(false);
      expect(passable(w, t, 'foot', 1)).toBe(false);
      expect(passable(w, t, 'foot', -1)).toBe(false);
    }
    const drive = (pid: number) => {
      const u = dummy(w, 'gun_buggy', pid, 95, 103);
      issueMove(w, u, mid(106), mid(103));
      let off = 0;
      for (let i = 0; i < 300 && (i < 5 || isMoving(u)); i++) {
        run(sim, 1);
        if (pid === 1) expect(barred.has(tileOf(w, u))).toBe(false);
        off = Math.max(off, Math.abs(u.y - mid(103)));
      }
      expect(Math.abs(u.x - mid(106))).toBeLessThan(S);
      w.units.delete(u.id);
      return off / S;
    };
    expect(drive(0)).toBeLessThan(1);
    expect(drive(2)).toBeLessThan(1);
    expect(drive(1)).toBeGreaterThan(3.5);
  });

  it('stops enemies on their way when it rises in front of them', () => {
    const { sim, w } = field();
    // A gap in a long line of cliffs, closed by a beam: no way round.
    for (let y = 0; y < w.map.height; y++) if (y <= 100 || y >= 107) w.map.terrain[y * w.map.width + 100] = T.Cliff;
    w.map.version++;
    const u = dummy(w, 'battle_tank', 1, 80, 103);
    issueMove(w, u, mid(115), mid(103));
    run(sim, 40);
    expect(isMoving(u)).toBe(true);
    post(w, 100, 100);
    post(w, 100, 107);
    run(sim, 600);
    expect(u.x).toBeLessThan(100 * S);
    expect(isMoving(u)).toBe(false);
    expect(goalWasUnreachable(u)).toBe(true);
  });

  it('is closed to both sides where the beams of two enemies cross', () => {
    const { sim, w } = field();
    wire(w, placeBuilt(w, 'geothermal_tap', 1, 200, 190));
    post(w, 100, 100);
    post(w, 100, 107);
    const p = post(w, 97, 103, 1);
    post(w, 104, 103, 1);
    run(sim, RAISE + 2);
    expect(beams(w)).toHaveLength(2);
    const open = (tx: number, ty: number) => [0, 1].map((pid) => passable(w, ty * w.map.width + tx, 'foot', pid));
    expect(open(100, 102)).toEqual([true, false]);
    expect(open(99, 103)).toEqual([false, true]);
    expect(open(100, 103)).toEqual([false, false]);
    p.on = false;
    run(sim, 2);
    expect(beams(w)).toHaveLength(1);
    expect(open(99, 103)).toEqual([true, true]);
    expect(open(100, 103)).toEqual([true, false]);
  });

  it('leaves the gap beside it open on long ways too (cluster borders)', () => {
    const { sim, w } = field();
    // Row 96 is the edge of two path clusters: cliffs all along it but for 97..105, a beam on 98..103.
    for (let x = 0; x < w.map.width; x++) if (x < 97 || x > 105) w.map.terrain[96 * w.map.width + x] = T.Cliff;
    w.map.version++;
    post(w, 97, 96);
    post(w, 104, 96);
    run(sim, RAISE + 2);
    expect(beams(w)).toHaveLength(1);
    const cross = (pid: number) => findPath(w, 'tracked', pid, mid(100), mid(40), mid(100), mid(150))?.find((t) => Math.floor(t / w.map.width) === 96);
    expect(cross(1)).toBe(96 * w.map.width + 105);
    expect(cross(0)! % w.map.width).toBeGreaterThanOrEqual(98);
    expect(cross(0)! % w.map.width).toBeLessThanOrEqual(105);
  });
});

describe('Energy Barrier: shots (§10.1)', () => {
  it.each(['rifleman', 'battle_tank', 'rocket_trooper'])('stops what an enemy %s fires, and lets the owner fire out', (def) => {
    const { sim, w } = field();
    const { a } = fence(sim);
    const own = dummy(w, def, 0, 102, 103);
    const foe = dummy(w, def, 1, 98, 103);
    see(w);
    foe.targetId = own.id;
    run(sim, 100);
    expect(own.hp).toBe(own.maxHp);
    expect(foe.lastFiredTick).toBeLessThan(0); // it doesn't even try
    own.targetId = foe.id;
    run(sim, 100);
    expect(foe.hp).toBeLessThan(foe.maxHp);
    // Without the beam it can.
    own.targetId = 0;
    a.on = false;
    run(sim, 2);
    foe.targetId = own.id;
    run(sim, 100);
    expect(own.hp).toBeLessThan(own.maxHp);
  });

  it('lets an enemy hit the emitters, from in front and along the line', () => {
    const { sim, w } = field();
    const { a, b } = fence(sim);
    const front = dummy(w, 'rifleman', 1, 98, 102);
    const along = dummy(w, 'rifleman', 1, 100, 109);
    see(w);
    front.targetId = a.id;
    along.targetId = b.id;
    run(sim, 30);
    expect(a.hp).toBeLessThan(a.maxHp);
    expect(b.hp).toBeLessThan(b.maxHp);
    // The far emitter lies behind the beam for somebody who stands in line with it.
    const hp = a.hp;
    front.targetId = 0;
    placeUnit(along, 100, 109);
    b.hp = b.maxHp;
    const far = dummy(w, 'battle_tank', 1, 100, 96);
    see(w);
    far.targetId = a.id;
    along.targetId = a.id;
    run(sim, 1);
    expect(along.lastFiredTick).toBeLessThan(w.tick);
    run(sim, 60);
    expect(a.hp).toBeLessThan(hp); // the tank, from outside
    expect(b.hp).toBe(b.maxHp);
  });

  it('shells in an arc and aircraft fire over it', () => {
    const { sim, w } = field(['bulwark', 'starfall']);
    fence(sim);
    const target = dummy(w, 'battle_tank', 0, 103, 103);
    const arty = dummy(w, 'artillery_truck', 1, 92, 103);
    const spotter = dummy(w, 'rifleman', 1, 98, 103);
    see(w);
    arty.targetId = target.id;
    run(sim, 120);
    expect(target.hp).toBeLessThan(target.maxHp);
    w.units.delete(arty.id);
    run(sim, 60);
    target.hp = target.maxHp;
    const heli = dummy(w, 'gunship', 1, 98, 104);
    see(w);
    heli.targetId = target.id;
    run(sim, 60);
    expect(target.hp).toBeLessThan(target.maxHp);
    expect(spotter.hp).toBe(spotter.maxHp);
  });

  it('swallows a rocket that is already on its way', () => {
    const { sim, w } = field();
    post(w, 100, 100);
    post(w, 100, 107);
    const own = dummy(w, 'battle_tank', 0, 102, 103);
    const foe = dummy(w, 'rocket_trooper', 1, 97, 103);
    run(sim, RAISE - 3);
    expect(beams(w)).toHaveLength(0);
    see(w);
    foe.targetId = own.id;
    run(sim, 1);
    expect(foe.lastFiredTick).toBe(w.tick);
    expect(w.projectiles).toHaveLength(1);
    foe.targetId = 0;
    const hits = collect(sim, 40, fxOf('shield_hit'));
    expect(beams(w)).toHaveLength(1);
    expect(own.hp).toBe(own.maxHp);
    expect(w.projectiles).toHaveLength(0);
    expect(hits).toHaveLength(1);
    expect((hits[0] as { x: number }).x).toBe(mid(100));
  });

  it('stops shots at the ground behind it', () => {
    const { sim, w } = field();
    fence(sim);
    const wall = placeBuilt(w, 'copper_wall', 0, 102, 103);
    const foe = soldier(w, 'rifleman', 1, 98, 103);
    see(w);
    sim.command(1, { t: 'attack_ground', units: [foe.id], x: mid(102), y: mid(103) });
    const hits = collect(sim, 60, fxOf('shield_hit'));
    expect(foe.lastFiredTick).toBeGreaterThan(0);
    expect(hits.length).toBeGreaterThan(2);
    expect(wall.hp).toBe(wall.maxHp);
  });

  it('ends a Railgun\'s beam, and lightning doesn\'t jump over it', () => {
    const { sim, w } = field();
    fence(sim);
    wire(w, placeBuilt(w, 'geothermal_tap', 1, 200, 190));
    const gun = wire(w, placeBuilt(w, 'railgun', 1, 85, 102));
    const front = dummy(w, 'battle_tank', 0, 96, 103);
    const behind = dummy(w, 'battle_tank', 0, 102, 103);
    front.hp = front.maxHp = behind.hp = behind.maxHp = 5000;
    see(w);
    const lines = collect(sim, 200, fxOf('beam'));
    expect(gun.targetId).toBe(front.id);
    expect(front.hp).toBeLessThan(5000);
    expect(behind.hp).toBe(5000);
    expect((lines[0] as { x2: number }).x2).toBe(mid(100));
    removeStructure(w, gun);
    const coil = wire(w, placeBuilt(w, 'arc_coil', 1, 95, 105));
    placeUnit(front, 99, 103);
    placeUnit(behind, 101, 103);
    behind.hp = 5000;
    see(w);
    run(sim, 60);
    expect(coil.targetId).toBe(front.id);
    expect(behind.hp).toBe(5000);
  });
});

describe('Energy Barrier: how units deal with it', () => {
  it('attackers walk around the end of a fence', () => {
    const { sim, w } = field();
    const { a, b } = fence(sim);
    const prey = dummy(w, 'rifleman', 0, 102, 103);
    const tank = soldier(w, 'battle_tank', 1, 97, 103);
    see(w);
    sim.command(1, { t: 'attack', units: [tank.id], target: prey.id });
    for (let i = 0; i < 500 && w.units.has(prey.id); i++) run(sim, 1);
    expect(w.units.has(prey.id)).toBe(false);
    expect([a.hp, b.hp]).toEqual([a.maxHp, b.maxHp]);
  });

  it.each(['attack', 'attack-move'])('attackers break an emitter of a closed ring when there is no way round (%s)', (order) => {
    const { sim, w } = field();
    const posts = ring(sim);
    const prize = placeBuilt(w, 'refinery', 0, 102, 102);
    const tanks = [101, 102, 104, 105].map((y) => soldier(w, 'battle_tank', 1, 95, y));
    see(w);
    const units = tanks.map((u) => u.id);
    if (order === 'attack') sim.command(1, { t: 'attack', units, target: prize.id });
    else sim.command(1, { t: 'move', units, x: prize.x, y: prize.y, attackMove: true });
    run(sim, 1600);
    expect(posts.filter((p) => w.structures.has(p.id)).length).toBeLessThan(4);
    expect(w.structures.get(prize.id)?.hp ?? 0).toBeLessThan(prize.maxHp);
  });

  it.each([
    [101, 100],
    [106, 107],
  ])('it is the nearer emitter of a beam they break (from row %i)', (row, ty) => {
    const { sim, w } = field();
    const posts = ring(sim);
    const prize = placeBuilt(w, 'refinery', 0, 102, 102);
    const tank = soldier(w, 'battle_tank', 1, 95, row);
    see(w);
    sim.command(1, { t: 'attack', units: [tank.id], target: prize.id });
    for (let i = 0; i < 200 && posts.every((p) => p.hp === p.maxHp); i++) run(sim, 1);
    expect(posts.filter((p) => p.hp < p.maxHp).map((p) => [p.tx, p.ty])).toEqual([[100, ty]]);
  });

  it('they let go of an emitter as soon as its beam is out', () => {
    const { sim, w } = field();
    const posts = ring(sim);
    const prize = placeBuilt(w, 'refinery', 0, 102, 102);
    const tank = soldier(w, 'battle_tank', 1, 95, 103);
    see(w);
    sim.command(1, { t: 'attack', units: [tank.id], target: prize.id });
    const shotAt = () => posts.find((p) => p.id === tank.targetId && p.hp < p.maxHp);
    for (let i = 0; i < 200 && !shotAt(); i++) run(sim, 1);
    const p = shotAt()!;
    expect(p).toBeDefined();
    p.on = false;
    run(sim, 3);
    expect(tank.targetId).not.toBe(p.id);
    const hp = p.hp;
    run(sim, 200);
    expect(prize.hp).toBeLessThan(prize.maxHp);
    expect(p.hp).toBe(hp);
  });

  it('attackers that were breaking through turn to a new target at once', () => {
    const { sim, w } = field();
    const posts = ring(sim);
    const prize = placeBuilt(w, 'refinery', 0, 102, 102);
    const other = placeBuilt(w, 'refinery', 0, 92, 103);
    const tank = soldier(w, 'battle_tank', 1, 97, 103);
    see(w);
    sim.command(1, { t: 'attack', units: [tank.id], target: prize.id });
    const breaching = () => posts.some((p) => p.id === tank.targetId);
    for (let i = 0; i < 400 && !breaching(); i++) run(sim, 1);
    expect(breaching()).toBe(true);
    sim.command(1, { t: 'attack', units: [tank.id], target: other.id });
    run(sim, 2);
    expect(tank.targetId).toBe(other.id);
  });

  it.each(['hold', 'guard', 'aggressive'] as const)('nobody shoots at what stands safe behind it, but at the emitters (%s)', (stance) => {
    const { sim, w } = field();
    const { a, b } = fence(sim);
    const bait = dummy(w, 'battle_tank', 0, 102, 103);
    const tank = soldier(w, 'battle_tank', 1, 97, 103);
    tank.stance = stance;
    see(w);
    run(sim, 100);
    expect([a.id, b.id]).toContain(tank.targetId);
    expect(bait.hp).toBe(bait.maxHp);
    expect(a.hp + b.hp).toBeLessThan(a.maxHp + b.maxHp);
  });
});
