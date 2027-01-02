// Per-frame render context shared by the renderer's sub-modules (entities, effects, overlays, tactical, bench),
// plus small caches every module needs: team ramps by owner, unit/structure sheet keys and bounds, ring textures
// and the "drawn entity" marks that overlays use for brackets and health bars. Everything here is reused
// between frames (no per-frame allocation once warm).
import { PX_PER_TILE, hasStructureDef, hasUnitDef, unitDef, type UnitDef } from '@fallpoint/shared';
import { findFrame, opaqueBounds, resolveDir, structureBarrelKey, structureSpriteKey, unitDeployedKey, unitShadowKey, unitSpriteKey, unitTurretKey, type SpriteSheet } from '@fallpoint/shared/art/index';
import type { RampDef } from '@fallpoint/shared/data/palette';
import type { Texture } from 'pixi.js';
import { indexedTexture, rampOf, type ArtLibrary } from '../assets/art';
import type { GameClient } from '../game/client';
import type { ClientState } from '../game/state';
import type { CoreBlasts, FxClock } from './blast';
import type { Garrisons } from './garrison';
import { circleOutline, ringImage } from './shapes';
import type { DitherCache, FrameCache, SpriteLayer, Swatches } from './sprites';
import type { ViewGeom } from './view';

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RenderCtx {
  client: GameClient;
  st: ClientState;
  lib: ArtLibrary;
  frames: FrameCache;
  dither: DitherCache;
  swatch: Swatches;
  rings: RingCache;
  art: ArtKeys;
  marks: MarkList;
  geom: ViewGeom;
  /** Visible world rect (world px) grown by a sprite margin, for culling. */
  cull: Rect;
  now: number;
  /** The effects' clock, and the Cores going up (blast.ts). */
  fx: FxClock;
  blasts: CoreBlasts;
  /** Who stands on which building (garrison.ts). */
  garrisons: Garrisons;
  /** Team ramp of an owner id (neutral for −1 / unknown). */
  ramp(owner: number): RampDef;
}

/** Team ramp lookup through the client's player list. */
export function rampForOwner(client: GameClient, owner: number): RampDef {
  return rampOf(owner >= 0 ? client.player(owner)?.color : undefined);
}

// ------------------------------------------------------------------------------------------ sheet keys & bounds
export type BlipClass = 'infantry' | 'vehicle' | 'aircraft' | 'commander';

export interface UnitArt {
  def: UnitDef;
  body: string;
  turret: string | null;
  shadow: string | null;
  dirs: number;
  fps: number;
  anims: Readonly<Record<string, number>>;
  /** Screen lift of the body above its shadow (aircraft / commanders), px. */
  altitude: number;
  air: boolean;
  blip: BlipClass;
  /** Opaque bounds of the body relative to its anchor (union over all frames, both mirror sides). */
  box: Rect;
  /** Has a 'die' animation (infantry / beasts) for corpses. */
  die: boolean;
  /** Where its gun ends; null if it has none that turns. */
  muzzle: Muzzle | null;
  setUp: SetUpArt | null;
}

/** Where a unit fires from: px ahead of its middle, to its right, and above the ground. */
export interface Muzzle {
  f: number;
  r: number;
  z: number;
  /** It is the glass of a lamp that lightning comes out of, not a barrel. */
  glass: boolean;
}

/** What a unit sets itself up as (§11.6). */
export interface SetUpArt {
  key: string;
  /** Pictures of the way there. */
  steps: number;
  /** Opaque bounds relative to the anchor, for each step (after the last one: set up) and each of the 16 directions. */
  boxes: readonly (readonly Rect[])[];
  /** How high above the ground its extra guns stand, px. */
  gunZ: number;
  /** It is a coil then, without a turret: how high the ball is that its lightning comes from, px (0 = it isn't). */
  fireZ: number;
}

export interface StructArt {
  /** Body key per rotation (falls back to rotation 0 when a rotation isn't drawn). */
  keys: string[];
  /** Sprite rows above the footprint per rotation (§19.2: up to 8 px top overhang). */
  overhang: number[];
  barrel: string | null;
  /** How far above the middle of its footprint the ball of a coil is that its lightning comes from, px (0 = it isn't one). */
  fireZ: number;
  fps: number;
  anims: Readonly<Record<string, number>>;
  /** Footprint width of the rotation-0 sheet (tiles), to recognise transposed ghosts. */
  footprintW: number;
}

function sheetBounds(sheet: SpriteSheet): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const f of sheet.frames) {
    const { w, h, px } = f.img;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (px[y * w + x] === 255) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x0 === Infinity) return { x0: -4, y0: -4, x1: 4, y1: 4 };
  // Relative to the anchor; mirrored frames are reflected about it, so take the symmetric union.
  const ax = sheet.anchor.x;
  const ay = sheet.anchor.y;
  let rx0 = x0 - ax;
  let rx1 = x1 + 1 - ax;
  if (sheet.mirror) {
    const m = Math.max(-rx0, rx1);
    rx0 = -m;
    rx1 = m;
  }
  return { x0: rx0, y0: y0 - ay, x1: rx1, y1: y1 + 1 - ay };
}

/** A number that the picture brings along; 0 if it doesn't. */
const num = (sheet: SpriteSheet, key: string): number => (typeof sheet.meta?.[key] === 'number' ? sheet.meta[key] : 0);

function muzzleArt(sheet: SpriteSheet | undefined): Muzzle | null {
  if (typeof sheet?.meta?.muzzleF !== 'number') return null;
  return { f: sheet.meta.muzzleF, r: num(sheet, 'muzzleR'), z: num(sheet, 'muzzleZ'), glass: sheet.meta.glass === true };
}

function setUpArt(key: string, sheet: SpriteSheet | undefined): SetUpArt | null {
  if (!sheet) return null;
  const steps = sheet.anims.setup ?? 0;
  const box = (anim: string, frame: number, facing: number): Rect => {
    const { dir, flip } = resolveDir(sheet.dirs, sheet.mirror, facing);
    const b = opaqueBounds(findFrame(sheet, anim, dir, frame)!.img)!;
    const [x0, x1] = [b.x0 - sheet.anchor.x, b.x1 - sheet.anchor.x];
    return { x0: flip ? -x1 : x0, y0: b.y0 - sheet.anchor.y, x1: flip ? -x0 : x1, y1: b.y1 - sheet.anchor.y };
  };
  const boxes = Array.from({ length: steps + 1 }, (_, i) => Array.from({ length: 16 }, (_, facing) => (i < steps ? box('setup', i, facing) : box('idle', 0, facing))));
  return { key, steps, boxes, gunZ: num(sheet, 'gunZ'), fireZ: num(sheet, 'fireZ') };
}

export class ArtKeys {
  private readonly units = new Map<string, UnitArt | null>();
  private readonly structs = new Map<string, StructArt | null>();

  constructor(private readonly lib: ArtLibrary) {}

  unit(defId: string): UnitArt | null {
    let a = this.units.get(defId);
    if (a !== undefined) return a;
    a = null;
    const body = unitSpriteKey(defId);
    const sheet = this.lib.sheet(body);
    if (sheet && hasUnitDef(defId)) {
      const def = unitDef(defId);
      const turret = unitTurretKey(defId);
      const shadow = unitShadowKey(defId);
      const alt = sheet.meta?.altitude;
      const air = def.move === 'air';
      const commander = def.archetype === 'commander' || !!def.flags?.includes('commander');
      a = {
        def,
        body,
        turret: this.lib.has(turret) ? turret : null,
        shadow: this.lib.has(shadow) ? shadow : null,
        dirs: sheet.dirs,
        fps: sheet.fps,
        anims: sheet.anims,
        altitude: typeof alt === 'number' ? alt : 0,
        air,
        blip: commander ? 'commander' : air ? 'aircraft' : def.armor === 'infantry' || sheet.anims.walk !== undefined ? 'infantry' : 'vehicle',
        box: sheetBounds(sheet),
        die: sheet.anims.die !== undefined,
        muzzle: muzzleArt(this.lib.sheet(turret)),
        setUp: setUpArt(unitDeployedKey(defId), this.lib.sheet(unitDeployedKey(defId))),
      };
    }
    this.units.set(defId, a);
    return a;
  }

  struct(defId: string): StructArt | null {
    let a = this.structs.get(defId);
    if (a !== undefined) return a;
    a = null;
    const k0 = structureSpriteKey(defId, 0);
    const sheet = this.lib.sheet(k0);
    if (sheet && hasStructureDef(defId)) {
      const keys = [0, 1, 2, 3].map((r) => {
        const k = structureSpriteKey(defId, r);
        return this.lib.has(k) ? k : k0;
      });
      const overhang = keys.map((k) => this.lib.sheet(k)?.anchor.y ?? 0);
      const barrel = structureBarrelKey(defId);
      a = { keys, overhang, barrel: this.lib.has(barrel) ? barrel : null, fireZ: num(sheet, 'fireZ'), fps: sheet.fps, anims: sheet.anims, footprintW: num(sheet, 'footprintW') };
    }
    this.structs.set(defId, a);
    return a;
  }
}

// ------------------------------------------------------------------------------------------ rings
/** Largest ring radius (px) baked into a texture; bigger rings are drawn as culled point sprites (overlays.ts). */
export const RING_TEX_MAX_R = 160;
/** Ring textures kept beyond this count are freed once unused for a while (never during the frame using them). */
const RING_CACHE_SOFT_MAX = 64;

/**
 * A ring of any size around (cx, cy), only what lies in `box` (x1 / y1 exclusive): a cached texture, or points if it is
 * too big for one or, with `cut`, reaches out of the box. (Without it, `box` only saves work: it lies off screen.)
 * `px` is the size of its own pixels.
 */
export function drawRing(ctx: RenderCtx, layer: SpriteLayer, cx: number, cy: number, r: number, color: number, dotted: boolean, box: { x0: number; y0: number; x1: number; y1: number }, cut = false, px = 1): void {
  if (Math.round(r) <= 0) return;
  const n = Math.max(1, Math.round(r / px));
  r = n * px;
  cx = Math.round(cx) - (px >> 1);
  cy = Math.round(cy) - (px >> 1);
  if (cx + r < box.x0 || cx - r > box.x1 || cy + r < box.y0 || cy - r > box.y1) return;
  if (n <= RING_TEX_MAX_R && !(cut && (cx - r < box.x0 || cx + r + px > box.x1 || cy - r < box.y0 || cy + r + px > box.y1))) {
    layer.tex(ctx.rings.get(n, color, dotted), cx - r, cy - r, px, px);
    return;
  }
  const o = circleOutline(n);
  const t = ctx.swatch.get(color);
  for (let k = 0; k < o.length; k += 2) {
    if (dotted && (k >> 1) % 2 === 1) continue;
    const x = cx + o[k] * px;
    const y = cy + o[k + 1] * px;
    if (x < box.x0 || x + px > box.x1 || y < box.y0 || y + px > box.y1) continue;
    layer.tex(t, x, y, px, px);
  }
}

/** Dotted / solid circle outlines as cached textures (range rings, pings, Build Area rings). */
export class RingCache {
  private readonly map = new Map<number, { tex: Texture; frame: number }>();
  private frame = 0;

  /** Start of a frame: free textures unused for 120 frames when the cache is over its soft size. */
  sweep(): void {
    this.frame++;
    if (this.map.size <= RING_CACHE_SOFT_MAX) return;
    for (const [k, e] of this.map) {
      if (this.frame - e.frame > 120) {
        e.tex.destroy(true);
        this.map.delete(k);
      }
    }
  }

  /** Ring of radius r px in master color `color`; `dotted` keeps every other pixel. Radius clamped to 1..RING_TEX_MAX_R. */
  get(r: number, color: number, dotted: boolean): Texture {
    const rr = Math.max(1, Math.min(RING_TEX_MAX_R, Math.round(r)));
    const k = (rr * 64 + color) * 2 + (dotted ? 1 : 0);
    let e = this.map.get(k);
    if (!e) {
      e = { tex: indexedTexture(ringImage(rr, color, dotted)), frame: this.frame };
      this.map.set(k, e);
    }
    e.frame = this.frame;
    return e.tex;
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    for (const e of this.map.values()) e.tex.destroy(true);
    this.map.clear();
  }
}

// ------------------------------------------------------------------------------------------ marks
/** What the entity pass drew this frame, for overlays (brackets, health bars, range rings). */
export interface Mark {
  id: number;
  structure: boolean;
  owner: number;
  def: string;
  /** Bracket box (world px, x1/y1 exclusive). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Ground anchor / footprint centre (world px) for rings and lines. */
  cx: number;
  cy: number;
  hp: number;
  maxHp: number;
}

export class MarkList {
  readonly items: Mark[] = [];
  n = 0;

  begin(): void {
    this.n = 0;
  }

  add(): Mark {
    let m = this.items[this.n];
    if (!m) {
      m = { id: 0, structure: false, owner: -1, def: '', x0: 0, y0: 0, x1: 0, y1: 0, cx: 0, cy: 0, hp: 0, maxHp: 0 };
      this.items.push(m);
    }
    this.n++;
    return m;
  }

  /** What was drawn for an entity this frame; null while it is off screen or out of sight. */
  find(id: number): Mark | null {
    for (let i = 0; i < this.n; i++) if (this.items[i].id === id) return this.items[i];
    return null;
  }
}

/** The box round an entity to mark it: a building's footprint (also of one you only remember), a unit as it was drawn. */
export function boxOf(ctx: RenderCtx, id: number, out: Rect): Rect | null {
  const { structures, view } = ctx.client;
  const s = structures.get(id) ?? view?.ghosts.find((g) => g.id === id);
  if (s) {
    out.x0 = s.tx * PX_PER_TILE;
    out.y0 = s.ty * PX_PER_TILE;
    out.x1 = out.x0 + s.w * PX_PER_TILE;
    out.y1 = out.y0 + s.h * PX_PER_TILE;
    return out;
  }
  const m = ctx.marks.find(id);
  if (!m) return null;
  out.x0 = m.x0;
  out.y0 = m.y0;
  out.x1 = m.x1;
  out.y1 = m.y1;
  return out;
}
