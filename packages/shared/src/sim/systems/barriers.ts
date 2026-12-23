// Energy Barriers (§10.1, D-BUILD-15). Two emitters of one player in one row or column, with up to 6 free tiles
// between them, hold a beam: other teams' ground units can't enter its tiles and nothing they fire along the ground
// gets through (sim/beams.ts). It drops at once when an emitter loses its power (below 50%), is stunned, switched
// off, sold or lost, or when something is built on the line; it comes back a second after everything is fine
// again, once no enemy stands in its way.
//
// Runs last in the tick, so what a snapshot holds and what the next tick sees are the same.

import { DEFENSES } from '../../data/constants';
import { beams, beamsChanged, beamTileAt, isEmitter, type Beam, type BeamKey, type BeamLink } from '../beams';
import { satisfactionOf } from '../grid';
import { BK_NONE, blockKindOf } from '../nav/grid';
import { canAct } from '../status';
import { isAirborne } from '../targeting';
import type { Structure, World } from '../types';
import { emit, teamOf } from '../world';

const RAISE_TICKS = DEFENSES.energyBarrierRaiseSec * 20;
const MIN_SAT = DEFENSES.energyBarrierMinSatPct * 10_000; // ppm

export function barriers(world: World): void {
  const before = beams(world);
  let changed = false;
  let up = 0;
  for (const s of world.structures.values()) {
    if (!isEmitter(s.def)) continue;
    const ready = holds(world, s);
    for (const key of KEYS) {
      const was = s.fx[key] as BeamLink | undefined;
      const to = ready ? partner(world, s, key) : 0;
      if (!was || was.to !== to) {
        if (was?.up) changed = true;
        if (to) s.fx[key] = { to, at: world.tick + RAISE_TICKS, up: false } satisfies BeamLink;
        else delete s.fx[key];
        continue;
      }
      if (!was.up && world.tick >= was.at && !blocked(world, s, key, to)) {
        was.up = true;
        was.at = world.tick;
        changed = true;
      }
      if (was.up) up++;
    }
  }
  // An emitter that is gone took its links with it.
  if (!changed && up === before.length) return;
  beamsChanged(world);
  const now = beams(world);
  for (const b of now) if (b.since === world.tick) announce(world, 'beam_up', b);
  for (const b of before) if (!now.some((n) => n.a === b.a && n.b === b.b)) announce(world, 'beam_down', b);
}

/** Heard and seen at the middle of the beam: the event doesn't give away an emitter that is out of sight. */
function announce(world: World, id: string, b: Beam): void {
  emit(world, { t: 'fx', id, x: (b.x0 + b.x1) >> 1, y: (b.y0 + b.y1) >> 1, owner: b.owner });
}

const KEYS: readonly BeamKey[] = ['beamE', 'beamS'];

/** Can this emitter hold a beam right now? */
function holds(world: World, s: Structure): boolean {
  return s.owner >= 0 && s.state === 'active' && s.hp > 0 && !s.derelict && canAct(s) && satisfactionOf(world, s) >= MIN_SAT;
}

/** The nearest emitter to the east (or south) that this one can link with, 0 if none. */
function partner(world: World, s: Structure, key: BeamKey): number {
  const W = world.map.width;
  const dx = key === 'beamE' ? 1 : 0;
  const dy = 1 - dx;
  for (let d = 1; d <= DEFENSES.energyBarrierMaxGap + 1; d++) {
    const x = s.tx + dx * d;
    const y = s.ty + dy * d;
    if (x >= W || y >= world.map.height) return 0;
    const o = world.structures.get(world.occ[y * W + x]);
    if (!o || blockKindOf(o.def) === BK_NONE) continue; // a landmine lies in the ground
    return d > 1 && o.owner === s.owner && isEmitter(o.def) && holds(world, o) ? o.id : 0;
  }
  return 0;
}

/** Does somebody the beam would keep out stand on its tiles? */
function blocked(world: World, s: Structure, key: BeamKey, to: number): boolean {
  const o = world.structures.get(to)!;
  const team = teamOf(world, s.owner);
  const W = world.map.width;
  for (const u of world.units.values()) {
    if (u.hp <= 0 || u.inside || isAirborne(u) || teamOf(world, u.owner) === team) continue;
    const t = beamTileAt(world, u.x, u.y);
    const tx = t % W;
    const ty = (t - tx) / W;
    if (key === 'beamE' ? ty === s.ty && tx > s.tx && tx < o.tx : tx === s.tx && ty > s.ty && ty < o.ty) return true;
  }
  return false;
}
