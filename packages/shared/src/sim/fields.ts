// Power fields (§15.5 Electric Army): where the machines of the Voltwrights run on the Grid. Around every node of theirs
// that has power, as far as it reaches; around their Core, as far as a Power Node would reach there; and around every
// Coil Rover that is parked.
import { inClass } from '../data/classes';
import { factionStructureId, structureDef, unitDef } from '../data/registry';
import { SUB_PER_TILE, TICK_RATE, secToTicks } from '../math/fixed';
import { ensureGrids, isPowered, nodeRange, nodeRangeOf } from './grid';
import { applyStatus, canAct } from './status';
import { traitParams } from './traits';
import type { Player, Structure, Unit, World } from './types';
import { teamOf } from './world';

/** The trait whose vehicles and aircraft live on batteries: `sec` of driving or shooting, filled up in `fillSec`. */
export const ELECTRIC_ARMY = 'electric_army';

/** A circle, in sub-units. */
export interface PowerField {
  x: number;
  y: number;
  r: number;
}

/** Is it a pylon that stands where it is and works? */
export function pylonUp(world: World, u: Unit): boolean {
  const py = unitDef(u.def).pylon;
  return !!py && u.hp > 0 && !u.inside && canAct(u) && world.tick - u.lastMovedTick >= secToTicks(py.afterSec);
}

/** The fields around the parked pylons of a side. */
export function pylons(world: World, team: number): PowerField[] {
  const out: PowerField[] = [];
  for (const u of world.units.values()) {
    if (u.owner >= 0 && teamOf(world, u.owner) === team && pylonUp(world, u)) out.push({ x: u.x, y: u.y, r: unitDef(u.def).pylon!.radius * SUB_PER_TILE });
  }
  return out;
}

/** How far the power field around a building reaches, in tiles; 0 = there is none. */
export function fieldReach(world: World, s: Structure): number {
  const p = world.players[s.owner];
  if (!p || !traitParams(p.faction, ELECTRIC_ARMY) || !isPowered(world, s)) return 0;
  return s.id === p.coreId ? nodeRangeOf(world, p.id, structureDef(factionStructureId(p.faction, 'power_node'))) : nodeRange(world, s);
}

/** The fields a player's side has, worked out once a tick. */
export function powerFields(world: World, pid: number): readonly PowerField[] {
  let c = world.cache.fields as { tick: number; of: Map<number, PowerField[]> } | undefined;
  if (!c || c.tick !== world.tick) world.cache.fields = c = { tick: world.tick, of: new Map() };
  const team = teamOf(world, pid);
  let out = c.of.get(team);
  if (out) return out;
  c.of.set(team, (out = pylons(world, team)));
  for (const p of world.players) {
    if (p.team !== team || !traitParams(p.faction, ELECTRIC_ARMY)) continue;
    for (const g of ensureGrids(world).grids.values()) {
      if (g.owner !== p.id) continue;
      for (const s of g.members) {
        const tiles = fieldReach(world, s);
        if (tiles) out.push({ x: s.x, y: s.y, r: tiles * SUB_PER_TILE });
      }
    }
  }
  return out;
}

/** Is there power for this side's machines at (x, y)? */
export function inPowerField(world: World, pid: number, x: number, y: number): boolean {
  return powerFields(world, pid).some((f) => (f.x - x) ** 2 + (f.y - y) ** 2 <= f.r * f.r);
}

function runsOnBattery(def: string): boolean {
  const d = unitDef(def);
  return inClass('unit', d, 'vehicles') || inClass('unit', d, 'aircraft');
}

/** What is left in a unit's battery, 0..100; −1 for one that has none. */
export function batteryPct(world: World, u: Unit): number {
  const q = u.owner >= 0 ? traitParams(world.players[u.owner].faction, ELECTRIC_ARMY) : undefined;
  if (!q || !runsOnBattery(u.def)) return -1;
  const full = secToTicks(q.sec as number);
  return Math.ceil((100 * (u.fx.charge ?? full)) / full);
}

/** Is it on the move or shooting? Between two shots it is, too. */
const busy = (world: World, u: Unit) => Math.min(world.tick - u.lastMovedTick, world.tick - u.lastFiredTick) < TICK_RATE || u.cooldowns.some((c) => c > 0);

/** The batteries of a player's vehicles and aircraft: they fill up in a power field and empty outside while the unit is busy. */
export function batteries(world: World, p: Player, sec: number, fillSec: number, lossPct: number): void {
  const full = secToTicks(sec);
  const gain = full / secToTicks(fillSec);
  for (const u of world.units.values()) {
    if (u.owner !== p.id || u.inside || !runsOnBattery(u.def)) continue;
    const had = (u.fx.charge as number | undefined) ?? full;
    const has = inPowerField(world, p.id, u.x, u.y) ? Math.min(full, had + gain) : Math.max(0, had - (busy(world, u) ? 1 : 0));
    if (has !== had) u.fx.charge = has;
    if (!has) applyStatus(world, u, 'drained', 1, 2, lossPct);
  }
}
