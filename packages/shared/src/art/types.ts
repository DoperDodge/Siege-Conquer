// Sprite sheet model shared by the placeholder generator (§19.6), the atlas packer, the PNG/JSON tools and the
// client texture loader. Pure data: no DOM, no Pixi.
//
// Direction convention matches math/trig.ts: dir 0 = east, increasing clockwise on screen (16 dirs: 4 = south,
// 8 = west, 12 = north; 8 dirs: 2 = south, 4 = west, 6 = north). Sprites are never rotated at runtime
// (§19.1 rule 4): every direction is a pre-drawn frame. Left/right-symmetric sheets store only the 9 (or 5)
// directions from north through east to south and mirror the rest ("draw 9, mirror 7").

import type { IndexedImage } from './image';

export type SpriteKind =
  | 'infantry'
  | 'beast'
  | 'vehicle'
  | 'turret'
  | 'aircraft'
  | 'commander'
  | 't3'
  | 'deployed'
  | 'shadow'
  | 'structure'
  | 'barrel'
  | 'projectile'
  | 'explosion'
  | 'effect'
  | 'cameo'
  | 'icon'
  | 'terrain'
  | 'edge'
  | 'ore'
  | 'pickup';

/** Kinds that are unit bodies: the team ramp must cover ≥ 15% of their opaque pixels (§19.3). */
export const UNIT_BODY_KINDS: readonly SpriteKind[] = ['infantry', 'beast', 'vehicle', 'aircraft', 'commander', 't3', 'deployed'];

export interface SpriteFrame {
  anim: string;
  /** Stored direction (for mirrored sheets only the canonical directions are stored). */
  dir: number;
  frame: number;
  img: IndexedImage;
}

export interface SpriteSheet {
  /** Unique key, e.g. 'u/battle_tank', 'u/battle_tank#turret', 's/barracks', 'tile/grass'. */
  key: string;
  kind: SpriteKind;
  /** Frame canvas size in native pixels (§19.2). */
  w: number;
  h: number;
  /** Logical direction count. */
  dirs: 1 | 8 | 16;
  /** True when only canonical directions are stored and the others are horizontal mirrors. */
  mirror: boolean;
  /** Animation name → frame count, in display order. */
  anims: Record<string, number>;
  /** Pivot in canvas pixels: ground contact / footprint origin. Renderers place this at the entity position. */
  anchor: { x: number; y: number };
  /** Contains team-ramp indices (64–67) that must be palette-swapped before display. */
  team: boolean;
  /** Playback rate for frame animations, 8–12 fps (§19.1 rule 10). */
  fps: number;
  frames: SpriteFrame[];
  /** Free-form extras (footprint, overhang, altitude, ...). */
  meta?: Record<string, number | string | boolean>;
}

/** Canonical stored directions for mirrored 16-direction sheets: north → east → south. */
export const DRAWN_DIRS_16: readonly number[] = [12, 13, 14, 15, 0, 1, 2, 3, 4];
/** Canonical stored directions for mirrored 8-direction sheets. */
export const DRAWN_DIRS_8: readonly number[] = [6, 7, 0, 1, 2];

/** Directions a sheet stores frames for. */
export function storedDirs(dirs: number, mirror: boolean): number[] {
  if (dirs === 1) return [0];
  if (!mirror) return Array.from({ length: dirs }, (_, i) => i);
  return [...(dirs === 16 ? DRAWN_DIRS_16 : DRAWN_DIRS_8)];
}

/**
 * Map a logical direction to the stored one. A horizontal mirror maps angle θ to 180° − θ, i.e.
 * dir d → (dirs/2 − d) mod dirs. Returns `flip` = true when the stored frame must be drawn mirrored.
 */
export function resolveDir(dirs: number, mirror: boolean, dir: number): { dir: number; flip: boolean } {
  if (dirs <= 1) return { dir: 0, flip: false };
  const d = ((dir % dirs) + dirs) % dirs;
  if (!mirror) return { dir: d, flip: false };
  const q = dirs / 4; // south
  // Stored range is [north .. east .. south] = dirs*3/4 .. dirs-1, 0 .. dirs/4.
  if (d <= q || d >= dirs - q) return { dir: d, flip: false };
  return { dir: (dirs / 2 - d + dirs) % dirs, flip: true };
}

/** Atlas frame name: `${key}:${anim}:${dir}:${frame}`. */
export function frameName(key: string, anim: string, dir: number, frame: number): string {
  return `${key}:${anim}:${dir}:${frame}`;
}

export function findFrame(sheet: SpriteSheet, anim: string, dir: number, frame: number): SpriteFrame | undefined {
  return sheet.frames.find((f) => f.anim === anim && f.dir === dir && f.frame === frame);
}

/** Expected stored frame count of a sheet (lint / tests). */
export function expectedFrameCount(sheet: Pick<SpriteSheet, 'dirs' | 'mirror' | 'anims'>): number {
  const nd = storedDirs(sheet.dirs, sheet.mirror).length;
  let n = 0;
  for (const k of Object.keys(sheet.anims)) n += sheet.anims[k] * nd;
  return n;
}

/** Everything the generator produces. */
export interface ArtSet {
  sheets: SpriteSheet[];
  byKey: Map<string, SpriteSheet>;
}

// ------------------------------------------------------------------------------------------- key conventions

/** Unit body sheet key (commanders get one per tier because their canvas grows: 16/20/24 px). */
export function unitSpriteKey(defId: string): string {
  return `u/${defId}`;
}
/** Separate turret layer of a vehicle / walker (same canvas + anchor as the body, own facing). */
export function unitTurretKey(defId: string): string {
  return `u/${defId}#turret`;
}
/** What a unit is once it has set itself up (§11.6), a canvas of its own: `setup` on the way there, then `idle`. The turret goes on top. */
export function unitDeployedKey(defId: string): string {
  return `u/${defId}#deployed`;
}
/** Ground shadow of an aircraft / commander (draw at ground position; body is offset up by altitude). */
export function unitShadowKey(defId: string): string {
  return `u/${defId}#shadow`;
}
/** Structure body sheet; rotated variants (sprite.rotations 4) get `@1..@3` (90° steps clockwise). */
export function structureSpriteKey(defId: string, rotation = 0): string {
  return rotation % 4 === 0 ? `s/${defId}` : `s/${defId}@${rotation % 4}`;
}
/** Direction-framed barrel layer of a turret structure. */
export function structureBarrelKey(defId: string): string {
  return `s/${defId}#barrel`;
}
export function cameoKey(defId: string): string {
  return `cameo/${defId}`;
}
export function iconKey(name: string, size: 8 | 12 = 8): string {
  return `icon${size}/${name}`;
}
export function terrainKey(terrainId: number): string {
  return `tile/${terrainId}`;
}
/** 16-frame Wang edge overlay of a terrain (frame = NESW neighbour mask, see art/terrain.ts). */
export function terrainEdgeKey(terrainId: number): string {
  return `edge/${terrainId}`;
}
export function oreKey(oreId: number): string {
  return `ore/${oreId}`;
}
