// Home defence with Guardians (§10.3, §24 Defense): a Guardian Bay in the opening, Guardians kept up out of materials, sent
// against raiders and back to their post, and counted by both sides when they weigh a fight.
import { describe, expect, it } from 'vitest';
import { BOT_LEVELS, BUILD_ORDERS, type BotLevel } from '../../data/ai';
import { unitDef } from '../../data/registry';
import { MILLI, SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import { benchCommander, core, player, run, see, weaponsFree, wire } from '../../sim/__tests__/helpers';
import { placeBuilt } from '../../sim/systems/construction';
import type { Unit } from '../../sim/types';
import { strength } from '../army';
import { army, botSim, peek } from './helpers';

const S = SUB_PER_TILE;
const T = TICK_RATE;

/** A bot with a powered Guardian Bay and an Exchange, weapons free, both commanders out of the way. */
function bayed(level: BotLevel = 'normal') {
  const b = botSim(level, 0);
  const w = b.sim.world;
  weaponsFree(w);
  benchCommander(w, 0);
  benchCommander(w, 1);
  const c = core(b.sim, 0);
  const at = (def: string, dx: number, dy: number) => wire(w, placeBuilt(w, def, 0, c.tx + dx, c.ty + dy));
  at('barracks', 8, -5);
  at('exchange', 0, -5);
  const bay = at('guardian_bay', -8, 0);
  for (let i = 0; i < 4; i++) at('wind_turbine', -14 + 3 * i, -12);
  const p = player(b.sim);
  p.cash = 0;
  const guards = (def?: string): Unit[] => [...w.units.values()].filter((u) => u.owner === 0 && u.hp > 0 && unitDef(u.def).flags?.includes('guardian') && (!def || u.def === def));
  return { ...b, w, p, home: c, bay, guards };
}

describe('Guardians', () => {
  it('are part of the opening: the Bay goes up while the Locator still has to wait', () => {
    const steps = BUILD_ORDERS.standard.map((s) => ('s' in s ? s.s : ''));
    expect(steps).toContain('guardian_bay');
    expect(steps.indexOf('guardian_bay')).toBeLessThan(steps.indexOf('locator_array'));
  });

  it('are kept up out of materials, whatever the level asks for', () => {
    const { sim, p, guards } = bayed();
    p.materials.iron = p.materials.copper = p.materials.rubber = p.materials.silicon = 900 * MILLI;
    const want = Object.entries(BOT_LEVELS.normal.guards);
    run(sim, 150 * T);
    for (const [id, n] of want) if (unitDef(id).tier === 1) expect(guards(id)).toHaveLength(n);
    // One falls: another one takes its place.
    const lost = guards('warden_mech')[0];
    lost.hp = 0;
    sim.world.units.delete(lost.id);
    run(sim, 30 * T);
    expect(guards('warden_mech')).toHaveLength(BOT_LEVELS.normal.guards.warden_mech);
  });

  it('get their rubber from the Exchange when cash is left over', () => {
    const { sim, p, guards, sent } = bayed();
    p.materials.rubber = 0;
    p.materials.iron = p.materials.copper = 900 * MILLI;
    p.cash = 5000 * MILLI;
    run(sim, 60 * T);
    expect(sent.some((c) => c.t === 'exchange' && c.material === 'rubber' && c.buy)).toBe(true);
    expect(guards('warden_mech').length).toBeGreaterThan(0);
  });

  it('go for raiders in the base, and back to their post afterwards', () => {
    const { sim, bot, w, home } = bayed();
    const [hx, hy] = [Math.floor(home.x / S), Math.floor(home.y / S)];
    const post = peek(bot).guardPost(w) as { x: number; y: number };
    const [px, py] = [Math.floor(post.x / S), Math.floor(post.y / S)];
    const guards = army(sim, 0, 'warden_mech', 4, px, py);
    run(sim, 2 * T);
    // Raiders on the other side of the base, further away than Guardians look after themselves.
    const side = { x: hx + Math.sign(hx - px || 1) * 9, y: hy + Math.sign(hy - py || 1) * 9 };
    const raiders = army(sim, 1, 'rifleman', 3, side.x, side.y);
    for (const r of raiders) r.stance = 'hold_fire';
    run(sim, 25 * T); // about 22 tiles at 1.2 tiles/s
    expect(Math.min(...raiders.map((r) => (r.hp > 0 ? r.hp : 0)))).toBeLessThan(unitDef('rifleman').hp);
    for (const r of raiders) {
      r.hp = 0;
      w.units.delete(r.id);
    }
    run(sim, 40 * T);
    for (const g of guards) expect(Math.hypot(g.x - post.x, g.y - post.y)).toBeLessThan(11 * S);
  });

  it('stay at home when a wave leaves', () => {
    const { sim, bot, w, p } = bayed();
    const m = peek(bot).muster(w) as { x: number; y: number };
    const [mx, my] = [Math.floor(m.x / S), Math.floor(m.y / S)];
    const guards = army(sim, 0, 'warden_mech', 4, mx, my + 2);
    const tanks = army(sim, 0, 'battle_tank', 6, mx - 2, my - 1);
    peek(bot).launch(w, p, tanks);
    run(sim, 10 * T);
    for (const g of guards) {
      expect(peek(bot).waveIds.has(g.id)).toBe(false);
      expect(peek(bot).reserves.has(g.id)).toBe(false);
    }
  });
});

describe('weighing a fight', () => {
  it('counts Guardians by what they can do: they have no price in cash', () => {
    const { sim, w, p } = bayed();
    const [warden] = army(sim, 1, 'warden_mech', 1, 190, 180);
    const [tank] = army(sim, 1, 'battle_tank', 1, 190, 184);
    const worth = (u: Unit): number => strength(w, p, [u]);
    expect(worth(warden)).toBeGreaterThan(worth(tank) / 4);
    expect(worth(warden)).toBeLessThan(worth(tank));
    warden.hp = Math.floor(warden.maxHp / 4);
    expect(worth(warden)).toBeGreaterThan(0);
    expect(worth(warden) * 2).toBeLessThanOrEqual(strength(w, p, army(sim, 1, 'warden_mech', 1, 194, 180)) + 1);
  });

  it('an attacker sees the Guardians around an enemy Core as defenders', () => {
    const { sim, bot, w, p } = bayed();
    const far = core(sim, 1);
    const [fx, fy] = [Math.floor(far.x / S), Math.floor(far.y / S)];
    const mine = army(sim, 0, 'battle_tank', 4, 60, 70);
    const worth = (f: unknown) => peek(bot).worth(w, p, f) as number;
    const before = worth(peek(bot).foesAt(far, 14, mine));
    army(sim, 1, 'warden_mech', 6, fx - 6, fy - 5);
    army(sim, 0, 'scout_bike', 1, fx - 14, fy - 5);
    see(w);
    peek(bot).perceive(w, p);
    expect(worth(peek(bot).foesAt(far, 14, mine))).toBeGreaterThan(before + 1000);
  });
});
