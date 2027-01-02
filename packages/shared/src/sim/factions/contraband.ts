// Contraband (§15.1, data/contraband.ts): what a Black Market sells on the side. The ship has up to three pieces in its hold
// and uses them like abilities of its own; a piece that can't be used where it is meant to stays there (like a Relic,
// D-BR-14). The market also buys Relics.
import { CONTRABAND_MAX_HELD, FENCE_PRICE, contrabandDef } from '../../data/contraband';
import { hasStructureDef, structureDef } from '../../data/registry';
import { MILLI, secToTicks } from '../../math/fixed';
import { castAbility, defineAbility } from '../abilities';
import { damageEntity } from '../damage';
import { LACK_VOX, earn } from '../resources';
import { informantPing } from '../royale/locator';
import { defineCommand } from '../systems/apply';
import type { Player, Unit, World } from '../types';
import { addSmoke } from '../visibility';
import { emit, vox } from '../world';

/** Has the player a finished market that deals in such things? */
function hasFence(p: Player): boolean {
  for (const id of p.tech) if (hasStructureDef(id) && structureDef(id).market?.contraband) return true;
  return false;
}

defineCommand('contraband_buy', (world, pid, cmd) => {
  const p = world.players[pid];
  const d = contrabandDef(cmd.item);
  if (!d || !hasFence(p) || p.contraband.length >= CONTRABAND_MAX_HELD) return;
  if (p.cash < d.price * MILLI) {
    vox(world, pid, LACK_VOX.funds, 2);
    return;
  }
  p.cash -= d.price * MILLI;
  p.contraband.push(d.id);
});

defineCommand('contraband', (world, pid, cmd) => {
  const p = world.players[pid];
  const slot = p.contraband.indexOf(cmd.item);
  const ship = world.units.get(p.commanderId);
  if (slot < 0 || !ship) return;
  if (castAbility(world, ship, contrabandDef(cmd.item)!, cmd.x, cmd.y, cmd.target)) p.contraband.splice(slot, 1);
  else vox(world, pid, 'Invalid target.', 2);
});

/** Fence the Goods: the price is the price, the Golden Hoard doesn't add to it. */
defineCommand('fence', (world, pid, cmd) => {
  const p = world.players[pid];
  if (!hasFence(p) || !p.relics[cmd.slot]) return;
  p.relics.splice(cmd.slot, 1);
  earn(p, FENCE_PRICE * MILLI);
});

defineAbility('smoke_bomb', ({ world, ability, x, y }) => {
  const q = ability.params as { radius: number; sec: number };
  addSmoke(world, x, y, q.radius, secToTicks(q.sec));
  return true;
});

defineAbility('informant', ({ world, caster, ability }) => informantPing(world, caster, ability.params.errorPct as number));

// ------------------------------------------------------------------------------------------ Sticky Mine
/** What is stuck to a vehicle (`fx.mine`): when it goes off, how hard, and whose it is. */
interface StickyMine {
  at: number;
  damage: number;
  by: number;
  ship: number;
}

defineAbility('sticky_mine', ({ world, caster, ability, target }) => {
  const u = world.units.get(target)!;
  if (u.fx.mine) return false; // one at a time
  const q = ability.params as { damage: number; fuseSec: number };
  u.fx.mine = { at: world.tick + secToTicks(q.fuseSec), damage: q.damage, by: caster.owner, ship: caster.id } satisfies StickyMine;
  return true;
});

/** Is one ticking on this unit? */
export function isMined(u: Unit): boolean {
  return !!u.fx.mine;
}

/** Per tick: it goes off when its time has come, in the hold of whatever carries the vehicle by then. */
export function stickyMineTick(world: World, u: Unit): void {
  const m = u.fx.mine as StickyMine | undefined;
  if (!m || world.tick < m.at) return;
  delete u.fx.mine;
  const e = world.units.get(u.inside) ?? u;
  damageEntity(world, e, m.damage, { type: 'explosive', attackerId: m.ship, attackerOwner: m.by, trueDamage: true });
  emit(world, { t: 'fx', id: 'boom', x: e.x, y: e.y, owner: m.by });
}
