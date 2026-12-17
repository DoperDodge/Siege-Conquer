// Vision API (owned by the vision agent; implemented with systems/vision.ts). Used by combat (target
// visibility), AI (bots only see their own fog), and networking (interest management, §21.5).
import type { Entity, World } from './types';

/** Is tile visible (currently seen) by a team? */
export function tileVisible(_world: World, _team: number, _tile: number): boolean {
  return true;
}

/** Has a team ever explored this tile? */
export function tileExplored(_world: World, _team: number, _tile: number): boolean {
  return true;
}

/** Can the owner (player id) see this entity right now (fog + stealth/detection + veils)? Own/allied entities: true. */
export function canSee(_world: World, _viewer: number, _e: Entity): boolean {
  return true;
}

/** Temporary vision source (flare, sweep, cache column...). Reveals stealth too if `detect`. */
export function addRevealer(_world: World, _team: number, _x: number, _y: number, _radiusTiles: number, _ticks: number, _detect: boolean): void {}
