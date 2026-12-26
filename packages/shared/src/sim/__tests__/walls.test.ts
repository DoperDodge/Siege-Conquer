// Walls in the way (§10.1): whoever fights their way somewhere walks round them, and breaks through where there is no way
// round.
import { describe, expect, it } from 'vitest';
import { T } from '../../data/terrain';
import { beams } from '../beams';
import type { Sim } from '../sim';
import { placeBuilt } from '../systems/construction';
import type { Structure, Unit, World } from '../types';
import { addStructure, removeStructure, removeUnit, spawnUnit } from '../world';
import { benchCommander, placeUnit, run, see, testSim, weaponsFree, wire } from './helpers';

const SEC = 20;
/** The west, north, east and south side of the usual ring; what it protects stands in the middle. */
const RING = [108, 110, 128, 130] as const;

interface Castle {
  sim: Sim;
  w: World;
  prize: Structure;
}

/** Player 0's Refinery on open ground. Player 1's units find it by themselves or `scout` it. */
function field(): Castle {
  const sim = testSim();
  const w = sim.world;
  weaponsFree(w);
  for (const p of w.players) benchCommander(w, p.id);
  return { sim, w, prize: placeBuilt(w, 'refinery', 0, 117, 119) };
}

/** Closes a rectangle with `def` on every tile of it that `keep` agrees to. */
function ring(w: World, def: string, [x0, y0, x1, y1]: readonly number[], keep: (x: number, y: number) => boolean = () => true, owner = 0): Structure[] {
  const built: Structure[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) if ((x === x0 || x === x1 || y === y0 || y === y1) && keep(x, y)) built.push(owner < 0 ? addStructure(w, def, owner, x, y, 0, 'active') : placeBuilt(w, def, owner, x, y));
  }
  return built;
}

const unit = (w: World, def: string, tx: number, ty: number): Unit => {
  const u = spawnUnit(w, def, 1, 0, 0);
  placeUnit(u, tx, ty);
  return u;
};
/** Six tanks of player 1's west of the ring. */
const tanks = (w: World): Unit[] => [117, 118, 119, 120, 121, 122].map((y) => unit(w, 'battle_tank', 101, y));
/** Player 1's side has a look at the Refinery and then loses sight of it again. */
const scout = (c: Castle) => {
  const jet = unit(c.w, 'strike_jet', 118, 116);
  jet.fx.scripted = true;
  see(c.w);
  removeUnit(c.w, jet);
  see(c.w);
};
type How = 'attack' | 'attack-move' | 'move';
/** Sends player 1's units at the Refinery, or right where it stands. */
function send(c: Castle, how: How, ...us: Unit[]): void {
  const units = us.map((u) => u.id);
  if (how === 'attack') {
    scout(c);
    c.sim.command(1, { t: 'attack', units, target: c.prize.id });
  } else c.sim.command(1, { t: 'move', units, x: c.prize.x, y: c.prize.y, attackMove: how === 'attack-move' });
}
/** Plays on until the Refinery is gone, or for so many seconds. */
const storm = (c: Castle, sec: number): boolean => {
  for (let i = 0; i < sec * SEC && c.w.structures.has(c.prize.id); i++) c.sim.step();
  return !c.w.structures.has(c.prize.id);
};
const until = (c: Castle, sec: number, done: () => boolean): boolean => {
  for (let i = 0; i < sec * SEC && !done(); i++) c.sim.step();
  return done();
};
const fallen = (c: Castle, walls: Structure[]) => walls.filter((s) => !c.w.structures.has(s.id));
const untouched = (walls: Structure[]) => walls.every((s) => s.hp === s.maxHp);

describe('a ring of walls with no way round', () => {
  it.each<[How, string]>([
    ['attack', 'copper_wall'],
    ['attack-move', 'copper_wall'],
    ['attack', 'bastion_copper_wall'],
    ['attack-move', 'bastion_copper_wall'],
  ])('is broken in one place, on the side they come from (%s, %s)', (how, wall) => {
    const c = field();
    const gate = placeBuilt(c.w, 'gate', 0, 118, RING[1]);
    const walls = ring(c.w, wall, RING, (x, y) => y !== RING[1] || x < 118 || x > 119);
    send(c, how, ...tanks(c.w));
    expect(storm(c, 60)).toBe(true);
    const gone = fallen(c, walls);
    expect(gone.length).toBeGreaterThan(0);
    expect(gone.length).toBeLessThanOrEqual(2);
    expect(gone.map((s) => s.tx)).toEqual(gone.map(() => RING[0]));
    expect(untouched([gate])).toBe(true);
  });

  it('is broken where it is weak, if that is not far off', () => {
    const c = field();
    const weak = placeBuilt(c.w, 'copper_wall', 0, RING[0], 125);
    const walls = ring(c.w, 'titanium_wall', RING, (x, y) => x !== weak.tx || y !== weak.ty);
    send(c, 'attack', unit(c.w, 'battle_tank', 101, 119));
    expect(storm(c, 120)).toBe(true);
    expect(untouched(walls)).toBe(true);
  });

  it('is broken again where there is a second one behind it', () => {
    const c = field();
    const outer = ring(c.w, 'copper_wall', RING);
    const inner = ring(c.w, 'copper_wall', [111, 113, 125, 127]);
    send(c, 'attack-move', ...tanks(c.w));
    expect(storm(c, 90)).toBe(true);
    expect(fallen(c, outer).length).toBeGreaterThan(0);
    expect(fallen(c, inner).length).toBeGreaterThan(0);
  });

  it.each([
    ['gate', 1],
    ['depot', 0],
  ])('may as well be made of other buildings (%s)', (def, rot) => {
    const c = field();
    const walls = ring(c.w, 'titanium_wall', RING, (x, y) => x !== RING[0] || y === RING[1]);
    for (let y = RING[1] + 1; y < RING[3]; y += 2) walls.push(placeBuilt(c.w, def, 0, RING[0], y, rot));
    walls.push(placeBuilt(c.w, 'titanium_wall', 0, RING[0], RING[3]));
    send(c, 'attack', ...tanks(c.w));
    expect(storm(c, 90)).toBe(true);
    expect([...new Set(fallen(c, walls).map((s) => s.def))]).toEqual([def]);
  });

  it('is found at the only pass through the rocks, too', () => {
    const c = field();
    const { width: W, terrain } = c.w.map;
    for (let y = RING[1]; y <= RING[3]; y++) {
      for (let x = RING[0]; x <= RING[2]; x++) if (x === RING[0] || x === RING[2] || y === RING[1] || y === RING[3]) terrain[y * W + x] = T.Cliff;
    }
    const pass = [122, 123, 124].map((y) => {
      terrain[y * W + RING[2]] = T.Grass;
      return placeBuilt(c.w, 'copper_wall', 0, RING[2], y);
    });
    c.w.map.version++;
    send(c, 'attack-move', ...tanks(c.w));
    expect(storm(c, 120)).toBe(true);
    expect(fallen(c, pass).length).toBeGreaterThan(0);
  });

  it('is broken from where it can be seen, however far a gun reaches', () => {
    const c = field();
    const walls = ring(c.w, 'copper_wall', RING);
    send(c, 'attack-move', unit(c.w, 'artillery_truck', 90, 120));
    expect(until(c, 60, () => fallen(c, walls).length > 0)).toBe(true);
  });

  it('that is nobody’s stays, and so does whoever wants to get in', () => {
    const c = field();
    const walls = ring(c.w, 'copper_wall', RING, () => true, -1);
    const us = tanks(c.w);
    send(c, 'attack-move', ...us);
    expect(until(c, 40, () => us.every((u) => !u.order))).toBe(true);
    run(c.sim, 5 * SEC);
    expect(untouched(walls)).toBe(true);
  });

  it('is broken where it is an enemy’s, not where it is nobody’s', () => {
    const c = field();
    const nobodys = ring(c.w, 'copper_wall', RING, (x) => x === RING[0], -1);
    const foes = ring(c.w, 'copper_wall', RING, (x) => x !== RING[0]);
    send(c, 'attack', ...tanks(c.w));
    expect(storm(c, 90)).toBe(true);
    expect(untouched(nobodys)).toBe(true);
    expect(fallen(c, foes).length).toBeGreaterThan(0);
  });

  it('is a ring even where the walls touch only at their corners', () => {
    const c = field();
    const [x, y, r] = [118, 120, 11];
    const walls = Array.from({ length: 2 * r + 1 }, (_, i) => i - r).flatMap((dx) => {
      const dy = r - Math.abs(dx);
      return (dy ? [-dy, dy] : [0]).map((d) => placeBuilt(c.w, 'copper_wall', 0, x + dx, y + d));
    });
    send(c, 'attack', ...tanks(c.w));
    expect(storm(c, 90)).toBe(true);
    expect(fallen(c, walls).length).toBeGreaterThan(0);
  });

  it('is broken by whoever stands right in front of its gate already', () => {
    const c = field();
    const gate = placeBuilt(c.w, 'gate', 0, RING[0], 119, 1);
    const walls = ring(c.w, 'titanium_wall', RING, (x, y) => x !== gate.tx || y < 119 || y > 120);
    const jet = unit(c.w, 'strike_jet', 118, 116);
    jet.fx.scripted = true;
    const mine = unit(c.w, 'battle_tank', RING[0] - 1, 120);
    see(c.w);
    c.sim.command(1, { t: 'attack', units: [mine.id], target: c.prize.id });
    expect(until(c, 5, () => [gate, ...walls].some((s) => s.hp < s.maxHp))).toBe(true);
  });

  it.each<How>(['attack', 'attack-move'])('is broken however strong and thick it is, right where they come to it (%s)', (how) => {
    const c = field();
    const walls = [0, 1, 2].flatMap((d) => ring(c.w, 'titanium_wall', [RING[0] - d, RING[1] - d, RING[2] + d, RING[3] + d]));
    for (const s of walls) s.hp = s.maxHp = 20_000;
    // A shed stands in front of it. That one can be walked round (an attack-move would fight it).
    const shed = how === 'attack' ? [placeBuilt(c.w, 'depot', 0, 98, 119)] : [];
    send(c, how, unit(c.w, 'battle_tank', 90, 119));
    expect(until(c, 60, () => walls.some((s) => s.hp < s.maxHp))).toBe(true);
    const at = walls.find((s) => s.hp < s.maxHp)!;
    expect(at.tx).toBe(RING[0] - 2);
    expect(Math.abs(at.ty - 119)).toBeLessThanOrEqual(3);
    expect(untouched(shed)).toBe(true);
  });

  it('is broken where it is weaker by whoever comes from far away, too', () => {
    // (That can only be found out from near by.)
    const c = field();
    const weaker = placeBuilt(c.w, 'titanium_wall', 0, RING[0], 126);
    const walls = ring(c.w, 'titanium_wall', RING, (x, y) => x !== weaker.tx || y !== weaker.ty);
    for (const s of walls) s.hp = s.maxHp = 20_000;
    send(c, 'attack', unit(c.w, 'scout_bike', 10, 20));
    expect(until(c, 90, () => [weaker, ...walls].some((s) => s.hp < s.maxHp))).toBe(true);
    expect(untouched(walls)).toBe(true);
  });

  it.each([0, 1])('is broken by newcomers where it will fall first (%i)', (weak) => {
    const c = field();
    ring(c.w, 'titanium_wall', RING);
    // Two of them are at it already, too far apart to join each other.
    const us = [113, 125].map((y) => unit(c.w, 'battle_tank', 103, y));
    send(c, 'attack', ...us);
    const at = () => us.map((u) => c.w.structures.get(u.targetId)!);
    expect(until(c, 20, () => at().every((s) => s?.def === 'titanium_wall' && s.hp < s.maxHp))).toBe(true);
    expect(at()[0].id).not.toBe(at()[1].id);
    at()[weak].hp = 700;
    at()[1 - weak].hp = 800;
    const third = unit(c.w, 'battle_tank', 102, 119);
    c.sim.command(1, { t: 'attack', units: [third.id], target: c.prize.id });
    run(c.sim, 2 * SEC);
    expect(third.targetId).toBe(at()[weak].id);
  });

  it('is left alone by whoever is only sent there to stand', () => {
    const c = field();
    const walls = ring(c.w, 'copper_wall', RING);
    send(c, 'move', ...tanks(c.w));
    run(c.sim, 30 * SEC);
    expect(untouched(walls)).toBe(true);
  });
});

describe('where nothing can be broken', () => {
  const rocks = (w: World) => {
    const { width: W, terrain } = w.map;
    for (let y = RING[1]; y <= RING[3]; y++) {
      for (let x = RING[0]; x <= RING[2]; x++) if (x === RING[0] || x === RING[2] || y === RING[1] || y === RING[3]) terrain[y * W + x] = T.Cliff;
    }
    w.map.version++;
  };

  it.each<How>(['attack', 'attack-move'])('nobody looks for it again and again, whatever is built elsewhere (%s)', (how) => {
    const c = field();
    rocks(c.w);
    const jet = unit(c.w, 'strike_jet', 118, 116);
    jet.fx.scripted = true;
    see(c.w);
    const us = Array.from({ length: 20 }, (_, i) => unit(c.w, 'battle_tank', 90 + (i % 5), 118 + Math.floor(i / 5)));
    const units = us.map((u) => u.id);
    if (how === 'attack') c.sim.command(1, { t: 'attack', units, target: c.prize.id });
    else send(c, how, ...us);
    let shed: Structure | undefined;
    let looked = 0;
    for (let i = 0; i < 60 * SEC; i++) {
      if (i % SEC === 0) {
        if (shed) removeStructure(c.w, shed);
        shed = shed ? undefined : placeBuilt(c.w, 'depot', 0, 30, 30);
      }
      c.sim.step();
      if (c.w.cache.breachTick === c.w.tick) looked++;
    }
    expect(looked).toBeGreaterThan(0);
    expect(looked).toBeLessThanOrEqual(3 * us.length);
    // Who is sent to a place has done what could be done; who is after something stays at it.
    expect(us.filter((u) => u.order).length).toBe(how === 'attack' ? us.length : 0);
  });

  it('they begin as soon as there is something', () => {
    const c = field();
    rocks(c.w);
    const { width: W, terrain } = c.w.map;
    const jet = unit(c.w, 'strike_jet', 118, 116);
    jet.fx.scripted = true;
    see(c.w);
    const us = tanks(c.w);
    c.sim.command(1, { t: 'attack', units: us.map((u) => u.id), target: c.prize.id });
    run(c.sim, 20 * SEC);
    // A pass opens in the rocks, but it is walled up.
    const wall = placeBuilt(c.w, 'copper_wall', 0, RING[0], 120);
    terrain[120 * W + RING[0]] = T.Grass;
    c.w.map.version++;
    expect(storm(c, 60)).toBe(true);
    expect(c.w.structures.has(wall.id)).toBe(false);
  });
});

describe('an army that comes from all sides', () => {
  it('doesn’t look for the weak spots all at once', () => {
    const c = field();
    ring(c.w, 'copper_wall', RING);
    // Too far apart to join each other.
    const us = [100, 118, 136].flatMap((x) => [100, 120, 140].filter((y) => x !== 118 || y !== 120).map((y) => unit(c.w, 'battle_tank', x, y)));
    send(c, 'attack', ...us);
    const begun = () => us.filter((u) => u.fx.breach).length;
    let most = 0;
    for (let i = 0; i < 5 * SEC && begun() < us.length; i++) {
      const before = begun();
      c.sim.step();
      most = Math.max(most, begun() - before);
    }
    expect([begun(), most]).toEqual([us.length, 1]);
  });
});

describe('walls so near to a building that a gun reaches it from outside', () => {
  const NEAR = [114, 116, 122, 124];

  it('may stand if it can be seen from there', () => {
    const c = field();
    const walls = ring(c.w, 'copper_wall', NEAR);
    send(c, 'attack', ...tanks(c.w));
    expect(storm(c, 60)).toBe(true);
    expect(untouched(walls)).toBe(true);
  });

  it.each([
    ['north', 115, 103, 1, 0],
    ['east', 135, 117, 0, 1],
  ])('may stand with a gate in them, too, whichever side they come from (%s)', (_side, x, y, dx, dy) => {
    const c = field();
    const walls = [placeBuilt(c.w, 'gate', 0, 118, NEAR[1])];
    walls.push(...ring(c.w, 'copper_wall', NEAR, (tx, ty) => ty !== NEAR[1] || tx < 118 || tx > 119));
    send(c, 'attack', ...Array.from({ length: 6 }, (_, i) => unit(c.w, 'battle_tank', x + i * dx, y + i * dy)));
    expect(storm(c, 60)).toBe(true);
    expect(untouched(walls)).toBe(true);
  });

  it('have to go if they hide it', () => {
    const c = field();
    const walls = ring(c.w, 'bastion_copper_wall', NEAR);
    send(c, 'attack', ...tanks(c.w));
    expect(storm(c, 60)).toBe(true);
    expect(fallen(c, walls).map((s) => s.tx)).toEqual([NEAR[0]]);
  });

  it('may stand even then, as long as somebody else has it in sight', () => {
    const c = field();
    const walls = ring(c.w, 'bastion_copper_wall', NEAR);
    const jet = unit(c.w, 'strike_jet', 118, 114);
    jet.fx.scripted = true;
    see(c.w);
    c.sim.command(1, { t: 'attack', units: tanks(c.w).map((u) => u.id), target: c.prize.id });
    expect(storm(c, 60)).toBe(true);
    expect(untouched(walls)).toBe(true);
  });
});

describe('a ring with a gap in it', () => {
  it.each<[How, string]>([
    ['attack', 'copper_wall'],
    ['attack-move', 'copper_wall'],
    ['attack', 'bastion_copper_wall'],
    ['attack-move', 'bastion_copper_wall'],
  ])('is left alone: they walk round (%s, %s)', (how, wall) => {
    const c = field();
    const walls = ring(c.w, wall, RING, (x, y) => x !== RING[2] || y < 119 || y > 121);
    send(c, how, ...tanks(c.w));
    expect(storm(c, 90)).toBe(true);
    expect(untouched(walls)).toBe(true);
  });
});

describe('whoever is breaking through', () => {
  /** A tank that has just begun to shoot at the ring, and the wall it shoots at. */
  const begun = (wall: string, how: How = 'attack') => {
    const c = field();
    const walls = ring(c.w, wall, RING);
    const mine = unit(c.w, 'battle_tank', 101, 120);
    send(c, how, mine);
    const at = () => walls.find((s) => s.id === mine.targetId);
    expect(until(c, 30, () => (at()?.hp ?? 1e9) < (at()?.maxHp ?? 0))).toBe(true);
    return { ...c, walls, mine, at };
  };

  it('shoots at whatever comes along meanwhile, then goes on', () => {
    const c = begun('titanium_wall', 'attack-move');
    const foe = spawnUnit(c.w, 'rifleman', 0, 0, 0);
    placeUnit(foe, Math.floor(c.mine.x / 4096) - 3, Math.floor(c.mine.y / 4096) - 2);
    foe.fx.scripted = true;
    run(c.sim, SEC);
    expect(c.mine.targetId).toBe(foe.id);
    foe.hp = 0;
    run(c.sim, SEC);
    expect(c.at()).toBeDefined();
  });

  it('does so too when it is after somebody it can see behind the wall', () => {
    const c = field();
    const walls = ring(c.w, 'titanium_wall', RING);
    const dummy = (def: string, tx: number, ty: number) => {
      const u = spawnUnit(c.w, def, 0, 0, 0);
      placeUnit(u, tx, ty);
      u.fx.scripted = true;
      return u;
    };
    // A Scout Bike sees twice as far as it shoots.
    const bike = unit(c.w, 'scout_bike', 103, 120);
    bike.stance = 'aggressive';
    const prey = dummy('battle_tank', 114, 120);
    const jet = unit(c.w, 'strike_jet', 114, 116);
    jet.fx.scripted = true;
    see(c.w);
    const atWall = () => walls.some((s) => s.id === bike.targetId && s.hp < s.maxHp);
    expect(until(c, 20, atWall)).toBe(true);
    const foe = dummy('battle_tank', Math.floor(bike.x / 4096) - 2, Math.floor(bike.y / 4096) - 2);
    run(c.sim, SEC);
    expect(bike.targetId).toBe(foe.id);
    foe.hp = 0;
    expect(until(c, 5, atWall)).toBe(true);
    // Its prey comes out to meet it.
    placeUnit(prey, RING[0] - 1, Math.floor(bike.y / 4096) + 2);
    run(c.sim, SEC);
    expect(bike.targetId).toBe(prey.id);
  });

  it('goes through a gap that somebody else has made', () => {
    const c = begun('titanium_wall');
    const at = c.at()!;
    const gap = c.walls.find((s) => s.tx === at.tx && s.ty === at.ty + 4)!;
    gap.hp = 0;
    expect(until(c, 20, () => c.mine.targetId === c.prize.id)).toBe(true);
    expect(c.w.structures.has(at.id)).toBe(true);
  });

  it('goes through where a beam has gone out', () => {
    const c = field();
    wire(c.w, placeBuilt(c.w, 'geothermal_tap', 0, 72, 60));
    const [a, b] = [117, 123].map((y) => wire(c.w, placeBuilt(c.w, 'energy_barrier', 0, RING[0], y)));
    const walls = ring(c.w, 'copper_wall', RING, (x, y) => x !== RING[0] || y < 117 || y > 123);
    for (const s of walls) s.hp = s.maxHp = 500;
    run(c.sim, 2 * SEC);
    expect(beams(c.w).length).toBe(1);
    const mine = unit(c.w, 'battle_tank', 101, 113);
    send(c, 'attack', mine);
    expect(until(c, 30, () => walls.some((s) => s.id === mine.targetId && s.hp < s.maxHp))).toBe(true);
    a.on = false;
    expect(until(c, 20, () => c.prize.hp < c.prize.maxHp)).toBe(true);
    expect(fallen(c, [...walls, a, b])).toEqual([]);
  });

  it('does something else when told to', () => {
    const c = begun('titanium_wall');
    const at = c.at()!;
    c.sim.command(1, { t: 'move', units: [c.mine.id], x: c.mine.x - 20 * 4096, y: c.mine.y, force: true });
    run(c.sim, SEC);
    expect(c.mine.targetId).toBe(0);
    const hp = at.hp;
    run(c.sim, 5 * SEC);
    expect(at.hp).toBe(hp);
  });
});
