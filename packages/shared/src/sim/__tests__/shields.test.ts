// Shield bubbles (§10.2 Shield Projector, §10.3 Aegis Drone): where a shot at something under one ends, and who is told
// of which bubbles (D-NET-36). What they take off the damage: combat.test.ts.
import { describe, expect, it } from 'vitest';
import { DEFENSES } from '../../data/constants';
import { SUB_PER_TILE, TICK_RATE, dist } from '../../math/fixed';
import { SnapshotDecoder, SnapshotEncoder } from '../../net/snapshot';
import { SF, buildView, createViewerState } from '../../net/view';
import { beams } from '../beams';
import { damageEntity } from '../damage';
import { applyStatus } from '../status';
import type { Sim } from '../sim';
import { placeBuilt } from '../systems/construction';
import { abandonBase } from '../systems/matchflow';
import type { Entity, SimEvent, Structure, Unit, World } from '../types';
import { addStructure } from '../world';
import { collect, run, see, wire } from './helpers';
import { FX, FY, dummy, openField, unit } from './plunder_helpers';

const S = SUB_PER_TILE;
const R = 7;
type Fx = Extract<SimEvent, { t: 'fx' }>;

/** P1's Shield Projector on its Grid in an open field, its middle half a tile south-east of the field's. */
function dome(): { sim: Sim; w: World; s: Structure } {
  const { sim, w } = openField();
  const s = wire(w, placeBuilt(w, 'shield_projector', 1, FX - 1, FY - 1));
  expect([s.x, s.y]).toEqual([(FX + 0.5) * S, (FY + 0.5) * S]);
  run(sim, 2);
  return { sim, w, s };
}
/** Off the Grid: nothing links it to the Core any more. */
function cutOff(w: World, s: Structure): void {
  for (const id of s.links) {
    const n = w.structures.get(id)!;
    n.links = n.links.filter((x) => x !== s.id);
  }
  s.links = [];
  w.cache.gridsDirty = true;
}
/** P1's, this many tiles from the projector's middle: it does nothing by itself. */
const under = (w: World, def: string, dx: number, dy = 0): Unit => dummy(w, def, dx + 0.5, dy + 0.5);
/** What `by` (this many tiles from the projector's middle) is seen to do in the ticks in which it fires at `t` once. */
function fires(sim: Sim, def: string, dx: number, dy: number, t: Entity, ticks = 1): Fx[] {
  const w = sim.world;
  const u = unit(w, def, 0, dx + 0.5, dy + 0.5);
  u.fx.scripted = true;
  see(w);
  u.targetId = t.id;
  if (t.owner === 0) u.fx.forceTarget = true;
  const out = collect(sim, 1, (e) => e.t === 'fx') as Fx[];
  u.targetId = 0;
  out.push(...(collect(sim, ticks - 1, (e) => e.t === 'fx') as Fx[]));
  return out;
}
/** The same, until what it fired has burst. */
function lands(sim: Sim, def: string, dx: number, dy: number, t: Entity): Fx[] {
  const out = fires(sim, def, dx, dy, t);
  for (let i = 0; i < 5 * TICK_RATE && !out.some((e) => e.id === 'impact' || e.id === 'boom'); i++) out.push(...(collect(sim, 1, (e) => e.t === 'fx') as Fx[]));
  return out;
}
const of = (fx: Fx[], id: string) => fx.filter((e) => e.id === id);
/** Tiles from the projector's middle. */
const off = (s: Structure, x: number, y: number) => dist(x, y, s.x, s.y) / S;

describe('a shot at something under a shield', () => {
  it('is stopped where it strikes the bubble', () => {
    const { sim, w, s } = dome();
    const t = under(w, 'rifleman', 6.5);
    const fx = fires(sim, 'rifleman', 11, 0, t);
    const [line] = of(fx, 'rifle');
    expect(Math.abs(line.x2! - (s.x + R * S))).toBeLessThan(S / 16);
    expect(line.y2).toBe(s.y);
    expect(of(fx, 'shield_hit')).toEqual([{ t: 'fx', id: 'shield_hit', x: line.x2, y: line.y2, owner: 1 }]);
    expect(t.hp).toBe(t.maxHp);
    expect(s.shieldHp).toBe(2500 - 5);
  });

  it('from any side, on the line it was fired along', () => {
    const { sim, w, s } = dome();
    for (const [fx, fy, tx, ty] of [[8, -7, 4.5, -4], [-9, 3, -6, 1], [-2, 9.5, -1, 5.5], [1, -9, 3, -5.5]]) {
      const [line] = of(fires(sim, 'rifleman', fx, fy, under(w, 'rifleman', tx, ty)), 'rifle');
      expect(Math.abs(off(s, line.x2!, line.y2!) - R)).toBeLessThan(1 / 16);
      // Beside the way from the one to the other by less than a pixel.
      const [ax, ay, bx, by] = [line.x2! / S - 0.5 - FX - fx, line.y2! / S - 0.5 - FY - fy, tx - fx, ty - fy];
      expect(Math.abs(ax * by - ay * bx) / Math.hypot(bx, by)).toBeLessThan(1 / 16);
      expect(ax * bx + ay * by).toBeGreaterThan(0);
    }
  });

  it('fired from inside the bubble, it is stopped at its target', () => {
    const { sim, w } = dome();
    const t = under(w, 'rifleman', 4);
    const fx = fires(sim, 'rifleman', 6.5, 0, t);
    expect(of(fx, 'rifle')[0]).toMatchObject({ x2: t.x, y2: t.y });
    expect(of(fx, 'shield_hit')).toEqual([{ t: 'fx', id: 'shield_hit', x: t.x, y: t.y, owner: 1 }]);
    expect(t.hp).toBe(t.maxHp);
  });

  it('goes through where there is none: past it, once it has broken, without power', () => {
    const past = dome();
    const out = under(past.w, 'rifleman', 7.5);
    expect(of(fires(past.sim, 'rifleman', 11, 0, out), 'rifle')[0]).toMatchObject({ x2: out.x, y2: out.y });
    expect(out.hp).toBe(out.maxHp - 5);
    const down = dome();
    down.s.shieldHp = 0;
    down.s.shieldRebootTick = down.w.tick + 100;
    const cut = dome();
    cutOff(cut.w, cut.s);
    for (const { sim, w } of [down, cut]) {
      const t = under(w, 'rifleman', 6);
      const fx = fires(sim, 'rifleman', 10, 0, t);
      expect(of(fx, 'rifle')[0]).toMatchObject({ x2: t.x, y2: t.y });
      expect(of(fx, 'shield_hit')).toEqual([]);
      expect(t.hp).toBe(t.maxHp - 5);
    }
  });

  it('goes through one that isn\'t there for its target: friendly fire, and somebody else\'s shield', () => {
    const own = dome();
    const mine = placeBuilt(own.w, 'shield_projector', 0, FX + 19, FY - 1); // P0's, 20 tiles east
    mine.links = [];
    wire(own.w, mine);
    const friend = dummy(own.w, 'rifleman', 26.5, 0.5, 0);
    const foe = dummy(own.w, 'rifleman', 26.5, 2.5, 1);
    run(own.sim, 2);
    for (const t of [friend, foe]) {
      const fx = fires(own.sim, 'rifleman', 30, 0, t);
      expect(of(fx, 'rifle')[0]).toMatchObject({ x2: t.x, y2: t.y });
      expect(of(fx, 'shield_hit')).toEqual([]);
      expect(t.hp).toBe(t.maxHp - 5);
    }
    // Nor does it take what the land does.
    const { w } = dome();
    const t = under(w, 'rifleman', 3);
    damageEntity(w, t, 20, { type: 'fire', trueDamage: true, attackerId: 0, attackerOwner: -1, environment: true });
    expect(t.hp).toBe(t.maxHp - 20);
  });

  it('a building that only reaches into the bubble is hit where it stands, and spared all the same', () => {
    const { sim, w, s } = dome();
    const b = placeBuilt(w, 'barracks', 1, FX + 7, FY - 1); // 2 tiles wide: its near edge is 6.5 from the middle, its own middle 7.5
    expect(off(s, b.x, b.y)).toBeGreaterThan(R);
    const fx = fires(sim, 'rifleman', 11, 0, b);
    expect(of(fx, 'rifle')[0]).toMatchObject({ x2: b.x, y2: b.y });
    expect(of(fx, 'shield_hit')[0]).toMatchObject({ x: b.x, y: b.y });
    expect(b.hp).toBe(b.maxHp);
  });

  it('a shell or a rocket bursts on it, and so does what bursts at once; the shield pays what its target would have taken', () => {
    for (const [def, id] of [['battle_tank', 'impact'], ['rocket_trooper', 'impact'], ['kraken', 'boom']] as const) {
      const bare = dome();
      cutOff(bare.w, bare.s);
      const there = under(bare.w, 'battle_tank', 6);
      expect(of(lands(bare.sim, def, 11, 0, there), id), def).toMatchObject([{ x: there.x, y: there.y }]);
      const hurt = there.maxHp - there.hp;
      expect(hurt, def).toBeGreaterThan(10);
      const { sim, w, s } = dome();
      const t = under(w, 'battle_tank', 6);
      const fx = fires(sim, def, 11, 0, t);
      expect([w.projectiles.length, of(fx, 'shield_hit').length], def).toEqual(id === 'impact' ? [1, 0] : [0, 1]);
      fx.push(...(collect(sim, 1, (e) => e.t === 'fx') as Fx[]));
      expect(of(fx, 'shield_hit').length, def).toBe(id === 'impact' ? 0 : 1); // it has 4 tiles to go
      while (!of(fx, id).length) fx.push(...(collect(sim, 1, (e) => e.t === 'fx') as Fx[]));
      const [at] = of(fx, id);
      expect(Math.abs(at.x - (s.x + R * S)), def).toBeLessThan(S / 16);
      expect(at.y).toBe(s.y);
      expect(of(fx, 'shield_hit')).toEqual([{ t: 'fx', id: 'shield_hit', x: at.x, y: at.y, owner: 1 }]);
      expect(t.hp, def).toBe(t.maxHp);
      if (id === 'impact') expect(2500 - s.shieldHp, def).toBe(hurt); // (the other's has begun to mend)
      expect(w.projectiles).toEqual([]);
    }
  });

  it('a shell from inside the bubble, one that is after something beside it, and one that finds it broken fly on', () => {
    const { sim, w, s } = dome();
    const t = under(w, 'battle_tank', 2);
    const near = lands(sim, 'battle_tank', 6, 0, t);
    expect(of(near, 'impact')).toMatchObject([{ x: t.x, y: t.y }]);
    expect(of(near, 'shield_hit')).toMatchObject([{ x: t.x, y: t.y }]);
    expect(t.hp).toBe(t.maxHp);
    const beside = under(w, 'battle_tank', 0, 7.2);
    expect(of(lands(sim, 'battle_tank', 0, 11, beside), 'impact')).toMatchObject([{ x: beside.x, y: beside.y }]);
    expect(beside.hp).toBeLessThan(beside.maxHp);
    const under6 = under(w, 'battle_tank', 0, -6);
    const fx = fires(sim, 'battle_tank', 0, -11, under6);
    s.shieldHp = 0;
    s.shieldRebootTick = w.tick + 100;
    fx.push(...(collect(sim, TICK_RATE, (e) => e.t === 'fx') as Fx[]));
    expect(of(fx, 'impact')).toMatchObject([{ x: under6.x, y: under6.y }]);
    expect(under6.hp).toBeLessThan(under6.maxHp);
  });

  it('a shell on its way ends at a beam that rises right in front of the bubble (D-BUILD-15)', () => {
    const { sim, w, s } = dome();
    const t = under(w, 'battle_tank', 6, 2);
    // The beam stands 7 tiles east of the projector, where the edge of the bubble is 6.7 away: one step for a shell.
    for (const dy of [-1, 5]) wire(w, placeBuilt(w, 'energy_barrier', 1, FX + 7, FY + dy));
    wire(w, placeBuilt(w, 'geothermal_tap', 1, FX - 1, FY + 12));
    run(sim, DEFENSES.energyBarrierRaiseSec * TICK_RATE - 3);
    expect(beams(w)).toHaveLength(0);
    const fx = fires(sim, 'battle_tank', 10.7, 2, t, TICK_RATE);
    expect(beams(w)).toHaveLength(1);
    expect(of(fx, 'shield_hit')).toMatchObject([{ x: (FX + 7.5) * S, owner: 1 }]);
    expect([s.shieldHp, t.hp, w.projectiles.length]).toEqual([2500, t.maxHp, 0]);
  });

  it('what comes down from above bursts over its target', () => {
    const { sim, w, s } = dome();
    const t = under(w, 'battle_tank', 3);
    unit(w, 'rifleman', 0, 9, 0).fx.scripted = true; // sees it
    const fx = lands(sim, 'artillery_truck', 14, 0, t);
    expect(of(fx, 'boom')).toMatchObject([{ x: t.x, y: t.y }]);
    expect(of(fx, 'shield_hit')).toMatchObject([{ x: t.x, y: t.y }]);
    expect(t.hp).toBe(t.maxHp);
    expect(s.shieldHp).toBeLessThan(2500);
  });

  it('a burst on it reaches what stands round its target all the same, in the bubble and beside it', () => {
    const group = (shield: boolean) => {
      const { sim, w, s } = dome();
      if (!shield) cutOff(w, s);
      const all = [[6.6, 0], [6.6, 0.7], [7.4, 0]].map(([dx, dy]) => under(w, 'battle_tank', dx, dy));
      lands(sim, 'kraken', 13, 0, all[0]);
      return { lost: all.map((u) => u.maxHp - u.hp), paid: 2500 - s.shieldHp };
    };
    const [bare, safe] = [group(false).lost, group(true)];
    expect(Math.min(...bare)).toBeGreaterThan(10);
    expect(safe).toEqual({ lost: [0, 0, bare[2]], paid: bare[0] + bare[1] });
  });

  it('that breaks the shield says how big it was', () => {
    const { sim, w, s } = dome();
    const drone = unit(w, 'aegis_drone', 1, 20, 0);
    drone.fx.scripted = true;
    run(sim, 1);
    s.shieldHp = 1;
    s.fx.shAcc = 0;
    drone.fx.aegisHp = 1;
    expect(of(fires(sim, 'rifleman', 10, 0, under(w, 'rifleman', 6)), 'shield_break')).toEqual([{ t: 'fx', id: 'shield_break', x: s.x, y: s.y, r: R * S, owner: 1 }]);
    expect(of(fires(sim, 'rifleman', 24, 0, dummy(w, 'rifleman', 21.5, 0.5)), 'shield_break')).toEqual([{ t: 'fx', id: 'shield_break', x: drone.x, y: drone.y, r: 3 * S, owner: 1 }]);
  });

  it('lightning that jumps into it ends at the bubble as well, and is not seen to jump about inside', () => {
    const { sim, w, s } = dome();
    const [out, near, far] = [8.5, 6.5, 4.5].map((dx) => under(w, 'rifleman', dx));
    const fx = fires(sim, 'arc_trooper', 12, 0, out);
    expect(of(fx, 'arc_rifle')[0]).toMatchObject({ x2: out.x, y2: out.y });
    const jumps = of(fx, 'chain');
    expect(jumps).toHaveLength(1);
    expect(jumps[0]).toMatchObject({ x: out.x, y: out.y, y2: s.y });
    expect(Math.abs(jumps[0].x2! - (s.x + R * S))).toBeLessThan(S / 16);
    expect(of(fx, 'shield_hit')).toEqual([{ t: 'fx', id: 'shield_hit', x: jumps[0].x2, y: s.y, owner: 1 }]);
    expect([out.hp < out.maxHp, near.hp, far.hp]).toEqual([true, near.maxHp, far.maxHp]);
  });

  it('so does a storm that strikes everybody around it', () => {
    const { sim, w, s } = dome();
    const [inside, outside] = [under(w, 'battle_tank', 6), under(w, 'battle_tank', 9)];
    const fx = of(fires(sim, 'stormcrow', 8, 0, inside), 'stormcloud');
    expect(fx).toHaveLength(2);
    expect(fx.some((e) => e.x2 === outside.x)).toBe(true);
    expect(fx.some((e) => Math.abs(e.x2! - (s.x + R * S)) < S / 16)).toBe(true);
  });
});

describe('the bubbles a player is told about', () => {
  const seen = (w: World, pid: number) => buildView(w, pid, createViewerState(w, pid)).you.shields;
  /** P0's scout, this many tiles from the projector's middle. It sees 7 tiles. */
  const scout = (w: World, dx: number, dy = 0): Unit => {
    const u = unit(w, 'rifleman', 0, dx + 0.5, dy + 0.5);
    u.fx.scripted = true;
    see(w);
    return u;
  };

  it('those of its own side, and any other of which it sees a tile, even when the projector itself is out of sight', () => {
    const { w, s } = dome();
    const it = { id: s.id, owner: 1, x: s.x, y: s.y, r: R, left: 100 };
    expect(seen(w, 1)).toEqual([it]);
    expect(seen(w, 0)).toEqual([]);
    const u = scout(w, 13);
    expect(buildView(w, 0).structures.some((v) => v.id === s.id)).toBe(false);
    expect(seen(w, 0)).toEqual([it]);
    u.x = (FX + 0.5 + 15.5) * S;
    see(w);
    expect(seen(w, 0)).toEqual([]);
    // Of the bubble, not of the square around it.
    [u.x, u.y] = [(FX + 0.5 + 12) * S, (FY + 0.5 + 12) * S];
    see(w);
    expect(seen(w, 0)).toEqual([]);
    [u.x, u.y] = [(FX + 0.5 + 9) * S, (FY + 0.5 + 9) * S];
    see(w);
    expect(seen(w, 0)).toEqual([it]);
  });

  it('how much is left of it, in steps of 5%', () => {
    const { w, s } = dome();
    for (const [hp, left] of [[2500, 100], [2499, 100], [2375, 95], [1234, 50], [125, 5], [1, 5]]) {
      s.shieldHp = hp;
      expect(seen(w, 1)[0].left, `${hp}`).toBe(left);
    }
  });

  it('only those that are up: finished, powered, awake, whole and somebody\'s; the building says the same', () => {
    const up = (w: World, s: Structure) => {
      const v = buildView(w, 1, createViewerState(w, 1));
      const flag = !!(v.structures.find((x) => x.id === s.id)!.flags & SF.SHIELD);
      expect(v.you.shields.some((x) => x.id === s.id)).toBe(flag);
      return flag;
    };
    const change: Record<string, (w: World, s: Structure, sim: Sim) => void> = {
      'has no power': cutOff,
      'is under an EMP': (w, s) => void applyStatus(w, s, 'emp', 1, 60),
      'has broken': (w, s) => {
        s.shieldHp = 0;
        s.shieldRebootTick = w.tick + 100;
      },
      'is derelict': (w) => abandonBase(w, 1),
      'is being sold': (_, s, sim) => sim.command(1, { t: 'sell', ids: [s.id] }),
    };
    const { sim, w, s } = dome();
    expect(up(w, s)).toBe(true);
    const site = addStructure(w, 'shield_projector', 1, FX + 20, FY, 0, 'building');
    run(sim, 1);
    expect(up(w, site)).toBe(false);
    for (const [what, act] of Object.entries(change)) {
      const d = dome();
      act(d.w, d.s, d.sim);
      run(d.sim, 1);
      expect(up(d.w, d.s), what).toBe(false);
    }
  });

  it('the building tells how strong its shield is, and from which tick on a broken one comes back', () => {
    const { sim, w, s } = dome();
    const shield = () => buildView(w, 1, createViewerState(w, 1)).structures.find((x) => x.id === s.id)!.shield;
    s.shieldHp = 1500;
    expect(shield()).toBe(1500);
    s.shieldHp = 1;
    s.fx.shAcc = 0;
    const t = under(w, 'rifleman', 6);
    fires(sim, 'rifleman', 10, 0, t);
    expect(shield()).toBe(-s.shieldRebootTick);
    run(sim, DEFENSES.shieldRebootSec * TICK_RATE + 10);
    expect(shield()).toBeGreaterThan(0);
  });

  it('Aegis Drones\' too, wherever they are, but not from inside a transport', () => {
    const { sim, w, s } = dome();
    expect(seen(w, 1).map((b) => b.id)).toEqual([s.id]);
    const drone = unit(w, 'aegis_drone', 1, 20, 0);
    drone.fx.scripted = true;
    run(sim, 1);
    const it = { id: drone.id, owner: 1, x: drone.x, y: drone.y, r: 3, left: 100 };
    expect(seen(w, 1).filter((b) => b.id !== s.id)).toEqual([it]);
    drone.fx.aegisHp = 100;
    expect(seen(w, 1).find((b) => b.id === drone.id)!.left).toBe(25);
    const none = (act: () => void) => {
      act();
      expect(seen(w, 1).map((b) => b.id)).toEqual([s.id]);
      Object.assign(drone, { inside: 0, statuses: [] });
      drone.fx.aegisHp = 100;
      expect(seen(w, 1)).toHaveLength(2);
    };
    none(() => void (drone.inside = 9999));
    none(() => void (drone.fx.aegisHp = 0));
    none(() => void applyStatus(w, drone, 'emp', 1, 60));
  });

  it('what is hidden keeps its shield hidden from others', () => {
    const { sim, w, s } = dome();
    const drone = unit(w, 'aegis_drone', 1, 6, 6);
    drone.fx.scripted = true;
    run(sim, 1);
    scout(w, 9);
    expect(seen(w, 0).map((b) => b.id)).toEqual([s.id, drone.id]);
    s.fx.cloakUntil = w.tick + 100;
    drone.fx.stealth = true;
    expect(seen(w, 0)).toEqual([]);
    expect(seen(w, 1).map((b) => b.id)).toEqual([s.id, drone.id]);
    // (The match is over, nothing is secret any more: D-BR-27.)
    w.phase = 'ended';
    expect(seen(w, 0).map((b) => b.id)).toEqual([s.id, drone.id]);
  });

  it('through the codec', () => {
    const { w } = dome();
    const v = buildView(w, 1, createViewerState(w, 1));
    expect(v.you.shields).toHaveLength(1);
    expect(new SnapshotDecoder().decode(new SnapshotEncoder().encode(v, 0).bytes).view.you.shields).toEqual(v.you.shields);
  });
});
