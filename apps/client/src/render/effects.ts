// Effects in the native target (§21.7 step 5, §19.4): projectiles, what this frame's `fx` events look like, and
// fading decals. Drawn into two pooled layers: `decals` (under the entities: scorch marks, craters, corpses) and
// `layer` (over everything else: projectiles, beams, explosions, sparks, particles).
//
//  - Projectiles: the weapon's projectile sheet (art/effects.ts projectileKey) at the interpolated position,
//    lifted by its arc height over a 1-px ground shadow; 16-direction sheets use the flight direction. A Mass
//    Driver's bundle (§8.5.7) is a rolling bale in its material's colours with a strap in its owner's.
//  - Fire events (id = weapon id): a muzzle flash at the shooter toward the target; instant (hitscan) weapons also
//    draw a short tracer / laser / zap line and a hit spark at the target. Rail beams, chain lightning and
//    point-defense intercepts are short-lived 1-px lines. Air weapons start at their sprite altitude, a coil's lightning
//    at the ball on top of it (§15.5). A line of which you see only one end comes out of the fog or goes on into it: no
//    flash, no hit at the other (D-NET-29).
//  - Explosions: pre-drawn sheets at 12 fps (small / large / air) for splash hits, vehicle and aircraft deaths,
//    structure collapses (staggered, by footprint size). A Core going up (blast.ts) has its own: charges run over its
//    wreck, then a fireball the size of a base, a ring, debris and smoke.
//  - Particles: 1×1 / 2×2 palette pixels with simple ballistic motion (debris, sparks, smoke, heals, sparkles),
//    capped per device (§21.7 "particle caps").
//  - Decals (§19.4): scorch marks / craters under explosions fade out by ordered dithering over 30 s (no alpha);
//    infantry play their 'die' animation and stay as corpses for a few seconds, then dither out.
//  - Pod impact (§4.4): a 2-px shockwave ring (white → orange → gone), the dust plume sheet, dust and debris, a
//    3 px → 0 screen shake over 0.6 s (ClientState.shake; off with Settings.reduceShake) and a permanent 5×5-tile
//    crater. Craters are also stamped under every Core the client sees (fx only reach viewers who can see them,
//    §21.5, so a base scouted later still sits in its crater). Core explosions shake the screen a little too.
//  - Builder / mining beams recorded by the entity pass: 1-px marching-dash lines.
//  - Battle-royale events (§13): expanding rings drawn as clipped runs (waves) in the event's colours. Orbital
//    Strike: a beam from orbit, a ring out to its radius, explosions and a shake. Cloak Field, Comms Array Sweep,
//    Locator pulses, Chrono Battery, Nanite Cloud, relic sites and Exile reboots: a ring out to the effect's
//    radius plus sparkles. Cache impacts and Core Relaunch touchdowns: a shockwave, dust and a crater (the cache's
//    smaller). Lift-off: fire and dust under the Core (landing.ts draws its pod).
//  - Abilities (§15.1): gold flies when cash is taken, and streams into a ship as long as it is at it (UF.CHANNELING);
//    a Grapple's ring closes in on its spot. Ropes, smoke clouds and ticking mines last longer: gadgets.ts.
//  - Electricity (§15.5): a Discharge's wave with lightning in it, a bolt from the ship at an Overcharge, a shock on a live
//    wire; for as long as it lasts, sparks fly from what an EMP has knocked out and rise from what is overcharged.
//  - Relaunch prep (§13.8 "thruster glow visible to anyone who can see it"): as long as a Core's thrusters burn, a
//    flickering halo of light on the ground around it, flames under its front edge, sparks and smoke.
//  - The match's last explosion (§3.3, ClientState.finale): wide rings, a second round of blasts and a shower of gold
//    on top of the Core's own, in slow motion. Effects run on a clock of their own for that (blast.ts FxClock); the
//    screen shake doesn't.
// Events far outside the view are skipped. Muffled (audio-only) and HUD-only events are ignored here.
import { HALF_TILE, PX_PER_TILE, SUB_PER_PX, allStructureDefs, allUnitDefs, unitDef, weaponById, type DamageType, type WeaponDef } from '@fallpoint/shared';
import { BUNDLE_KEY, CORE_BLAST_CX, CORE_BLAST_CY, CORE_BLAST_FRAMES, CORE_BLAST_H, CORE_BLAST_W, bundleCargo, coreBlastFrame, projectileKey } from '@fallpoint/shared/art/index';
import { BAYER4, P, TRANSPARENT, type RampDef } from '@fallpoint/shared/data/palette';
import { SF, STATUS_BITS, UF, rampartOf, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import type { IndexedImage } from '@fallpoint/shared/art/index';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { feeders } from '../game/fields';
import { loopFrame, phaseOf, sheetDir } from './anim';
import { CORE_CHARGE_MS, blastFrame, type CoreBlast } from './blast';
import type { Muzzle, RenderCtx } from './context';
import type { Beam } from './entities';
import { annulusRuns, annulusRunsClipped, lineRuns, stringImage } from './shapes';
import { SpriteLayer, type Swatches } from './sprites';
import { tileHash } from './tiles';

/** Where a weapon fires from (by id): the end of the gun in the picture of whoever has it. */
const muzzleMap = new Map<string, Muzzle>();
/** How high what is shot at aircraft flies, and bursts where none is any more, px. */
const SKY = 7;
/** What a weapon may hit. */
type Hits = Pick<WeaponDef, 'targetsAir' | 'targetsGround'>;
const ANYBODY: Hits = { targetsAir: true, targetsGround: true };
const AIRCRAFT: Hits = { targetsAir: true, targetsGround: false };
/** Electric weapons that a coil may fire: how far above its middle a building's ball is, px; −1 = units make a coil of themselves for it; 0 = guns. */
const coilMap = new Map<string, number>();

// ------------------------------------------------------------------------------------------ pure choices
/** Explosion sheet for a splash radius in sub-units: large from 1.25 tiles up. */
export function explosionForSplash(rSub: number): string {
  return rSub >= 1.25 * 16 * SUB_PER_PX ? 'fx/explosion_large' : 'fx/explosion_small';
}

/** Two master colors (core, tail) for an instant-hit tracer of a damage type. */
export function tracerColors(t: DamageType): readonly [number, number] {
  switch (t) {
    case 'energy':
      return [P.pinkLight, P.hotPink];
    case 'electric':
      return [P.white, P.skyLight];
    case 'fire':
      return [P.yellow, P.orange];
    case 'cryo':
      return [P.white, P.foam];
    case 'acid':
      return [P.paleLime, P.lime];
    case 'flak':
      return [P.paleYellow, P.amber];
    default:
      return [P.paleYellow, P.yellow];
  }
}

/** Scorch radii (px) by size class 0..4 and dither levels by age (16 = full, fading over 30 s, §19.4). */
export const SCORCH_RADII: readonly number[] = [2, 4, 6, 9, 13];
export const SCORCH_LEVELS: readonly number[] = [16, 12, 8, 4];
export const SCORCH_MS = 30_000;

/** Dither level index (0..3) of a scorch of age `ageMs`, or −1 once faded out. */
export function scorchLevel(ageMs: number): number {
  if (ageMs < 0 || ageMs >= SCORCH_MS) return -1;
  // Full for the first half, then three dither steps.
  if (ageMs < SCORCH_MS / 2) return 0;
  return 1 + Math.min(2, Math.floor(((ageMs - SCORCH_MS / 2) / (SCORCH_MS / 2)) * 3));
}

/** Indexed scorch decal: a noisy dark disc of radius r, Bayer-thinned to `level` (0..16). */
export function scorchImage(r: number, level: number): IndexedImage {
  const w = 2 * r + 1;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - r;
      const dy = y - r;
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r + r) continue;
      const h = tileHash(x, y, r);
      const t = d2 / (r * r + r); // 0 centre → 1 rim
      if ((h & 255) >= 256 * (1 - 0.65 * t)) continue; // ragged, thinner rim
      if (BAYER4[(y & 3) * 4 + (x & 3)] >= level) continue;
      px[y * w + x] = t < 0.3 ? ((h >> 8) & 3 ? P.ink : P.night) : (h >> 8) & 1 ? P.night : P.charcoal;
    }
  }
  return { w, h: w, px };
}

/** Pod impact (§4.4): shockwave ring radius r(t) = R0 + t·SPEED px, white then orange, gone after SHOCK_MS. */
export const SHOCK_R0 = 8;
export const SHOCK_SPEED = 0.13;
export const SHOCK_WHITE_MS = 180;
export const SHOCK_MS = 420;
export const SHOCK_THICK = 2;
/** Shockwave radius (px) at `ageMs`, or −1 once gone. */
export function shockRadius(ageMs: number): number {
  if (ageMs < 0 || ageMs >= SHOCK_MS) return -1;
  return Math.round(SHOCK_R0 + ageMs * SHOCK_SPEED);
}
/** Shockwave color at `ageMs` (palette white → orange). */
export function shockColor(ageMs: number): number {
  return ageMs < SHOCK_WHITE_MS ? P.white : P.orange;
}
/** Radius (px) of a wave r0 → r1 over `ms` at `ageMs` (whole px, §19.1 rule 5), or −1 outside its life. */
export function waveRadius(r0: number, r1: number, ms: number, ageMs: number): number {
  if (ageMs < 0 || ageMs >= ms) return -1;
  return Math.max(1, Math.round(r0 + ((r1 - r0) * ageMs) / ms));
}
/** Lesser screen shakes: an Orbital Strike, a Core Relaunch touchdown; a cache landing nearby, a fortress coming to stand. */
export const STRIKE_SHAKE = { amp: 2, ms: 450 } as const;
export const CACHE_SHAKE = { amp: 1, ms: 250 } as const;
/** The towers of a Bastion Colossus's fortress, from its middle (px, art/factions/bulwark.ts). */
const TOWERS = [[-12, -12], [12, -12], [-12, 12], [12, 12]] as const;
/** Landing crater radius (px): the 5×5-tile scorch of §4.4, permanent. */
export const CRATER_R = (5 * PX_PER_TILE) / 2;
/** Screen shakes (§4.4: 3 px → 0 over 0.6 s at impact; a Core explosion a bit less). */
export const IMPACT_SHAKE = { amp: 3, ms: 600 } as const;
export const CORE_BLAST_SHAKE = { amp: 2, ms: 450 } as const;
/** The last explosion of the match (§3.3): the hardest shake, and the longest. */
export const FINALE_SHAKE = { amp: 3, ms: 900 } as const;

// ------------------------------------------------------------------------------------------ Relaunch thrusters
/** The halo reaches this far (px) past the Core's footprint. */
export const GLOW_REACH = 14;
/** Halo density per flicker frame (added to its Bayer levels) and the order the frames play in. */
const GLOW_FLICKER: readonly number[] = [0, 3, -2];
const GLOW_ORDER: readonly number[] = [0, 1, 0, 2];
const GLOW_MS = 110;
/** The four nozzles along the Core's front edge (px from its middle), and the flames under them. */
const NOZZLES: readonly number[] = [-24, -9, 9, 24];
const FLAME_MS = 70;
const FLAME_COLORS = { w: P.white, y: P.paleYellow, a: P.yellow, o: P.amber, r: P.orange } as const;
const FLAMES: readonly (readonly string[])[] = [
  ['ywwwy', 'yywyy', 'ayyya', 'ayyya', '.aya.', '.oao.', '..o..', '..o..', '..r..'],
  ['ywwwy', 'ayyya', 'ayyya', '.aya.', '.oao.', '..o..', '..r..', '.....', '.....'],
  ['ywwwy', 'yyyyy', 'ayyya', '.ayao', '.aya.', '..oa.', '..o..', '.r...', '.....'],
];

/** Flicker frame 0..2 of the halo around a footprint of half-size `half` px: hot at its edge, thinning outward. */
export function thrusterGlowImage(half: number, frame: number): IndexedImage {
  const r = half + GLOW_REACH;
  const w = 2 * r;
  const px = new Uint8Array(w * w).fill(TRANSPARENT);
  const more = GLOW_FLICKER[frame] ?? 0;
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      // Distance outside the footprint, 0 at its edge → 1 at the rim (rounded corners).
      const dx = Math.max(0, Math.abs(x + 0.5 - r) - half);
      const dy = Math.max(0, Math.abs(y + 0.5 - r) - half);
      const q = Math.hypot(dx, dy) / GLOW_REACH;
      if (q > 1 || BAYER4[(y & 3) * 4 + (x & 3)] >= 14 - 13 * q + more) continue;
      px[y * w + x] = q < 0.25 ? P.amber : q < 0.6 ? P.orange : P.redOrange;
    }
  }
  return { w, h: w, px };
}

/** Flicker frame 0..2 of a thruster flame (5×9), licking down from its nozzle. */
export function thrusterFlameImage(frame: number): IndexedImage {
  return stringImage(FLAMES[frame] ?? FLAMES[0], FLAME_COLORS);
}

// ------------------------------------------------------------------------------------------ colors
const FIRE: readonly number[] = [P.white, P.paleYellow, P.yellow, P.amber, P.orange, P.redOrange];
const DEBRIS: readonly number[] = [P.night, P.slate, P.steel, P.plumGrey];
const SPARK: readonly number[] = [P.white, P.paleYellow, P.yellow];
const SMOKE: readonly number[] = [P.slate, P.plumGrey, P.lavGrey];
const HEAL: readonly number[] = [P.brightGreen, P.leaf, P.paleLime];
const SHIELD: readonly number[] = [P.sky, P.skyLight, P.white];
const GOLD: readonly number[] = [P.yellow, P.paleYellow, P.amber];
const DUST: readonly number[] = [P.tan, P.sand, P.sandDark];
/** Thick dust, light enough to stand out on any ground. */
const BILLOW: readonly number[] = [P.sand, P.tan, P.mist];
const VIOLET: readonly number[] = [P.violet, P.lavender, P.purple];
/** Electricity (§15.5). */
const VOLTS: readonly number[] = [P.white, P.foam, P.skyLight, P.sky];

/** The wave of a Discharge is on its way for so long (ms), with this many bolts in it. */
const DISCHARGE_MS = 420;
const BOLTS = 14;
/** Sparks fly from what an EMP has knocked out, and rise from what is overcharged, this often (ms); an arc across the former is there so long. */
const EMP_MS = 90;
const OVER_MS = 50;
const ARC_MS = 80;
const [EMP, OVERCHARGED] = (['emp', 'overcharged'] as const).map((id) => 1 << STATUS_BITS.indexOf(id));

/** A unit being mended gives off a sparkle this often, and a coin flies into a ship at a theft. */
const MEND_MS = 160;
const THEFT_MS = 45;
/** How long such a coin is on its way, and how far round the ship they rise (px). */
const COIN_MS = 420;
const COIN_R = 26;

// ------------------------------------------------------------------------------------------ pools
interface FxAnim {
  key: string;
  anim: string;
  x: number;
  y: number;
  /** Start time (ms); may be in the future for staggered explosions. */
  t0: number;
  fps: number;
  frames: number;
  dir: number;
  ramp: RampDef | null;
  /** Hold the last frame this long (ms) after the animation, then dither it out over `fade` ms. */
  hold: number;
  fade: number;
  /** Drawn in the decal layer (under entities). */
  decal: boolean;
}

interface FxLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  t0: number;
  dur: number;
  c0: number;
  c1: number;
  zap: boolean;
}

interface Scorch {
  x: number;
  y: number;
  size: number;
  t0: number;
}

interface Shock {
  x: number;
  y: number;
  t0: number;
}

/** An expanding ring (battle-royale events): radius r0 → r1 px over ms, color c0 for its first 40%, then c1. */
interface Wave {
  x: number;
  y: number;
  t0: number;
  r0: number;
  r1: number;
  ms: number;
  thick: number;
  c0: number;
  c1: number;
}

const MAX_ANIMS = 384;
const MAX_LINES = 192;
const MAX_SCORCH = 96;
const MAX_SHOCKS = 16;
const MAX_WAVES = 24;
const MAX_CRATERS = 48;
/** Particle caps (§21.7 "particle caps"): desktop / touch devices; halved by the battery saver. */
export const PARTICLES_DESKTOP = 512;
export const PARTICLES_TOUCH = 256;
const CORPSE_HOLD_MS = 6000;
const CORPSE_FADE_MS = 1500;
/** Events farther than this outside the view (world px) are not drawn. */
const EVENT_MARGIN = 48;

/** Ballistic palette pixels in structure-of-arrays form (no per-particle objects). */
export class Particles {
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  life: Float32Array;
  grav: Float32Array;
  color: Uint8Array;
  size: Uint8Array;
  n = 0;

  constructor(readonly capacity: number) {
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.grav = new Float32Array(capacity);
    this.color = new Uint8Array(capacity);
    this.size = new Uint8Array(capacity);
  }

  /** Add a particle (dropped when full). Velocities in px/s, gravity in px/s², life in ms. */
  spawn(x: number, y: number, vx: number, vy: number, lifeMs: number, color: number, size: number, grav: number): void {
    if (this.n >= this.capacity) return;
    const i = this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.life[i] = lifeMs;
    this.color[i] = color;
    this.size[i] = size;
    this.grav[i] = grav;
  }

  /** Advance by dt ms and drop dead particles (order-preserving compaction). */
  step(dtMs: number): void {
    const dt = dtMs / 1000;
    let w = 0;
    for (let i = 0; i < this.n; i++) {
      const life = this.life[i] - dtMs;
      if (life <= 0) continue;
      this.vy[i] += this.grav[i] * dt;
      this.x[w] = this.x[i] + this.vx[i] * dt;
      this.y[w] = this.y[i] + this.vy[i] * dt;
      this.vx[w] = this.vx[i];
      this.vy[w] = this.vy[i];
      this.life[w] = life;
      this.grav[w] = this.grav[i];
      this.color[w] = this.color[i];
      this.size[w] = this.size[i];
      w++;
    }
    this.n = w;
  }

  clear(): void {
    this.n = 0;
  }
}

/** xorshift32: cheap visual-only randomness (particle spread), deterministic for tests. */
class Rand {
  constructor(private s = 0x9e3779b9) {}
  next(): number {
    let s = this.s;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.s = s >>> 0;
    return this.s / 4294967296;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
}

export class EffectsLayer {
  /** Under the entities: scorches, craters, corpses. */
  readonly decals = new SpriteLayer();
  /** Over everything in the world: projectiles, beams, explosions, particles. */
  readonly layer = new SpriteLayer();
  readonly particles: Particles;
  private readonly anims: FxAnim[] = [];
  private animCount = 0;
  private readonly lines: FxLine[] = [];
  private lineCount = 0;
  private readonly scorches: Scorch[] = [];
  private scorchHead = 0;
  private readonly scorchTex: Texture[][];
  private readonly shocks: Shock[] = [];
  private readonly waves: Wave[] = [];
  private readonly craters: { x: number; y: number }[] = [];
  private craterHead = 0;
  private craterTex: Texture | null = null;
  /** Snapshot tick last scanned for Cores (craters). */
  private craterTick = -1;
  /** Relaunch thrusters: the halo's and the flames' flicker frames, and the time owed to their sparks and smoke. */
  private readonly glowTex: Texture[] = [];
  private readonly flameTex: Texture[] = [];
  /** The Core's explosion by frame, drawn on demand. */
  private readonly blastTex: (Texture | null)[] = new Array<Texture | null>(CORE_BLAST_FRAMES).fill(null);
  private sparkMs = 0;
  private smokeMs = 0;
  private mendMs = 0;
  private theftMs = 0;
  private empMs = 0;
  private overMs = 0;
  private readonly projArt = new Map<string, { key: string; anim: string; bundle: boolean; up: number }>();
  private readonly rand = new Rand();
  private readonly pos = { x: 0, y: 0 };
  /** This frame's time on the effects' clock (ms, RenderCtx.fx). */
  private clock = 0;
  /** Start time of the finale whose explosion was drawn (−1 = none). */
  private finaleT0 = -1;
  // Line drawing state (one bound callback, no per-line closures).
  private sw: Swatches | null = null;
  private runLayer: SpriteLayer = this.layer;
  private runColor = 0;
  private readonly run = (x: number, y: number, len: number): void => {
    this.runLayer.tex(this.sw!.get(this.runColor), x, y, len, 1);
  };

  constructor(touch = false) {
    this.particles = new Particles(touch ? PARTICLES_TOUCH : PARTICLES_DESKTOP);
    this.scorchTex = SCORCH_RADII.map((r) => SCORCH_LEVELS.map((l) => indexedTexture(scorchImage(r, l))));
  }

  /** Sprites handed out this frame (stats). */
  get spriteCount(): number {
    return this.decals.count + this.layer.count;
  }

  /** Forget everything (new match). */
  reset(): void {
    this.animCount = 0;
    this.lineCount = 0;
    this.scorches.length = 0;
    this.scorchHead = 0;
    this.shocks.length = 0;
    this.waves.length = 0;
    this.craters.length = 0;
    this.craterHead = 0;
    this.craterTick = -1;
    this.particles.clear();
    this.finaleT0 = -1;
  }

  /** Craters on the map (tests / stats). */
  get craterCount(): number {
    return this.craters.length;
  }

  // ---------------------------------------------------------------------------------------- spawning
  private addAnim(key: string, anim: string, x: number, y: number, t0: number, fps: number, frames: number, dir = 0, ramp: RampDef | null = null, hold = 0, fade = 0, decal = false): void {
    if (this.animCount >= MAX_ANIMS || frames <= 0) return;
    let a = this.anims[this.animCount];
    if (!a) {
      a = { key: '', anim: '', x: 0, y: 0, t0: 0, fps: 12, frames: 1, dir: 0, ramp: null, hold: 0, fade: 0, decal: false };
      this.anims.push(a);
    }
    this.animCount++;
    a.key = key;
    a.anim = anim;
    a.x = Math.round(x);
    a.y = Math.round(y);
    a.t0 = t0;
    a.fps = fps;
    a.frames = frames;
    a.dir = dir;
    a.ramp = ramp;
    a.hold = hold;
    a.fade = fade;
    a.decal = decal;
  }

  /** A one-shot effect sheet ('play' anim) at (x, y). */
  private fx(ctx: RenderCtx, key: string, x: number, y: number, t0: number): void {
    const sheet = ctx.lib.sheet(key);
    if (!sheet) return;
    this.addAnim(key, 'play', x, y, t0, sheet.fps, sheet.anims.play ?? 1);
  }

  private addLine(x0: number, y0: number, x1: number, y1: number, t0: number, dur: number, c0: number, c1: number, zap: boolean): void {
    if (this.lineCount >= MAX_LINES) return;
    let l = this.lines[this.lineCount];
    if (!l) {
      l = { x0: 0, y0: 0, x1: 0, y1: 0, t0: 0, dur: 0, c0: 0, c1: 0, zap: false };
      this.lines.push(l);
    }
    this.lineCount++;
    l.x0 = x0;
    l.y0 = y0;
    l.x1 = x1;
    l.y1 = y1;
    l.t0 = t0;
    l.dur = dur;
    l.c0 = c0;
    l.c1 = c1;
    l.zap = zap;
  }

  private addScorch(x: number, y: number, size: number, t0: number): void {
    const s = Math.max(0, Math.min(SCORCH_RADII.length - 1, size));
    if (this.scorches.length < MAX_SCORCH) this.scorches.push({ x: Math.round(x), y: Math.round(y), size: s, t0 });
    else {
      const e = this.scorches[this.scorchHead];
      this.scorchHead = (this.scorchHead + 1) % MAX_SCORCH;
      e.x = Math.round(x);
      e.y = Math.round(y);
      e.size = s;
      e.t0 = t0;
    }
  }

  /** A permanent landing crater centred at (x, y) px (one per spot; the oldest is reused past MAX_CRATERS). */
  private addCrater(x: number, y: number): void {
    x = Math.round(x);
    y = Math.round(y);
    for (const c of this.craters) if (Math.abs(c.x - x) <= 2 && Math.abs(c.y - y) <= 2) return;
    if (this.craters.length < MAX_CRATERS) this.craters.push({ x, y });
    else {
      const e = this.craters[this.craterHead];
      this.craterHead = (this.craterHead + 1) % MAX_CRATERS;
      e.x = x;
      e.y = y;
    }
  }

  private addShock(x: number, y: number, t0: number): void {
    if (this.shocks.length >= MAX_SHOCKS) this.shocks.shift();
    this.shocks.push({ x: Math.round(x), y: Math.round(y), t0 });
  }

  private addWave(x: number, y: number, t0: number, r0: number, r1: number, ms: number, thick: number, c0: number, c1: number): void {
    if (this.waves.length >= MAX_WAVES) this.waves.shift();
    this.waves.push({ x: Math.round(x), y: Math.round(y), t0, r0, r1, ms, thick, c0, c1 });
  }

  /** Start a screen shake unless the player turned shake off or a stronger one is still running. */
  private shake(ctx: RenderCtx, amp: number, ms: number): void {
    const st = ctx.st;
    if (st.settings.reduceShake) return;
    const cur = st.shake;
    if (cur) {
      const age = ctx.now - cur.t0;
      if (age >= 0 && age < cur.ms && cur.amp * (1 - age / cur.ms) > amp) return;
    }
    st.shake = { t0: ctx.now, amp, ms };
  }

  /** `n` particles from (x, y): speed in px/s, life in ms, colors picked from `colors`, the first ones 2×2. */
  private burst(x: number, y: number, n: number, colors: readonly number[], speed: number, life: number, grav = 0, up = 0): void {
    const r = this.rand;
    for (let i = 0; i < n; i++) {
      const a = r.next() * Math.PI * 2;
      const v = speed * (0.35 + 0.65 * r.next());
      this.particles.spawn(x, y, Math.cos(a) * v, Math.sin(a) * v - up, life * (0.6 + 0.4 * r.next()), colors[Math.floor(r.next() * colors.length)], i < n / 4 ? 2 : 1, grav);
    }
  }

  /** Dust from under a tile of wall that comes up out of the ground: low, to both sides and in front. (x, y) = its middle. */
  private billow(x: number, y: number): void {
    const r = this.rand;
    for (let i = 0; i < 12; i++) {
      const side = (i % 3) - 1; // left, in front, right
      const along = 6 * r.next();
      const speed = 30 + 30 * r.next();
      const [px, py] = side ? [x + 6 * side, y + 1 + along] : [x + 2 * along - 6, y + 6];
      const [vx, vy] = side ? [speed * side, -8 * r.next()] : [4 * along - 12, speed / 2];
      this.particles.spawn(px, py, vx, vy, 280 + 240 * r.next(), BILLOW[Math.floor(r.next() * BILLOW.length)], 2, 0);
    }
  }

  // ---------------------------------------------------------------------------------------- events
  private inView(ctx: RenderCtx, x0: number, y0: number, x1: number, y1: number, margin = EVENT_MARGIN): boolean {
    const c = ctx.cull;
    return Math.max(x0, x1) > c.x0 - margin && Math.min(x0, x1) < c.x1 + margin && Math.max(y0, y1) > c.y0 - margin && Math.min(y0, y1) < c.y1 + margin;
  }

  /** Where that weapon fires from: where the gun ends in the picture, else 5 px ahead; aircraft do it up in the air, a fortress's guns on its towers. */
  private muzzle(ctx: RenderCtx, id: string): Muzzle {
    let m = muzzleMap.get(id);
    if (!m) {
      let air = -1;
      let ground = false;
      let gun = 0;
      let own: Muzzle | null = null;
      for (const d of allUnitDefs()) {
        if (d.deploy?.guns?.weapon.id === id) gun = ctx.art.unit(d.id)?.setUp?.gunZ ?? 0;
        if (!d.weapons.some((w) => w.id === id)) continue;
        const a = ctx.art.unit(d.id);
        own ??= a?.muzzle ?? null;
        if (a?.air) air = Math.max(air, a.altitude);
        else ground = true;
      }
      const lift = air > 0 && !ground ? air : gun;
      m = own ? { ...own, z: own.z + lift } : { f: 5, r: 0, z: lift, glass: false };
      muzzleMap.set(id, m);
    }
    return m;
  }

  /** How high above the ground (px) what is hit there flies: whoever is or was just now nearest to the place, of those that may be hit. */
  private aloft(ctx: RenderCtx, x: number, y: number, by: Hits = ANYBODY): number {
    if (!by.targetsAir) return 0;
    let best = HALF_TILE;
    let up = by.targetsGround ? 0 : SKY;
    for (const v of [ctx.client.view, ctx.client.prevView]) {
      for (const u of v?.units ?? []) {
        const d = Math.abs(u.x - x * SUB_PER_PX) + Math.abs(u.y - y * SUB_PER_PX);
        const a = d < best ? ctx.art.unit(u.def) : null;
        if (!a || (!a.air && !by.targetsGround)) continue;
        best = d;
        up = a.air ? a.altitude : 0;
      }
    }
    return up;
  }

  /** What runs to the glass of a lamp from whoever feeds it as it strikes (an Arclight, D-FAC-43). */
  private feed(ctx: RenderCtx, w: WeaponDef, x: number, y: number, mx: number, my: number): void {
    const lamp = ctx.client.view!.units.find((u) => Math.abs(u.x - x * SUB_PER_PX) + Math.abs(u.y - y * SUB_PER_PX) < HALF_TILE && unitDef(u.def).weapons.some((g) => g.id === w.id));
    if (!lamp) return;
    for (const u of feeders(ctx.client, lamp)) {
      const a = ctx.art.unit(u.def);
      this.addLine(u.x / SUB_PER_PX, u.y / SUB_PER_PX - (a?.air ? a.altitude : 3), mx, my, this.clock, 110, P.foam, P.sky, true);
    }
  }

  /** How far above the middle of whoever fired it the ball is that this lightning jumps from (§15.5), px; 0 = out of a gun. */
  private ball(ctx: RenderCtx, w: WeaponDef, sx: number, sy: number, owner: number | undefined): number {
    if (w.damageType !== 'electric') return 0;
    const has = (list: readonly WeaponDef[]) => list.some((x) => x.id === w.id);
    let z = coilMap.get(w.id);
    if (z === undefined) {
      const s = allStructureDefs().find((d) => d.turret && has([d.turret]));
      z = (s && ctx.art.struct(s.id)?.fireZ) || (allUnitDefs().some((d) => has(d.weapons) && ctx.art.unit(d.id)?.setUp?.fireZ) ? -1 : 0);
      coilMap.set(w.id, z);
    }
    if (z >= 0) return z;
    for (const u of ctx.client.view!.units) {
      if (u.owner !== owner || (u.flags & (UF.DEPLOYED | UF.DEPLOYING)) !== UF.DEPLOYED) continue;
      if (Math.abs(u.x - sx) < HALF_TILE && Math.abs(u.y - sy) < HALF_TILE && has(unitDef(u.def).weapons)) return ctx.art.unit(u.def)?.setUp?.fireZ ?? 0;
    }
    return 0;
  }

  /** Cores going up (blast.ts): the charges over the wreck, the blast once, then its fireball frame by frame. */
  private drawBlasts(ctx: RenderCtx): void {
    const { cull: c } = ctx;
    const now = this.clock;
    for (const b of ctx.blasts.list) {
      const age = now - b.t0;
      const near = this.inView(ctx, b.x, b.y, b.x, b.y);
      if (b.stage === 0) {
        b.stage = 1;
        for (let k = 0; near && age < CORE_CHARGE_MS && k < 4; k++) {
          const x = b.x + (tileHash(k, 1) % 41) - 20;
          const y = b.y + (tileHash(k, 2) % 41) - 20;
          this.fx(ctx, 'fx/explosion_small', x, y, b.t0 + k * 60);
          this.burst(x, y, 4, SPARK, 60, 300, 80, 20);
        }
      }
      if (b.stage === 1 && age >= CORE_CHARGE_MS) {
        b.stage = 2;
        // Long over (the Tactical View was open): no late debris.
        if (near && age < CORE_CHARGE_MS + 250) this.detonate(ctx, b);
      }
      const f = blastFrame(age);
      const x = Math.round(b.x) - CORE_BLAST_CX;
      const y = Math.round(b.y) - CORE_BLAST_CY;
      if (f < 0 || x + CORE_BLAST_W < c.x0 || x > c.x1 || y + CORE_BLAST_H < c.y0 || y > c.y1) continue;
      this.layer.tex((this.blastTex[f] ??= indexedTexture(coreBlastFrame(f))), x, y);
    }
  }

  /** A Core blows: ring, fire, debris, a few late pops around the fireball. */
  private detonate(ctx: RenderCtx, b: CoreBlast): void {
    const { x, y } = b;
    const now = this.clock;
    this.addWave(x, y, now, 18, 104, 420, 2, P.white, P.orange);
    this.burst(x, y, 44, FIRE, 150, 900, 80);
    this.burst(x, y, 26, DEBRIS, 130, 1100, 170, 30);
    for (let k = 0; k < 4; k++) this.fx(ctx, 'fx/explosion_small', x + ((tileHash(k, 3) % 81) - 40), y + ((tileHash(k, 4) % 61) - 30), now + 260 + k * 90);
    this.addScorch(x, y, 4, now);
    this.shake(ctx, CORE_BLAST_SHAKE.amp, CORE_BLAST_SHAKE.ms);
    if (b.last) this.onFinale(ctx, x, y);
  }

  /** The last explosion of the match (§3.3), on top of the Core's or the ship's own. */
  private onFinale(ctx: RenderCtx, x: number, y: number): void {
    const now = this.clock;
    this.addWave(x, y, now, 10, 250, 900, 3, P.white, P.yellow);
    this.addWave(x, y, now + 140, 6, 160, 800, 2, P.paleYellow, P.amber);
    for (let k = 0; k < 10; k++) {
      const a = (k * Math.PI * 2) / 10;
      const d = 30 + (tileHash(k, 7) % 34);
      this.fx(ctx, k % 3 ? 'fx/explosion_small' : 'fx/explosion_large', x + Math.cos(a) * d, y + Math.sin(a) * d, now + 160 + k * 60);
    }
    this.burst(x, y, 70, GOLD, 150, 1500, 120, 60);
    this.burst(x, y, 40, FIRE, 170, 1000, 60);
    this.burst(x, y, 24, DEBRIS, 130, 1300, 170, 40);
    this.addScorch(x, y, 4, now);
    this.shake(ctx, FINALE_SHAKE.amp, FINALE_SHAKE.ms);
  }

  /** Turn this frame's `fx` events into effects. */
  private ingest(ctx: RenderCtx): void {
    const now = this.clock;
    for (const ev of ctx.client.frameEvents) {
      if (ev.t !== 'fx') continue;
      const x = ev.x / SUB_PER_PX;
      const y = ev.y / SUB_PER_PX;
      const x2 = ev.x2 !== undefined ? ev.x2 / SUB_PER_PX : x;
      const y2 = ev.y2 !== undefined ? ev.y2 / SUB_PER_PX : y;
      const r = ev.r ?? 0;
      if (!this.inView(ctx, x, y, x2, y2, ev.id === 'discharge' ? r * PX_PER_TILE : EVENT_MARGIN)) continue;
      const w = weaponById(ev.id);
      if (w) {
        const gun = ctx.garrisons.shots.get(ev);
        this.onFire(ctx, w, gun?.x ?? x, gun?.y ?? y, x2, y2, ev.cut, ev.cut === 'from' ? 0 : this.ball(ctx, w, ev.x, ev.y, ev.owner));
        continue;
      }
      // Of a line that goes on in the fog, no hit is seen.
      const hits = ev.cut !== 'to';
      switch (ev.id) {
        case 'boom': {
          const key = explosionForSplash(r);
          this.fx(ctx, key, x, y, now);
          const big = key === 'fx/explosion_large';
          this.burst(x, y, big ? 14 : 6, FIRE, big ? 70 : 45, 450, 60);
          this.addScorch(x, y, big ? 3 : 1, now);
          break;
        }
        case 'impact': {
          const up = this.aloft(ctx, x, y);
          this.fx(ctx, 'fx/hit_spark', x, y - up, now);
          this.burst(x, y - up, 3, SPARK, 50, 220);
          break;
        }
        // Flak among aircraft: dark puffs up there, all around the target (on it they would hide it), and a spark on it.
        case 'air_burst': {
          const up = this.aloft(ctx, x, y, AIRCRAFT);
          const [a, d] = [this.rand.range(0, 2 * Math.PI), this.rand.range(9, 13)];
          this.fx(ctx, 'fx/flak', x + Math.cos(a) * d, y - up + Math.sin(a) * d, now);
          this.fx(ctx, 'fx/hit_spark', x, y - up, now);
          break;
        }
        case 'chain': {
          const [from, to] = [this.aloft(ctx, x, y), this.aloft(ctx, x2, y2)];
          this.addLine(x, y - (ev.cut === 'from' ? to : from), x2, y2 - (hits ? to : from), now, 140, P.white, P.skyLight, true);
          if (hits) this.fx(ctx, 'fx/zap', x2, y2 - to, now);
          break;
        }
        case 'beam':
          this.addLine(x, y, x2, y2, now, 180, P.white, P.sky, false);
          if (hits) this.burst(x2, y2, 4, SHIELD, 50, 250);
          break;
        case 'intercept': {
          const up = hits ? this.shotHeight(ctx, ev.x2 ?? ev.x, ev.y2 ?? ev.y) : 0;
          this.addLine(x, y, x2, y2 - up, now, 90, P.white, P.brightRed, false);
          if (hits) this.fx(ctx, 'fx/explosion_air', x2, y2 - up, now);
          break;
        }
        // ---- Mass Driver bundles (§8.5.7)
        case 'bundle_out':
          this.fx(ctx, 'fx/smoke', x, y - 6, now);
          this.burst(x, y - 8, 8, SHIELD, 40, 300, 0, 40);
          break;
        case 'bundle_in':
          this.burst(x, y - 6, 8, GOLD, 26, 500, -20, 15);
          break;
        case 'bundle_crash':
          this.burst(x, y, 12, DUST, 45, 500, 60);
          this.burst(x, y, 6, DEBRIS, 50, 700, 160, 15);
          break;
        case 'bundle_down': {
          const up = this.shotHeight(ctx, ev.x, ev.y);
          this.fx(ctx, 'fx/explosion_air', x, y - up, now);
          this.burst(x, y - up, 10, DEBRIS, 45, 600, 90);
          break;
        }
        case 'flak_burst': {
          const up = this.shotHeight(ctx, ev.x, ev.y);
          this.fx(ctx, 'fx/hit_spark', x, y - up, now);
          this.burst(x, y - up, 4, SMOKE, 25, 350);
          break;
        }
        case 'death':
          this.onDeath(ctx, ev.x, ev.y, ev.owner ?? -1, r, x, y);
          break;
        case 'collapse':
          this.onCollapse(ctx, x, y, Math.max(1, r), now);
          break;
        case 'core_explosion':
          break; // drawBlasts()
        case 'shield_hit':
          this.burst(x, y, 4, SHIELD, 40, 260);
          break;
        case 'beam_up':
          break; // the beam itself shoots up (barriers.ts)
        case 'beam_down':
          this.burst(x, y - 4, 10, SHIELD, 45, 420, 60);
          break;
        case 'shield_break':
          this.fx(ctx, 'fx/shockwave', x, y, now);
          this.burst(x, y, 14, SHIELD, 80, 500);
          break;
        case 'heal':
          this.burst(x, y, 6, HEAL, 18, 600, -20, 12);
          break;
        case 'promote':
          this.burst(x, y, 6 + 2 * r, GOLD, 16, 700, -10, 18);
          break;
        case 'build_done':
          this.burst(x, y, 6 + 4 * Math.max(1, r), SHIELD, 12 * Math.max(1, r), 500);
          break;
        case 'core_upgrade':
          this.fx(ctx, 'fx/shockwave', x, y, now);
          this.burst(x, y, 20, SHIELD, 60, 700);
          break;
        case 'sold':
        case 'deposit':
        case 'pickup':
        case 'salvage':
          this.burst(x, y, ev.id === 'sold' ? 10 : 6, GOLD, 24, 500, -20, 15);
          break;
        case 'capture':
          this.burst(x, y, 10, ctx.ramp(ev.owner ?? -1).indices, 30, 600, -10, 10);
          break;
        case 'defuse':
          // An Engineer has taken a mine up (§11.3).
          this.burst(x, y, 6, DUST, 18, 400, 30);
          this.burst(x, y - 3, 4, HEAL, 14, 500, -15, 12);
          break;
        case 'board':
        case 'unload':
        case 'deploy':
        case 'undeploy':
          this.burst(x, y, 5, DUST, 25, 350, 30);
          break;
        case 'field_work':
          this.billow(x, y); // it comes up out of the ground (rising.ts)
          break;
        case 'field_wall':
        case 'field_traps':
        case 'field_mine':
        case 'field_node':
          break; // the pieces show it
        case 'raise_rampart':
          this.shake(ctx, CACHE_SHAKE.amp, CACHE_SHAKE.ms);
          break;
        case 'set_up': {
          // It has come to stand (§15.6): dust from under a wall, all along it, or from under the towers of a fortress.
          const u = ctx.client.view?.units.find((o) => o.x === ev.x && o.y === ev.y);
          if (!u) break;
          const wall = rampartOf(u);
          for (const [tx, ty] of wall) this.billow((tx + 0.5) * PX_PER_TILE, (ty + 0.5) * PX_PER_TILE);
          if (wall.length) break;
          if (!unitDef(u.def).deploy?.guns) {
            this.burst(x, y + 3, 10, VOLTS, 45, 320); // a Tesla Tank has grounded itself (§15.5)
            break;
          }
          for (const [dx, dy] of TOWERS) this.burst(x + dx, y + dy, 6, DUST, 35, 500, 30);
          this.shake(ctx, CACHE_SHAKE.amp, CACHE_SHAKE.ms);
          break;
        }
        case 'boost':
          this.fx(ctx, 'fx/smoke', x, y, now);
          break;
        case 'vanish':
          this.burst(x, y, 10, VIOLET, 35, 500, -15, 10);
          break;
        case 'pod_fall':
          this.fx(ctx, 'fx/flare', x, y, now);
          break;
        case 'pod_impact':
          // §4.4: shockwave ring, dust plume, permanent crater, shake (the Core's unfold is the entity pass).
          this.addShock(x, y, now);
          this.fx(ctx, 'fx/dust_plume', x, y, now);
          this.burst(x, y, 28, DUST, 95, 800, 90);
          this.burst(x, y, 10, DEBRIS, 70, 900, 160, 20);
          this.addCrater(x, y);
          this.shake(ctx, IMPACT_SHAKE.amp, IMPACT_SHAKE.ms);
          break;
        case 'veil_shatter':
        case 'exposure':
          break; // global (HUD banner / audio)
        // ---- battle royale (§13)
        case 'orbital_strike': {
          // A beam from orbit, then the blast out to the strike radius.
          const R = Math.max(1, r) * PX_PER_TILE;
          this.addLine(x, y - 140, x, y, now, 260, P.white, P.skyLight, false);
          this.addWave(x, y, now, 4, R, 380, 2, P.white, P.orange);
          this.fx(ctx, 'fx/explosion_large', x, y, now + 60);
          for (let k = 0; k < 4; k++) this.fx(ctx, 'fx/explosion_small', x + ((tileHash(k, Math.round(x), 5) % (R + 1)) - (R >> 1)), y + ((tileHash(k, Math.round(y), 6) % (R + 1)) - (R >> 1)), now + 120 + k * 70);
          this.burst(x, y, 30, FIRE, 90, 800, 60);
          this.burst(x, y, 14, DEBRIS, 80, 1000, 150, 20);
          this.addScorch(x, y, 4, now);
          this.shake(ctx, STRIKE_SHAKE.amp, STRIKE_SHAKE.ms);
          break;
        }
        case 'cloak_field':
          this.addWave(x, y, now, 2, Math.max(1, r) * PX_PER_TILE, 700, 1, P.lavender, P.violet);
          this.burst(x, y, 16, VIOLET, 40, 700, -10, 10);
          break;
        case 'sweep':
          this.addWave(x, y, now, 2, Math.max(1, r) * PX_PER_TILE, 800, 1, P.white, P.skyLight);
          this.burst(x, y, 10, SHIELD, 30, 600);
          break;
        case 'locator_pulse':
          this.addWave(x, y, now, 3, 72, 900, 1, P.aquaLight, P.teal);
          this.addWave(x, y, now + 300, 3, 48, 700, 1, P.aquaLight, P.teal);
          break;
        case 'chrono_battery':
          this.addWave(x, y, now, 4, 88, 700, 2, P.white, P.aqua);
          this.burst(x, y, 14, SHIELD, 40, 700, -10, 10);
          break;
        case 'nanite_cloud':
          this.addWave(x, y, now, 4, 96, 900, 1, P.paleLime, P.leaf);
          this.burst(x, y, 24, HEAL, 35, 1100, -15, 12);
          break;
        case 'gold_seeder':
          this.addWave(x, y, now, 2, 40, 600, 1, P.paleYellow, P.amber);
          this.burst(x, y, 24, GOLD, 40, 900, -10, 16);
          break;
        case 'reinforce':
          this.addLine(x, y - 100, x, y, now, 200, P.white, P.skyLight, false);
          this.fx(ctx, 'fx/flare', x, y, now);
          this.burst(x, y, 8, SHIELD, 35, 450);
          break;
        case 'relic_site_armed':
        case 'relic_site_cleared':
          this.addWave(x, y, now, 3, ev.id === 'relic_site_armed' ? 64 : 40, 700, 1, P.pinkPale, P.violet);
          this.burst(x, y, 12, VIOLET, 35, 700, -10, 10);
          break;
        case 'core_reboot':
          this.fx(ctx, 'fx/shockwave', x, y, now);
          this.addWave(x, y, now, 6, Math.max(2, r) * PX_PER_TILE + 24, 600, 2, P.white, P.sky);
          this.burst(x, y, 24, SHIELD, 60, 800);
          break;
        case 'thrusters': {
          // Relaunch prep (§13.8): smoke at the Core's corners as the thrusters warm up.
          const h = (Math.max(2, r) * PX_PER_TILE) >> 1;
          for (let k = 0; k < 4; k++) this.fx(ctx, 'fx/smoke', x + (k & 1 ? h - 2 : 2 - h), y + (k & 2 ? h - 2 : 2 - h), now + k * 120);
          this.burst(x, y + h, 8, SMOKE, 14, 1200, -12, 8);
          break;
        }
        case 'core_launch': {
          const h = (Math.max(2, r) * PX_PER_TILE) >> 1;
          this.burst(x, y + h - 2, 30, FIRE, 70, 700, 40);
          this.burst(x, y + h, 24, DUST, 80, 900, 80);
          this.addWave(x, y, now, h, h + 40, 450, 2, P.white, P.sand);
          this.addScorch(x, y, 4, now);
          this.shake(ctx, STRIKE_SHAKE.amp, STRIKE_SHAKE.ms);
          break;
        }
        case 'core_land':
          // Touchdown after a relaunch: the §4.4 impact (shockwave, dust, a new crater, shake).
          this.addShock(x, y, now);
          this.fx(ctx, 'fx/dust_plume', x, y, now);
          this.burst(x, y, 28, DUST, 95, 800, 90);
          this.burst(x, y, 10, DEBRIS, 70, 900, 160, 20);
          this.addCrater(x, y);
          this.shake(ctx, IMPACT_SHAKE.amp, IMPACT_SHAKE.ms);
          break;
        case 'cache_impact':
          // A cache pod lands (§13.2): a small shockwave, dust, a scorch; a bump if it is on screen.
          this.addWave(x, y, now, 3, 30, 320, 2, P.white, P.amber);
          this.burst(x, y, 16, DUST, 70, 700, 90);
          this.burst(x, y, 6, DEBRIS, 50, 800, 160, 15);
          this.addScorch(x, y, 2, now);
          this.shake(ctx, CACHE_SHAKE.amp, CACHE_SHAKE.ms);
          break;
        // ---- abilities and contraband (§15.1)
        case 'heist':
          this.addWave(x, y, now, 6, 34, 420, 2, P.paleYellow, P.amber);
          this.burst(x, y, 34, GOLD, 80, 900, 130, 45);
          break;
        case 'smash_and_grab':
          this.burst(x, y, 16, GOLD, 60, 700, 110, 35);
          break;
        case 'informant':
          this.burst(x, y, 6, GOLD, 30, 600, 60, 15);
          break;
        case 'grapple':
          this.addWave(x, y, now, Math.max(1, r) * PX_PER_TILE, 6, 420, 2, P.mist, P.steel);
          break;
        case 'harpoon':
          this.fx(ctx, 'fx/hit_spark', x, y, now);
          this.burst(x, y, 6, SPARK, 60, 260);
          this.burst(x, y, 8, DEBRIS, 45, 450, 120, 15);
          break;
        case 'sticky_mine':
          this.fx(ctx, 'fx/hit_spark', x, y, now);
          this.burst(x, y, 5, SPARK, 45, 260);
          break;
        case 'smoke_bomb':
          for (let k = 0; k < 5; k++) this.fx(ctx, 'fx/smoke', x + (tileHash(k, 8) % 17) - 8, y + (tileHash(k, 9) % 13) - 4, now + k * 50);
          this.burst(x, y, 20, SMOKE, 70, 500);
          break;
        case 'hook':
          break; // the rope is drawn as long as it pulls (gadgets.ts)
        // ---- electricity (§15.5)
        case 'discharge': {
          // A wave as far as it knocks things out, and lightning that runs out with it.
          const far = r * PX_PER_TILE;
          this.addWave(x, y, now, PX_PER_TILE, far, DISCHARGE_MS, 2, P.white, P.skyLight);
          this.addWave(x, y, now + 60, PX_PER_TILE, far, DISCHARGE_MS, 1, P.foam, P.sky);
          for (let k = 0; k < BOLTS; k++) {
            const a = ((k + this.rand.next()) / BOLTS) * 2 * Math.PI;
            const from = 0.7 * this.rand.next();
            const to = Math.min(1, from + 0.32);
            const [dx, dy] = [Math.cos(a) * far, Math.sin(a) * far];
            this.addLine(x + dx * from, y + dy * from, x + dx * to, y + dy * to, now + from * DISCHARGE_MS, 140, P.white, P.skyLight, true);
          }
          this.burst(x, y, 24, VOLTS, 120, 420);
          this.shake(ctx, CACHE_SHAKE.amp, CACHE_SHAKE.ms);
          break;
        }
        case 'overcharge': {
          // A bolt out of the ship, if you see it, into what it speeds up.
          const ship = ctx.client.view?.units.find((u) => u.owner === ev.owner && (u.flags & UF.COMMANDER) !== 0);
          const p = this.pos;
          if (ship && ctx.client.interpolatedPos(ship.id, ctx.now, p)) {
            const up = ctx.art.unit(ship.def)?.altitude ?? 0;
            for (let k = 0; k < 2; k++) this.addLine(p.x, p.y - up, x, y, now + k * 70, 160, P.white, P.foam, true);
          }
          this.addWave(x, y, now, 22, 8, 260, 1, P.white, P.foam);
          this.burst(x, y, 14, VOLTS, 45, 450, -30, 20);
          break;
        }
        case 'live_wire':
          this.fx(ctx, 'fx/zap', x, y, now);
          this.burst(x, y, 6, VOLTS, 55, 260);
          break;
        default:
          // Anything new: a generic flare at the point.
          this.fx(ctx, 'fx/flare', x, y, now);
      }
    }
  }

  /** How high (px) the shot was that something just happened to at (sx, sy) sub-units: the nearest one within two tiles. */
  private shotHeight(ctx: RenderCtx, sx: number, sy: number): number {
    let up = 0;
    let best = 2 * PX_PER_TILE * SUB_PER_PX;
    // It may be gone from the newest snapshot already.
    for (const v of [ctx.client.view, ctx.client.prevView]) {
      for (const pr of v?.projectiles ?? []) {
        const d = Math.abs(pr.x - sx) + Math.abs(pr.y - sy);
        if (d < best) [best, up] = [d, pr.arcH];
      }
    }
    return up;
  }

  /** A shot; `cut`: the end that is out of your sight, where the line only goes on into the fog (or comes out of it); `ball`: see ball(). */
  private onFire(ctx: RenderCtx, w: WeaponDef, x0: number, y0: number, x1: number, y1: number, cut: 'from' | 'to' | undefined, ball: number): void {
    const now = this.clock;
    let [mx, my] = [x0, y0 - ball];
    if (ball) this.fx(ctx, 'fx/zap', mx, my, now);
    else if (cut !== 'from') {
      const m = this.muzzle(ctx, w.id);
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const [dx, dy] = [(x1 - x0) / len, (y1 - y0) / len];
      mx += dx * m.f - dy * m.r;
      my += dy * m.f + dx * m.r - m.z;
      if (!w.melee) this.fx(ctx, m.glass ? 'fx/zap' : 'fx/muzzle', mx, my, now);
      if (m.glass) this.feed(ctx, w, x0, y0, mx, my);
    }
    // Projectiles are in the view and the rail draws on its 'beam' event; instant weapons hit now.
    if (w.projectile || w.pierce) return;
    const ty = y1 - this.aloft(ctx, x1, y1, w);
    if (!w.melee) {
      const [c0, c1] = tracerColors(w.damageType);
      this.addLine(mx, my, x1, ty, now, w.damageType === 'bullet' || w.damageType === 'flak' ? 50 : 110, c0, c1, w.damageType === 'electric');
    }
    if (cut === 'to') return;
    if (w.damageType === 'electric') this.fx(ctx, 'fx/zap', x1, ty, now);
    else if (!w.splashRadius) {
      this.fx(ctx, 'fx/hit_spark', x1, ty, now);
      this.burst(x1, ty, 2, w.damageType === 'fire' ? FIRE : SPARK, 40, 200);
    }
  }

  /** A unit died at (sx, sy) sub-units: infantry fall (corpse), vehicles / aircraft explode. */
  private onDeath(ctx: RenderCtx, sx: number, sy: number, owner: number, r: number, x: number, y: number): void {
    const now = this.clock;
    // Who died: the nearest unit of that owner in the previous snapshot that is gone now.
    let def = '';
    let facing = 0;
    let best = 24 * SUB_PER_PX;
    const prev = ctx.client.prevView;
    if (prev) {
      for (const u of prev.units) {
        if (u.owner !== owner || ctx.client.units.has(u.id)) continue;
        const d = Math.abs(u.x - sx) + Math.abs(u.y - sy);
        if (d < best) {
          best = d;
          def = u.def;
          facing = u.facing;
        }
      }
    }
    const a = def ? ctx.art.unit(def) : null;
    if (r === 0) {
      if (a && a.die) {
        const ramp = ctx.ramp(owner);
        this.addAnim(a.body, 'die', x, y, now, a.fps, a.anims.die ?? 1, sheetDir(a.dirs, facing), ramp, CORPSE_HOLD_MS, CORPSE_FADE_MS, true);
      } else this.burst(x, y, 4, DEBRIS, 20, 300, 40);
      return;
    }
    if (a?.air) {
      this.fx(ctx, 'fx/explosion_air', x, y - a.altitude, now);
      this.burst(x, y - a.altitude, 8, DEBRIS, 40, 600, 120);
      if (a.blip === 'commander') this.fx(ctx, 'fx/shockwave', x, y, now);
      return;
    }
    const big = (a?.def.sprite.size ?? 12) >= 20;
    this.fx(ctx, big ? 'fx/explosion_large' : 'fx/explosion_small', x, y, now);
    this.burst(x, y, big ? 14 : 8, FIRE, 55, 450, 60);
    this.burst(x, y, big ? 10 : 5, DEBRIS, 45, 650, 140);
    this.addScorch(x, y, big ? 3 : 2, now);
  }

  /** Structure collapse: staggered explosions over the footprint (r = larger side in tiles). */
  private onCollapse(ctx: RenderCtx, x: number, y: number, r: number, now: number): void {
    const n = Math.min(5, r + 1);
    const spread = r * 6;
    for (let k = 0; k < n; k++) {
      const ox = k === 0 ? 0 : (tileHash(k, Math.round(x), 3) % (2 * spread + 1)) - spread;
      const oy = k === 0 ? 0 : (tileHash(k, Math.round(y), 4) % (2 * spread + 1)) - spread;
      this.fx(ctx, k === 0 && r >= 2 ? 'fx/explosion_large' : 'fx/explosion_small', x + ox, y + oy, now + k * 90);
    }
    this.burst(x, y, 6 * r, DEBRIS, 30 + 15 * r, 800, 120);
    this.burst(x, y, 4 * r, SMOKE, 12, 1200, -12, 10);
    this.addScorch(x, y, Math.min(4, r + 1), now);
  }

  /** Relaunch prep: halo and flames of every Core in view whose thrusters burn, plus their sparks and smoke. */
  private drawThrusters(ctx: RenderCtx, structures: readonly StructureView[], dt: number): void {
    const { cull: c } = ctx;
    const now = this.clock;
    this.sparkMs += dt;
    this.smokeMs += dt;
    const sparks = Math.floor(this.sparkMs / 60);
    const puffs = Math.floor(this.smokeMs / 260);
    this.sparkMs -= sparks * 60;
    this.smokeMs -= puffs * 260;
    for (const s of structures) {
      if (s.def !== 'core' || (s.flags & SF.THRUSTERS) === 0) continue;
      const half = (s.w * PX_PER_TILE) / 2;
      const cx = (s.tx + s.w / 2) * PX_PER_TILE;
      const cy = (s.ty + s.h / 2) * PX_PER_TILE;
      const r = half + GLOW_REACH;
      if (cx + r < c.x0 || cx - r > c.x1 || cy + r < c.y0 || cy - r > c.y1) continue;
      if (!this.glowTex.length) {
        for (let k = 0; k < GLOW_FLICKER.length; k++) this.glowTex.push(indexedTexture(thrusterGlowImage(half, k)));
        for (let k = 0; k < FLAMES.length; k++) this.flameTex.push(indexedTexture(thrusterFlameImage(k)));
      }
      const g = ctx.st.settings.reduceFlashing ? 0 : GLOW_ORDER[Math.floor(now / GLOW_MS) % GLOW_ORDER.length];
      this.decals.tex(this.glowTex[g], cx - r, cy - r);
      const front = cy + half - 2;
      for (let k = 0; k < NOZZLES.length; k++) this.layer.tex(this.flameTex[(Math.floor(now / FLAME_MS) + k * 2) % FLAMES.length], cx + NOZZLES[k] - 2, front);
      // Never crowd out the fighting's own particles.
      if (this.particles.n > this.particles.capacity / 2) continue;
      const rnd = this.rand;
      for (let k = 0; k < sparks; k++) {
        const n = NOZZLES[Math.floor(rnd.next() * NOZZLES.length)];
        this.particles.spawn(cx + n, front + 3, rnd.range(-28, 28), rnd.range(8, 30), rnd.range(200, 420), FIRE[1 + Math.floor(rnd.next() * 4)], 1, 0);
      }
      for (let k = 0; k < puffs; k++) {
        const side = rnd.next() < 0.5 ? -1 : 1;
        this.particles.spawn(cx + side * (half + rnd.range(0, 6)), cy + half - rnd.range(0, 10), side * rnd.range(4, 12), -rnd.range(8, 18), rnd.range(800, 1400), SMOKE[Math.floor(rnd.next() * SMOKE.length)], 2, -6);
      }
    }
  }

  /** Units being mended by a Repair Depot or Airpad (§9.2): green sparkles rising from them. */
  private drawMending(ctx: RenderCtx, units: readonly UnitView[], dt: number): void {
    this.mendMs += dt;
    if (this.mendMs < MEND_MS) return;
    this.mendMs %= MEND_MS;
    const rnd = this.rand;
    this.about(ctx, units, (u) => (u.flags & UF.MENDING) !== 0, (x, y, lift, half) => {
      this.particles.spawn(x + rnd.range(-half, half), y - lift + rnd.range(-half, half) / 2, 0, -rnd.range(10, 18), rnd.range(450, 800), HEAL[Math.floor(rnd.next() * HEAL.length)], rnd.next() < 0.4 ? 2 : 1, 0);
    });
  }

  /** Ships at a theft (§15.1): coins rise from the ground around them and fly in. */
  private drawThefts(ctx: RenderCtx, units: readonly UnitView[], dt: number): void {
    this.theftMs += dt;
    if (this.theftMs < THEFT_MS) return;
    this.theftMs %= THEFT_MS;
    const rnd = this.rand;
    this.about(ctx, units, (u) => (u.flags & UF.CHANNELING) !== 0, (x, y, lift) => {
      const a = rnd.next() * Math.PI * 2;
      const r = rnd.range(COIN_R / 2, COIN_R);
      const dx = Math.cos(a) * r;
      const dy = Math.sin(a) * r;
      const s = COIN_MS / 1000;
      this.particles.spawn(x + dx, y + dy, -dx / s, (-dy - lift) / s, COIN_MS, GOLD[Math.floor(rnd.next() * GOLD.length)], rnd.next() < 0.5 ? 2 : 1, 0);
    });
  }

  /**
   * For as long as it lasts (§11.7, §15.5): arcs jump across what an EMP has knocked out, and sparks fly from it and fall; others rise
   * from what is overcharged.
   */
  private drawSparks(ctx: RenderCtx, { units, structures }: ViewSnapshot, dt: number): void {
    const rnd = this.rand;
    this.empMs += dt;
    if (this.empMs >= EMP_MS) {
      this.empMs %= EMP_MS;
      const calm = ctx.st.settings.reduceFlashing;
      const spark = (x: number, y: number) => {
        if (rnd.next() < 0.5) return; // now here, now there
        const a = rnd.next() * 2 * Math.PI;
        const [dx, dy] = [Math.cos(a) * 6, Math.sin(a) * 6];
        if (!calm) this.addLine(x - dx, y - dy, x + dx, y + dy, this.clock, ARC_MS, P.white, P.yellow, true);
        for (let k = 0; k < 2; k++) this.particles.spawn(x, y, rnd.range(-20, 20), -rnd.range(10, 45), rnd.range(200, 380), SPARK[Math.floor(rnd.next() * SPARK.length)], k + 1, 160);
      };
      this.about(ctx, units, (u) => (u.status & EMP) !== 0, (x, y, lift, half) => spark(x + rnd.range(-half, half) / 2, y - lift + rnd.range(-half, half) / 2));
      this.over(ctx, structures, SF.DISABLED, spark);
    }
    this.overMs += dt;
    if (this.overMs >= OVER_MS) {
      this.overMs %= OVER_MS;
      const rise = (x: number, y: number) => this.particles.spawn(x, y, 0, -rnd.range(25, 50), rnd.range(250, 500), VOLTS[Math.floor(rnd.next() * VOLTS.length)], rnd.next() < 0.6 ? 2 : 1, 0);
      this.about(ctx, units, (u) => (u.status & OVERCHARGED) !== 0, (x, y, lift, half) => rise(x + rnd.range(-half, half), y - lift + rnd.range(-half, half) / 2));
      this.over(ctx, structures, SF.OVERCHARGED, rise);
    }
  }

  /** Every unit in view that is like that: where it stands, how high it flies and half its width (px). */
  private about(ctx: RenderCtx, units: readonly UnitView[], on: (u: UnitView) => boolean, spawn: (x: number, y: number, lift: number, half: number) => void): void {
    const { cull: c } = ctx;
    const p = this.pos;
    for (const u of units) {
      if (!on(u) || (u.flags & UF.INSIDE) !== 0 || !ctx.client.interpolatedPos(u.id, ctx.now, p)) continue;
      if (p.x < c.x0 || p.x > c.x1 || p.y < c.y0 || p.y > c.y1 + 16) continue;
      if (this.particles.n > this.particles.capacity / 2) return;
      const a = ctx.art.unit(u.def);
      spawn(p.x, p.y, a?.air ? a.altitude : 0, a ? (a.box.x1 - a.box.x0) / 2 : 4);
    }
  }

  /** Places on every building in view with this flag, more of them on a bigger one. */
  private over(ctx: RenderCtx, structures: readonly StructureView[], flag: number, spawn: (x: number, y: number) => void): void {
    const { cull: c } = ctx;
    const rnd = this.rand;
    for (const s of structures) {
      if ((s.flags & flag) === 0) continue;
      const [x, y, w, h] = [s.tx, s.ty, s.w, s.h].map((t) => t * PX_PER_TILE);
      if (x + w < c.x0 || x > c.x1 || y + h < c.y0 || y > c.y1) continue;
      for (let k = Math.ceil((s.w * s.h) / 3); k > 0; k--) {
        if (this.particles.n > this.particles.capacity / 2) return;
        spawn(x + rnd.range(3, w - 3), y + rnd.range(3, h - 3));
      }
    }
  }

  // ---------------------------------------------------------------------------------------- drawing
  private line(layer: SpriteLayer, x0: number, y0: number, x1: number, y1: number, color: number, dash = 0, phase = 0): void {
    this.runLayer = layer;
    this.runColor = color;
    lineRuns(x0, y0, x1, y1, this.run, dash, phase);
  }

  /** `up`: how high it flies, px, if it doesn't come down in an arc. */
  private projectileArt(id: string): { key: string; anim: string; bundle: boolean; up: number } {
    let a = this.projArt.get(id);
    if (!a) {
      const cargo = bundleCargo(id);
      const w = weaponById(id);
      a = cargo ? { key: BUNDLE_KEY, anim: cargo, bundle: true, up: 0 } : { key: w ? projectileKey(w) : 'fx/proj/bullet', anim: 'fly', bundle: false, up: w?.targetsAir && !w.targetsGround ? SKY : 0 };
      this.projArt.set(id, a);
    }
    return a;
  }

  /** Ingest this frame's events, advance particles and draw everything (beams: the entity pass's beam list). */
  draw(ctx: RenderCtx, beams: readonly Beam[], beamCount: number): void {
    const dt = ctx.fx.dt;
    const now = (this.clock = ctx.fx.now);
    this.sw = ctx.swatch;
    if (ctx.client.view) this.ingest(ctx);
    const fin = ctx.st.finale;
    if (fin?.blast && fin.t0 !== this.finaleT0) {
      this.finaleT0 = fin.t0;
      // Over the Core as it blows, or at once over a ship that is already gone.
      const core = ctx.blasts.at(fin.blast.x, fin.blast.y);
      if (core) core.last = true;
      else this.onFinale(ctx, fin.blast.x, fin.blast.y);
    }
    this.particles.step(dt);
    const c = ctx.cull;
    const decals = this.decals;
    const layer = this.layer;
    decals.begin();
    layer.begin();

    // Landing craters (permanent): one under every Core seen (scanned once per snapshot) or impact watched.
    const snap = ctx.client.view;
    if (snap && snap.tick !== this.craterTick) {
      this.craterTick = snap.tick;
      for (const s of snap.structures) if (s.def === 'core') this.addCrater((s.tx + s.w / 2) * PX_PER_TILE, (s.ty + s.h / 2) * PX_PER_TILE);
    }
    if (this.craters.length) {
      const tex = (this.craterTex ??= indexedTexture(scorchImage(CRATER_R, 16)));
      for (const cr of this.craters) {
        if (cr.x + CRATER_R < c.x0 || cr.x - CRATER_R > c.x1 || cr.y + CRATER_R < c.y0 || cr.y - CRATER_R > c.y1) continue;
        decals.tex(tex, cr.x - CRATER_R, cr.y - CRATER_R);
      }
    }
    if (snap) {
      this.drawThrusters(ctx, snap.structures, dt);
      this.drawMending(ctx, snap.units, dt);
      this.drawThefts(ctx, snap.units, dt);
      this.drawSparks(ctx, snap, dt);
    }

    // Scorches (fading by dither levels).
    for (let i = 0; i < this.scorches.length; i++) {
      const s = this.scorches[i];
      const lvl = scorchLevel(now - s.t0);
      if (lvl < 0) continue;
      const r = SCORCH_RADII[s.size];
      if (s.x + r < c.x0 || s.x - r > c.x1 || s.y + r < c.y0 || s.y - r > c.y1) continue;
      decals.tex(this.scorchTex[s.size][lvl], s.x - r, s.y - r);
    }

    this.drawBlasts(ctx);

    // Sheet animations (corpses into the decal layer, the rest over everything); compacted in place.
    let wr = 0;
    for (let i = 0; i < this.animCount; i++) {
      const a = this.anims[i];
      const playMs = (a.frames * 1000) / a.fps;
      const age = now - a.t0;
      if (age >= playMs + a.hold + a.fade) continue; // finished
      // keep
      if (wr !== i) {
        this.anims[i] = this.anims[wr];
        this.anims[wr] = a;
      }
      wr++;
      if (age < 0) continue; // staggered, not started
      if (a.x < c.x0 - 32 || a.x > c.x1 + 32 || a.y < c.y0 - 32 || a.y > c.y1 + 32) continue;
      const fi = Math.min(a.frames - 1, Math.floor((age * a.fps) / 1000));
      let f;
      if (age > playMs + a.hold) {
        const t = (age - playMs - a.hold) / Math.max(1, a.fade);
        const level = t < 1 / 3 ? 12 : t < 2 / 3 ? 8 : 4;
        f = ctx.dither.frame(a.key, a.anim, a.dir, fi, a.ramp, level);
      } else f = ctx.frames.get(a.key, a.anim, a.dir, fi, a.ramp);
      if (f) (a.decal ? decals : layer).frame(f, a.x, a.y);
    }
    this.animCount = wr;

    // Projectiles: ground shadow pixel under arcing shells, then the sprite lifted by the arc height.
    const view = ctx.client.view;
    if (view) {
      const p = this.pos;
      for (const pr of view.projectiles) {
        if (!ctx.client.interpolatedProjectilePos(pr.id, ctx.now, p)) continue;
        if (p.x < c.x0 || p.x > c.x1 || p.y < c.y0 || p.y > c.y1 + 32 + pr.arcH) continue;
        const { key, anim, bundle, up } = this.projectileArt(pr.weapon);
        const h = pr.arcH || up;
        const n = ctx.frames.frames(key, anim) || 1;
        const f = ctx.frames.get(key, anim, bundle ? 0 : pr.dir, loopFrame(n, 12, now, phaseOf(pr.id)), bundle ? ctx.ramp(pr.owner) : null);
        if (bundle) {
          layer.tex(ctx.swatch.get(P.night), Math.round(p.x) - 3, Math.round(p.y), 6, 1);
          layer.tex(ctx.swatch.get(P.night), Math.round(p.x) - 2, Math.round(p.y) + 1, 4, 1);
        } else if (h > 0) layer.tex(ctx.swatch.get(P.night), Math.round(p.x), Math.round(p.y), 1, 1);
        if (f) layer.frame(f, p.x, p.y - h);
      }
    }

    // Builder / mining beams (marching dashes toward the work).
    const march = Math.floor(now / 70);
    for (let i = 0; i < beamCount; i++) {
      const b = beams[i];
      if (!this.inView(ctx, b.x0, b.y0, b.x1, b.y1)) continue;
      this.line(layer, b.x0, b.y0, b.x1, b.y1, b.color, b.mining ? 2 : 3, -march);
    }

    // Tracers, lasers, rails, chain lightning (colors shift core → tail over their short life; no alpha).
    let wl = 0;
    for (let i = 0; i < this.lineCount; i++) {
      const l = this.lines[i];
      const age = now - l.t0;
      if (age >= l.dur) continue;
      if (wl !== i) {
        this.lines[i] = this.lines[wl];
        this.lines[wl] = l;
      }
      wl++;
      if (age < 0) continue; // still to come
      const color = age < l.dur / 2 ? l.c0 : l.c1;
      if (l.zap) {
        // Jagged: two segments through a midpoint jittered perpendicular to the line, re-rolled every 40 ms.
        const dx = l.x1 - l.x0;
        const dy = l.y1 - l.y0;
        const len = Math.hypot(dx, dy) || 1;
        const j = ((tileHash(Math.floor(now / 40), Math.round(l.x0), Math.round(l.y1)) % 7) - 3) * Math.min(1, len / 24);
        const mx = (l.x0 + l.x1) / 2 + (-dy / len) * j;
        const my = (l.y0 + l.y1) / 2 + (dx / len) * j;
        this.line(layer, l.x0, l.y0, mx, my, color);
        this.line(layer, mx, my, l.x1, l.y1, color);
      } else this.line(layer, l.x0, l.y0, l.x1, l.y1, color);
    }
    this.lineCount = wl;

    // Impact shockwaves (2-px rings, white → orange → gone).
    let ws = 0;
    for (let i = 0; i < this.shocks.length; i++) {
      const sh = this.shocks[i];
      const age = now - sh.t0;
      const r = shockRadius(age);
      if (r < 0 && age >= 0) continue;
      this.shocks[ws++] = sh;
      if (r < 0) continue;
      if (sh.x + r < c.x0 || sh.x - r > c.x1 || sh.y + r < c.y0 || sh.y - r > c.y1) continue;
      this.runLayer = layer;
      this.runColor = shockColor(age);
      annulusRuns(sh.x, sh.y, r, SHOCK_THICK, this.run);
    }
    this.shocks.length = ws;

    // Battle-royale waves: clipped runs, so a 10-tile ring costs what is on screen.
    let ww = 0;
    for (let i = 0; i < this.waves.length; i++) {
      const wv = this.waves[i];
      const age = now - wv.t0;
      const r = waveRadius(wv.r0, wv.r1, wv.ms, age);
      if (r < 0 && age >= 0) continue;
      this.waves[ww++] = wv;
      if (r < 0) continue;
      this.runLayer = layer;
      this.runColor = age < wv.ms * 0.4 ? wv.c0 : wv.c1;
      annulusRunsClipped(wv.x, wv.y, r, wv.thick, Math.floor(c.x0), Math.floor(c.y0), Math.ceil(c.x1), Math.ceil(c.y1), this.run);
    }
    this.waves.length = ww;

    // Particles on top.
    const pt = this.particles;
    for (let i = 0; i < pt.n; i++) {
      const x = Math.round(pt.x[i]);
      const y = Math.round(pt.y[i]);
      if (x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) continue;
      const s = pt.size[i];
      layer.tex(ctx.swatch.get(pt.color[i]), x, y, s, s);
    }

    decals.end();
    layer.end();
  }

  destroy(): void {
    this.decals.destroy();
    this.layer.destroy();
    for (const row of this.scorchTex) for (const t of row) t.destroy(true);
    this.craterTex?.destroy(true);
    this.craterTex = null;
    for (const t of this.glowTex) t.destroy(true);
    for (const t of this.flameTex) t.destroy(true);
    for (const t of this.blastTex) t?.destroy(true);
    this.glowTex.length = 0;
    this.flameTex.length = 0;
    this.blastTex.fill(null);
    this.reset();
  }
}

/** True when a unit view is an aircraft or commander for effects purposes (flags only, no art). */
export function isAirborne(flags: number): boolean {
  return (flags & (UF.AIR | UF.COMMANDER)) !== 0;
}
