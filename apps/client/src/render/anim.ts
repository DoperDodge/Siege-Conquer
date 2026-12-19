// Animation and facing choices (§19.1 rules 4 and 10, §19.2): which pre-drawn frame an entity shows. Pure.
//
// Frame-based animation runs at the sheet's fps (8–12) off the wall clock, independent of the 60 fps loop; each
// entity gets a phase from its id so a squad doesn't animate in lockstep. Directions are never rotated sprites:
// a facing maps to one of the sheet's 8 or 16 pre-drawn (or mirrored) directions.
import type { StructureState } from '@fallpoint/shared';
import { UF } from '@fallpoint/shared/net/index';

/** Sheet direction for a 16-direction facing bucket (0 = east, clockwise): 8-dir sheets use (f + 1) >> 1 & 7. */
export function sheetDir(dirs: number, facing16: number): number {
  if (dirs <= 1) return 0;
  const f = ((facing16 % 16) + 16) % 16;
  return dirs === 8 ? ((f + 1) >> 1) & 7 : f;
}

/** Nearest of `dirs` directions (0 = east, clockwise on screen, y down) for a vector; 0 for a zero vector. */
export function dirOf(dx: number, dy: number, dirs = 16): number {
  if (dx === 0 && dy === 0) return 0;
  const a = Math.atan2(dy, dx); // −π..π, clockwise on screen because y points down
  const d = Math.round((a / (2 * Math.PI)) * dirs);
  return ((d % dirs) + dirs) % dirs;
}

/** Per-entity animation phase (frames) so neighbours don't animate in lockstep. */
export function phaseOf(id: number): number {
  return (Math.imul(id | 0, 0x9e3779b1) >>> 24) & 7;
}

/** Looping frame index at `fps` for a wall-clock time. */
export function loopFrame(frames: number, fps: number, nowMs: number, phase = 0): number {
  if (frames <= 1) return 0;
  return (Math.floor((nowMs * fps) / 1000) + phase) % frames;
}

/**
 * Body animation for a unit sheet given its view flags: infantry/beasts walk/shoot/idle; vehicles roll their
 * 'move' frames only while moving; commanders thrust while moving or boosting and hover otherwise; aircraft
 * always animate (rotors, engines). Unknown names fall back to the sheet's first animation in the art library.
 */
export interface AnimChoice {
  anim: string;
  /** Loop at the sheet fps (false = hold frame `frame`). */
  animate: boolean;
  frame: number;
}

export function createAnimChoice(): AnimChoice {
  return { anim: 'idle', animate: true, frame: 0 };
}

export function unitAnim(anims: Readonly<Record<string, number>>, flags: number, air: boolean, out: AnimChoice): AnimChoice {
  out.animate = true;
  out.frame = 0;
  if (anims.walk !== undefined) {
    out.anim = flags & UF.FIRING && anims.shoot !== undefined ? 'shoot' : flags & UF.MOVING ? 'walk' : 'idle';
  } else if (anims.thrust !== undefined) {
    out.anim = flags & (UF.MOVING | UF.BOOSTING) ? 'thrust' : 'hover';
  } else if (anims.move !== undefined) {
    out.anim = 'move';
    out.animate = air || (flags & UF.MOVING) !== 0;
  } else {
    out.anim = 'idle';
  }
  return out;
}

export type StructureAnim = 'idle' | 'damaged' | 'build';

/** Structures at or below this HP fraction show their damaged frames (§19.2 "damaged variant"). */
export const DAMAGED_FRACTION = 0.5;

/**
 * Structure frame choice: construction shows the 3 build stages by progress (selling plays them backwards),
 * plans and packed structures hold idle frame 0 (plans are drawn dithered by the caller), and active structures
 * loop idle, or damaged when at half HP or less (animate = loop at the sheet fps).
 */
export function structureAnim(state: StructureState, progress: number, hp: number, maxHp: number, out: AnimChoice): AnimChoice {
  const stage = Math.max(0, Math.min(2, Math.floor((progress * 3) / 1000)));
  out.animate = false;
  switch (state) {
    case 'building':
      out.anim = 'build';
      out.frame = stage;
      break;
    case 'selling':
      out.anim = 'build';
      out.frame = 2 - stage;
      break;
    case 'plan':
    case 'packed':
      out.anim = 'idle';
      out.frame = 0;
      break;
    default:
      out.anim = maxHp > 0 && hp <= maxHp * DAMAGED_FRACTION ? 'damaged' : 'idle';
      out.frame = 0;
      out.animate = true;
  }
  return out;
}

/**
 * Core 'unfold' frame during the landing (§4.4: petals open between the pod's impact and touchdown): frame
 * floor(progress · frames), clamped to 0..frames−1 (the first frame before impact, the last one at touchdown).
 */
export function unfoldFrame(renderTick: number, impactTick: number, endTick: number, frames: number): number {
  if (frames <= 1) return 0;
  const t = (renderTick - impactTick) / Math.max(1, endTick - impactTick);
  return Math.max(0, Math.min(frames - 1, Math.floor(t * frames)));
}

/** Health bar fill color (master index): green above 66%, yellow above 33%, red below. */
export function healthColor(hp: number, maxHp: number): number {
  const r = maxHp > 0 ? hp / maxHp : 0;
  return r > 0.66 ? 31 : r > 0.33 ? 18 : 15;
}

/** Filled pixels of a `w`-px health bar (at least 1 while alive). */
export function healthFill(hp: number, maxHp: number, w: number): number {
  if (hp <= 0 || maxHp <= 0) return 0;
  return Math.max(1, Math.min(w, Math.round((hp / maxHp) * w)));
}
