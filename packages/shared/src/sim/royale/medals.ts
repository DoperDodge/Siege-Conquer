// Medals (docs/IDEAS.md #3, D-BR-31): what the other systems call when somebody has done something worth one, and the
// watch over Cores that were almost lost. The table and its numbers are in data/medals.ts.
import { MEDALS, MEDAL_IDS, MEDAL_RULES as R, type MedalId } from '../../data/medals';
import { MILLI, secToTicks } from '../../math/fixed';
import type { Player, Unit, World } from '../types';
import { areEnemies, emit, vox } from '../world';

/**
 * Give a player the medals of one deed: those they don't have yet, the greatest first. They hear about all of them;
 * everybody else only about the greatest one that the feed told them about anyway (`open`).
 */
export function giveMedals(world: World, pid: number, ids: readonly MedalId[]): void {
  const p = world.players[pid];
  if (!world.settings.medals || !p) return;
  let told = false;
  for (const id of MEDAL_IDS) {
    if (!ids.includes(id) || p.stats.medals.some((m) => m.id === id)) continue;
    p.stats.medals.push({ id, tick: world.tick });
    const open = MEDALS[id].open && !told;
    if (open) told = true;
    emit(world, { t: 'medal', player: pid, id, ...(open && { open }) });
    vox(world, pid, `${MEDALS[id].name}.`);
  }
}

/** What a player had (milli-$: cash, materials, army) at the last sample no later than `tick`; −1 before the first. */
function hadAt(p: Player, tick: number): number {
  let had = -1;
  for (const [t, cash, materials, army] of p.stats.history) {
    if (t > tick) break;
    had = cash + materials + army;
  }
  return had;
}

/** `by` destroyed `pid`'s Core. */
export function coreBroken(world: World, by: number, pid: number): void {
  const k = world.players[by];
  const v = world.players[pid];
  const cores = k.stats.coreKills;
  const last = cores.length ? cores[cores.length - 1] : -1;
  cores.push(world.tick);
  const ids: MedalId[] = ['base_breaker'];
  if (cores.length >= R.conquerorCores) ids.push('conqueror');
  if (last >= 0 && world.tick - last <= secToTicks(R.doubleSec)) ids.push('double_kill');
  if (v.mostWantedUntil > world.tick) ids.push('bounty_hunter');
  const then = world.tick - secToTicks(R.giant.agoSec);
  const theirs = hadAt(v, then);
  if (theirs >= R.giant.minWorth * MILLI && theirs * 100 >= hadAt(k, then) * R.giant.pct) ids.push('giant_slayer');
  if (k.fx.coreLostTo === pid) ids.push('payback');
  if (k.stats.unitsLost - (k.fx.lostAtCore ?? 0) < R.untouchableUnits) ids.push('untouchable');
  k.fx.lostAtCore = k.stats.unitsLost;
  v.fx.coreLostTo = by;
  giveMedals(world, by, ids);
}

/** `by` destroyed a unit; `killer` is the unit that did it, if it still stands, with this kill counted. */
export function unitKilled(world: World, by: number, victim: Unit, killer: Unit | undefined): void {
  if (victim.owner < 0 || !areEnemies(world, by, victim.owner)) return;
  const ids: MedalId[] = [];
  if (world.timers.firstBlood === undefined) {
    world.timers.firstBlood = world.tick;
    ids.push('first_blood');
  }
  if (victim.isCommander && killer?.isCommander) ids.push('ace');
  if (killer && killer.kills >= R.legendKills) ids.push('living_legend');
  const times = ((world.players[by].fx.killTicks as number[] | undefined) ??= []);
  times.push(world.tick);
  if (times.length > R.massacre.kills) times.shift();
  if (times.length === R.massacre.kills && world.tick - times[0] <= secToTicks(R.massacre.sec)) ids.push('massacre');
  if (ids.length) giveMedals(world, by, ids);
}

/** Twice a second: a Core that was almost gone, and is safe again. */
export function medalsTick(world: World): void {
  if (!world.settings.medals || world.tick % 10 !== 0) return;
  for (const p of world.players) if (p.alive) watchCore(world, p);
}

function watchCore(world: World, p: Player): void {
  const c = world.structures.get(p.coreId);
  if (!c) {
    p.fx.coreInDanger = false;
    return;
  }
  if (c.hp * 100 < c.maxHp * R.closeCall.underPct) p.fx.coreInDanger = true;
  else if (p.fx.coreInDanger && c.hp * 100 >= c.maxHp * R.closeCall.safePct) {
    p.fx.coreInDanger = false;
    giveMedals(world, p.id, ['close_call']);
  }
}
