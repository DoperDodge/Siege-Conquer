// VOLTWRIGHTS (§15.5).
import { entityIs, inClass } from '../../data/classes';
import type { StatusId } from '../../data/types';
import { MILLI, SUB_PER_TILE, secToTicks } from '../../math/fixed';
import { defineAbility } from '../abilities';
import { damageEntity } from '../damage';
import { ELECTRIC_ARMY, batteries } from '../fields';
import { castWorks } from '../fieldworks';
import { mainSatisfaction } from '../grid';
import { moveInfo } from '../nav/info';
import { addCash } from '../resources';
import { forUnitsInRadius } from '../spatial';
import { applyStatus } from '../status';
import { defineStructureAbility } from '../structabilities';
import { dist2ToRect } from '../targeting';
import { defineTrait } from '../traits';
import type { Entity, World } from '../types';
import { liveWireAt } from '../wires';
import { areEnemies, emit, getEntity, pvpAllowed } from '../world';

/** Sell the Surplus: what is left over earns $1/s for every `pu` PU/s, `max` $/s at most. */
defineTrait('sell_surplus', {
  surplus(world, p, q, left) {
    const perSec = Math.min((q.max as number) * MILLI, left / (q.pu as number));
    const acc = (p.fx.surplusAcc ?? 0) + perSec;
    const pay = Math.floor(acc / 20);
    p.fx.surplusAcc = acc - pay * 20;
    if (pay > 0) addCash(world, p, pay, 'surplus');
  },
});

/** Live Wires: enemies on the ground who touch a line between two nodes get a shock, one every `everySec`. */
defineTrait('live_wires', {
  tick(world, p, q) {
    const every = secToTicks(q.everySec as number);
    for (const u of world.units.values()) {
      if (u.owner < 0 || u.hp <= 0 || u.inside || world.tick - (u.fx.shockedAt ?? -every) < every) continue;
      if (!areEnemies(world, p.id, u.owner) || !entityIs(u, 'ground_units')) continue;
      const w = liveWireAt(world, p.id, u.x, u.y, moveInfo(u.def).radius + SUB_PER_TILE / 8);
      if (!w || !pvpAllowed(world, p.id, u.owner)) continue;
      u.fx.shockedAt = world.tick;
      damageEntity(world, u, q.damage as number, { type: 'electric', attackerId: w.a.id, attackerOwner: p.id });
      emit(world, { t: 'fx', id: 'live_wire', x: u.x, y: u.y, owner: p.id });
    }
  },
});

/** Has the Main Grid all the power it needs? */
const fed = (world: World, pid: number) => mainSatisfaction(world, pid) >= 1_000_000;

/** Conductor Towers claim more ground while the Main Grid has all the power it needs. */
defineTrait('conductor_towers', {
  stats: { buildRadiusPct: (world, p, q, kind, def, v) => (inClass(kind, def, 'role:core_tower') && fed(world, p.id) ? (v * (q.fedPct as number)) / 100 : v) },
  tick(world, p) {
    const now = fed(world, p.id);
    if (p.fx.towersFed !== now) p.buildAreaDirty = true;
    p.fx.towersFed = now;
  },
});

/** Discharge: the bank empties itself into a pulse that puts out the enemies' vehicles, aircraft and buildings around it. */
defineStructureAbility('discharge', (world, s, a) => {
  const q = a.params as Record<string, number>;
  if (s.batteryStored < q.minPU * MILLI) return false;
  s.batteryStored = 0;
  const r = q.radius * SUB_PER_TILE;
  const hit = (e: Entity) => {
    if (areEnemies(world, s.owner, e.owner)) applyStatus(world, e, 'emp', 1, secToTicks(q.sec), 0, s.id);
  };
  forUnitsInRadius(world, s.x, s.y, r, hit);
  for (const o of world.structures.values()) if (o.owner >= 0 && dist2ToRect(s.x, s.y, o) <= r * r) hit(o);
  return true;
});

/** Overcharge: whatever the ship points at gets that much more done for a while. Two of them do no more than one. */
defineAbility('overcharge', ({ world, caster, ability, target }) => {
  const q = ability.params as Record<string, number>;
  applyStatus(world, getEntity(world, target)!, 'overcharged', 1, secToTicks(q.durationSec), q.pct, caster.id);
  return true;
});

// What a Linesman puts up in the field.
defineAbility('field_node', castWorks);

/** Electric Army: vehicles and aircraft live on their batteries wherever there is no power field. */
defineTrait(ELECTRIC_ARMY, {
  tick: (world, p, q) => batteries(world, p, q.sec as number, q.fillSec as number, q.lossPct as number),
});

/** Brownouts: troops are only as fast as the Main Grid is well fed. */
defineTrait('brownouts', {
  stats: { pacePct: (world, p, _q, kind, def, v) => (inClass(kind, def, 'troops') ? (v * mainSatisfaction(world, p.id)) / 1_000_000 : v) },
});

/** Some statuses last longer on its things. */
defineTrait('status_longer', {
  status: (_world, _p, q, _e, id: StatusId, ticks) => (id === q.id ? (ticks * (q.pct as number)) / 100 : ticks),
});
