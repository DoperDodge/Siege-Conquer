// Movement-related hazards: Grace Veil push-out (§5.1), thin ice (§12.6: Heavy ground units that stay on
// one Thin Ice tile for 2 s fall in, Rimebound immune) and lava (§12.6: hover units take 10% max HP/s).
// Environment damage goes through damageEntity (environment: true, trueDamage).
import { MOVEMENT } from '../../data/constants';
import { TERRAIN } from '../../data/terrain';
import { SUB_PER_TILE, isqrt, secToTicks, tpsToSubPerTick } from '../../math/fixed';
import { cosInt, sinInt } from '../../math/trig';
import { damageEntity } from '../damage';
import type { Unit, World } from '../types';
import { TF_VEIL, openFor, tileOfSub } from './grid';
import type { MoveInfo } from './info';
import type { NavLayer, NavState, NavWorld } from './types';

const ICE_TICKS = secToTicks(MOVEMENT.thinIceSec);
const LAVA_DEN = 100 * 20; // percent × ticks per second
const PUSH = tpsToSubPerTick(MOVEMENT.veilPushTilesPerSec);
/** Push directions tried in order: straight out, ±45°, ±90°. */
const ROTATIONS = [0, 128, -128, 256, -256];

/**
 * §5.1: during grace, enemy units/commanders found inside another team's veil are pushed straight out
 * (away from the nearest veil core). Ground units only move onto tiles their class can stand on (trying
 * ±45°/±90° when the direct way out is blocked). Returns true if the unit was inside an enemy veil.
 */
export function veilPush(world: World, nav: NavWorld, u: Unit, mi: MoveInfo, layer: NavLayer | null, tk: number): boolean {
  const t = tileOfSub(nav, u.x, u.y);
  if ((nav.tflags[t] & TF_VEIL) === 0) return false;
  const vt = nav.veilTeam[t];
  if (vt === tk) return false;
  let cx = 0;
  let cy = 0;
  let best = Infinity;
  for (const v of nav.veils) {
    if (v.tk !== vt) continue;
    const dx = u.x - v.x;
    const dy = u.y - v.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) {
      best = d2;
      cx = v.x;
      cy = v.y;
    }
  }
  if (best === Infinity) return false;
  let dx = u.x - cx;
  let dy = u.y - cy;
  let d = isqrt(dx * dx + dy * dy);
  if (d === 0) {
    const a = (u.id * 389) & 1023;
    dx = cosInt(a);
    dy = sinInt(a);
    d = 4096;
  }
  const st = u.fx.nav as NavState | undefined;
  if (st) st.waitTicks = 0;
  const bx = Math.trunc((dx * PUSH) / d);
  const by = Math.trunc((dy * PUSH) / d);
  const maxX = nav.w * SUB_PER_TILE - 1;
  const maxY = nav.h * SUB_PER_TILE - 1;
  for (const rot of ROTATIONS) {
    const c = cosInt(rot);
    const s = sinInt(rot);
    let nx = u.x + Math.trunc((bx * c - by * s) / 4096);
    let ny = u.y + Math.trunc((bx * s + by * c) / 4096);
    nx = nx < 0 ? 0 : nx > maxX ? maxX : nx;
    ny = ny < 0 ? 0 : ny > maxY ? maxY : ny;
    if (nx === u.x && ny === u.y) continue;
    // Air ignores terrain; ground units only move onto tiles their class can stand on.
    const nt = tileOfSub(nav, nx, ny);
    if (layer && nt !== t && !openFor(world, nav, layer, nt, -1)) continue;
    u.vx = nx - u.x;
    u.vy = ny - u.y;
    u.x = nx;
    u.y = ny;
    return true;
  }
  u.vx = 0;
  u.vy = 0;
  return true;
}

/** Thin ice and lava (§12.6), checked every tick for ground units (idle ones included). */
export function terrainHazards(world: World, nav: NavWorld, u: Unit, mi: MoveInfo): void {
  if (mi.air || u.burrowed) return;
  const t = tileOfSub(nav, u.x, u.y);
  const ter = TERRAIN[nav.eff[t]];
  if (ter.thinIce && mi.heavy && mi.move !== 'hover' && !(u.owner >= 0 && world.players[u.owner].faction === 'rimebound')) {
    if (u.fx.iceTile !== t) {
      u.fx.iceTile = t;
      u.fx.iceSince = world.tick;
    } else if (world.tick - u.fx.iceSince >= ICE_TICKS) {
      damageEntity(world, u, u.hp, { type: 'kinetic', attackerOwner: -1, trueDamage: true, environment: true });
    }
  } else if (u.fx.iceTile !== undefined) {
    delete u.fx.iceTile;
    delete u.fx.iceSince;
  }
  if (ter.lava && mi.move === 'hover') {
    let acc = (u.fx.lavaAcc ?? 0) + u.maxHp * MOVEMENT.lavaHoverPctPerSec;
    if (acc >= LAVA_DEN) {
      const dmg = Math.floor(acc / LAVA_DEN);
      acc -= dmg * LAVA_DEN;
      damageEntity(world, u, dmg, { type: 'fire', attackerOwner: -1, trueDamage: true, environment: true });
    }
    u.fx.lavaAcc = acc;
  }
}
