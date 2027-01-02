// World entities in the native target (§21.7 steps 3–4): structures, plans, ghosts, ground units and pickups in one
// y-sorted ground layer, then aircraft / commander shadows, then aircraft and commanders (y-sorted among themselves).
//
//  - Structures: body `s/<def>[@rot]` in the owner's team ramp; construction shows the 3 build stages by progress,
//    selling plays them backwards, ≤ 50% HP shows the damaged frames; turrets add the 16-direction barrel layer
//    facing their target (last facing kept when idle). Plans are dithered (and blink while stalled, §7.4). Infantry that
//    holds a building stands on it (§11.9, garrison.ts), and gives one that is nobody's the colours of its side.
//    A Core unfolds where it comes down (§4.4 landing, §13.8 Relaunch touchdown, §13.5 reboot); one in flight is off
//    the ground and not drawn here (landing.ts draws its pod). One going up (§13.4) stands as a wreck until its
//    fireball has it (blast.ts). What an ability puts up in the field comes up out of the ground (rising.ts).
//  - Ghosts (§12.4): last-known enemy structures under fog, drawn Bayer-thinned (stale ones thinner) so they never
//    read as live; the fog pass then darkens them like the ground they stand on.
//  - Units: body sheet with direction from the 16-way facing (8-way sheets fold it), walk/idle/shoot or move/hover/
//    thrust frames from the flags at the sheet fps, separate turret layer with its own facing; aircraft and
//    commanders are lifted by their sheet altitude above their ground shadow (commanders bob 1 px). Whatever flies over
//    a smoke cloud (gadgets.ts), which lies over the fog, is drawn over it in turn: smoke hides only the ground.
//    Stealthed or burrowed own units are drawn dithered (only their owner receives them at all).
//    One that sets itself up (§11.6) is drawn from a sheet of its own: the step of the way it is at, its turret on top.
//  - Builders' beams and mining beams are recorded in `beams` (world px) for the effects pass (1-px lines). The beams of
//    Energy Barriers stand on the ground like buildings and sort with the units around them (barriers.ts).
// Everything is culled against the visible rect before any sprite work; marks (brackets, bars, rings) are recorded
// for the overlay pass. An optional extra source (the benchmark scene) adds sprites to the same sorted lists.
import { CORE_SIZE, DROP_RESOLVE_SEC, POD_DESCENT_TICKS, PX_PER_TILE, SUB_PER_PX, SUB_PER_TILE, TICK_RATE, secToTicks, unitDef } from '@fallpoint/shared';
import { findFrame, silhouette } from '@fallpoint/shared/art/index';
import { P } from '@fallpoint/shared/data/palette';
import { SF, UF, sideOf, type ViewSnapshot } from '@fallpoint/shared/net/index';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { cacheInbound } from '../game/br';
import { createAnimChoice, dirOf, loopFrame, phaseOf, sheetDir, structureAnim, unfoldFrame, unitAnim } from './anim';
import { BarrierBeams } from './barriers';
import { CORE_CHARGE_MS, CORE_FLASH_MS, wreckCoverage } from './blast';
import type { RenderCtx } from './context';
import { cloudDisc } from './gadgets';
import { Rising } from './rising';
import { SortedDraw, SpriteLayer } from './sprites';

/** Bayer coverage (0..16) for plans, ghosts and stealthed units. */
export const PLAN_COVERAGE = 10;
export const GHOST_COVERAGE = 10;
export const GHOST_STALE_COVERAGE = 6;
export const STEALTH_COVERAGE = 8;
/**
 * How long a Core takes to unfold: from its pod's impact to touchdown in the landing (when only the touchdown tick is
 * known: other players' Cores, §4.4), and after a Relaunch's touchdown or an Exile's reboot.
 */
export const UNFOLD_TICKS = DROP_RESOLVE_SEC * TICK_RATE - POD_DESCENT_TICKS;

const HALF_TILE_PX = PX_PER_TILE / 2;

/** Pickup kind → sheet key (art/effects.ts pickupSheets). */
export const PICKUP_KEYS: Readonly<Record<string, string>> = {
  wreck: 'pickup/wreck_small',
  derelict_salvage: 'pickup/wreck_large',
  loot: 'pickup/loot',
  cache: 'pickup/cache_pod',
  vault: 'pickup/vault_beacon',
  coins: 'pickup/gold',
};

/** A beam from a builder / miner to its work (world px), drawn by the effects pass. */
export interface Beam {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Master palette index. */
  color: number;
  mining: boolean;
}

/** Extra sprites drawn into the sorted entity lists (the benchmark scene). Returns the number of entities added. */
export interface SpriteSource {
  emit(ctx: RenderCtx, ground: SortedDraw, air: SortedDraw, shadows: SpriteLayer): number;
}

/** Does something that flies at (x, y) (world px, as drawn) lie over a smoke cloud, or over its rim? */
function overSmoke(clouds: ViewSnapshot['you']['clouds'], x: number, y: number): boolean {
  for (const c of clouds) {
    const d = cloudDisc(c);
    if (Math.hypot(d.x - x, d.y - y) < d.r + PX_PER_TILE) return true;
  }
  return false;
}

export class EntityLayers {
  readonly ground = new SpriteLayer();
  readonly shadows = new SpriteLayer();
  readonly air = new SpriteLayer();
  /** Aircraft and ships over smoke clouds. */
  readonly high = new SpriteLayer();
  private readonly groundList = new SortedDraw();
  private readonly airList = new SortedDraw();
  private readonly highList = new SortedDraw();
  private readonly barrelDir = new Map<number, number>();
  /** Cores unfolding after a Relaunch's touchdown or a reboot: id → the tick it started. */
  private readonly unfolds = new Map<number, number>();
  /** Units that set themselves up, are set up or pack up: id → how much of it is done (0..1) and which flags they had, at which tick. */
  private readonly setUps = new Map<number, { done: number; way: number; tick: number }>();
  /** The Core's wreck, all white (drawn on demand). */
  private whiteWreck: Texture | null = null;
  private readonly pos = { x: 0, y: 0 };
  private readonly tpos = { x: 0, y: 0 };
  private readonly choice = createAnimChoice();
  private readonly barriers = new BarrierBeams();
  private readonly rising = new Rising();
  readonly beams: Beam[] = [];
  beamCount = 0;
  /** Entities drawn this frame (stats). */
  drawn = 0;
  private pruneAt = 0;

  /** Sprites handed out this frame (stats). */
  get spriteCount(): number {
    return this.ground.count + this.shadows.count + this.air.count + this.high.count;
  }

  /** New match: ids start over. */
  reset(): void {
    this.barrelDir.clear();
    this.unfolds.clear();
    this.setUps.clear();
    this.barriers.reset();
    this.rising.reset();
  }

  private beam(x0: number, y0: number, x1: number, y1: number, color: number, mining: boolean): void {
    let b = this.beams[this.beamCount];
    if (!b) {
      b = { x0: 0, y0: 0, x1: 0, y1: 0, color: 0, mining: false };
      this.beams.push(b);
    }
    this.beamCount++;
    b.x0 = x0;
    b.y0 = y0;
    b.x1 = x1;
    b.y1 = y1;
    b.color = color;
    b.mining = mining;
  }

  /** Centre of an entity (unit interpolated position or structure footprint centre), world px. */
  private entityPos(ctx: RenderCtx, id: number, out: { x: number; y: number }): boolean {
    const c = ctx.client;
    if (c.units.has(id)) return c.interpolatedPos(id, ctx.now, out) !== null;
    const s = c.structures.get(id);
    if (!s) return false;
    out.x = (s.tx + s.w / 2) * PX_PER_TILE;
    out.y = (s.ty + s.h / 2) * PX_PER_TILE;
    return true;
  }

  /** Draw every visible entity (plus `extra`) into the ground / shadow / air layers. */
  draw(ctx: RenderCtx, extra?: SpriteSource | null): void {
    const { client, now } = ctx;
    this.groundList.begin();
    this.airList.begin();
    this.highList.begin();
    this.shadows.begin();
    this.beamCount = 0;
    this.drawn = 0;
    if (client.view) {
      this.drawStructures(ctx);
      this.drawWrecks(ctx);
      this.drawGhosts(ctx);
      this.drawUnits(ctx);
      this.drawPickups(ctx);
      this.drawn += this.barriers.draw(ctx, this.groundList);
      if (now > this.pruneAt) {
        // Forget barrel facings of structures that are gone (bounded memory).
        this.pruneAt = now + 5000;
        for (const id of this.barrelDir.keys()) if (!client.structures.has(id)) this.barrelDir.delete(id);
      }
    }
    if (extra) this.drawn += extra.emit(ctx, this.groundList, this.airList, this.shadows);
    this.ground.begin();
    this.groundList.flush(this.ground);
    this.ground.end();
    this.shadows.end();
    this.air.begin();
    this.airList.flush(this.air);
    this.air.end();
    this.high.begin();
    this.highList.flush(this.high);
    this.high.end();
  }

  /**
   * Every frame, whatever the view shows: Cores that came down (Relaunch) or rebooted (Exile) start to unfold, field works to
   * come up out of the ground, beams go out.
   */
  track(ctx: RenderCtx): void {
    const v = ctx.client.view;
    if (!v) return;
    this.barriers.track(ctx);
    this.rising.track(ctx);
    this.trackSetUps(ctx, v);
    for (const ev of ctx.client.frameEvents) {
      if (ev.t !== 'fx' || (ev.id !== 'core_land' && ev.id !== 'core_reboot')) continue;
      const tx = ev.x / SUB_PER_TILE - CORE_SIZE / 2;
      const ty = ev.y / SUB_PER_TILE - CORE_SIZE / 2;
      const s = v.structures.find((o) => o.def === 'core' && o.tx === tx && o.ty === ty);
      if (s) this.unfolds.set(s.id, v.tick);
    }
  }

  /**
   * The view only tells which way a unit is changing (UF.DEPLOYING, UF.DEPLOYED): how far it is follows from the time that
   * takes, in the same way as in the simulation (sim/deploy.ts), also when it turns round half way.
   */
  private trackSetUps(ctx: RenderCtx, v: ViewSnapshot): void {
    const tick = ctx.client.renderTick(ctx.now);
    for (const id of this.setUps.keys()) if (!ctx.client.units.has(id)) this.setUps.delete(id);
    for (const u of v.units) {
      const way = u.flags & (UF.DEPLOYED | UF.DEPLOYING);
      if (!way) {
        this.setUps.delete(u.id);
        continue;
      }
      const s = this.setUps.get(u.id);
      if (!s) {
        this.setUps.set(u.id, { done: way === UF.DEPLOYING ? 0 : 1, way, tick });
        continue;
      }
      const d = unitDef(u.def).deploy;
      if (way === UF.DEPLOYED) s.done = 1;
      else if (d && s.way !== UF.DEPLOYED) {
        const perTick = s.way === UF.DEPLOYING ? 1 / secToTicks(d.setupSec) : -1 / secToTicks(d.packSec);
        s.done = Math.max(0, Math.min(1, s.done + (tick - s.tick) * perTick));
      }
      s.way = way;
      s.tick = tick;
    }
  }

  private drawStructures(ctx: RenderCtx): void {
    const { client, now, cull, frames, dither, art, marks, garrisons } = ctx;
    const ch = this.choice;
    // Landing (§4.4): Cores play their 6-frame unfold from impact to touchdown (yours on its exact impact tick).
    const v = client.view!;
    const drop = v.phase === 'landing' ? v.you.drop : null;
    const rt = drop || this.unfolds.size ? client.renderTick(now) : 0;
    for (const s of v.structures) {
      if (s.state === 'packed') continue; // off the ground: a Core in flight
      const x = s.tx * PX_PER_TILE;
      const y = s.ty * PX_PER_TILE;
      const w = s.w * PX_PER_TILE;
      const h = s.h * PX_PER_TILE;
      if (x + w < cull.x0 || x > cull.x1 || y + h < cull.y0 || y - 16 > cull.y1) continue;
      const a = art.struct(s.def);
      const ramp = ctx.ramp(sideOf(s));
      const plan = s.state === 'plan';
      const blinkOff = (s.flags & SF.STALLED) !== 0 && Math.floor(now / 250) % 2 === 1;
      const rot = s.rot & 3;
      if (a && !(plan && blinkOff)) {
        const key = a.keys[rot];
        structureAnim(s.state, s.progress, s.hp, s.maxHp, ch);
        if (drop && s.def === 'core' && (a.anims.unfold ?? 0) > 0) {
          const impact = drop.land && s.owner === client.me ? drop.land.impactTick : drop.endTick - UNFOLD_TICKS;
          ch.anim = 'unfold';
          ch.frame = unfoldFrame(rt, impact, drop.endTick, a.anims.unfold);
          ch.animate = false;
        }
        const from = s.def === 'core' ? this.unfolds.get(s.id) : undefined;
        if (from !== undefined && rt >= from + UNFOLD_TICKS) this.unfolds.delete(s.id);
        else if (from !== undefined) {
          ch.anim = 'unfold';
          ch.frame = unfoldFrame(rt, from, from + UNFOLD_TICKS, a.anims.unfold ?? 1);
          ch.animate = false;
        }
        const n = a.anims[ch.anim] ?? 1;
        const fi = ch.animate ? loopFrame(n, a.fps, now, phaseOf(s.id)) : ch.frame;
        const f = plan ? dither.frame(key, 'idle', 0, 0, ramp, PLAN_COVERAGE) : frames.get(key, ch.anim, 0, fi, ramp);
        const sortY = y + h - 1;
        const sunk = this.rising.sunk(s.id, now, a.overhang[rot]);
        if (f && sunk) this.groundList.add(this.rising.cut(f, sunk), x - f.ax, y - f.ay + sunk, 1, 1, sortY);
        else if (f) this.groundList.frame(f, x, y, sortY);
        if (a.barrel && s.state === 'active') {
          let dir = this.barrelDir.get(s.id) ?? 4;
          if (s.target && this.entityPos(ctx, s.target, this.tpos)) {
            dir = dirOf(this.tpos.x - (x + w / 2), this.tpos.y - (y + h / 2), 16);
            this.barrelDir.set(s.id, dir);
          }
          const shoot = (s.flags & SF.ACTIVE) !== 0 && s.target !== 0 && Math.floor(now / 90) % 4 === 0;
          const bf = frames.get(a.barrel, shoot ? 'shoot' : 'idle', dir, 0, ramp);
          if (bf) this.groundList.frame(bf, x, y, sortY);
        }
        garrisons.draw(ctx, this.groundList, s, sortY);
      } else if (!a) {
        // Unknown def (no sheet): a team-coloured footprint so it's still visible and selectable.
        this.groundList.add(ctx.swatch.get(ramp.indices[plan ? 0 : 2]), x + 1, y + 1, w - 2, h - 2, y + h - 1);
      }
      const m = marks.add();
      m.id = s.id;
      m.structure = true;
      m.owner = sideOf(s);
      m.def = s.def;
      m.x0 = x;
      m.y0 = y - (a ? a.overhang[rot] : 0);
      m.x1 = x + w;
      m.y1 = y + h;
      m.cx = x + w / 2;
      m.cy = y + h / 2;
      m.hp = s.hp;
      m.maxHp = s.maxHp;
      this.drawn++;
    }
  }

  /** Cores going up: the wreck, white for a moment as it blows, then crumbling under the fireball (blast.ts). */
  private drawWrecks(ctx: RenderCtx): void {
    const { cull, art, dither, fx, lib } = ctx;
    if (!ctx.blasts.list.length) return;
    const key = art.struct('core')?.keys[0];
    if (!key) return;
    for (const b of ctx.blasts.list) {
      const age = fx.now - b.t0;
      const level = wreckCoverage(age);
      const x = b.x - b.half;
      const y = b.y - b.half;
      if (level <= 0 || x + 2 * b.half < cull.x0 || x > cull.x1 || y + 2 * b.half < cull.y0 || y - 16 > cull.y1) continue;
      const f = dither.frame(key, 'damaged', 0, 0, ctx.ramp(b.owner), level);
      if (!f) continue;
      const sortY = y + 2 * b.half - 1;
      this.groundList.frame(f, x, y, sortY);
      if (age < CORE_CHARGE_MS || age >= CORE_CHARGE_MS + CORE_FLASH_MS || ctx.st.settings.reduceFlashing) continue;
      const src = this.whiteWreck ? null : findFrame(lib.sheet(key)!, 'damaged', 0, 0);
      if (src) this.whiteWreck = indexedTexture(silhouette(src.img, P.white));
      if (this.whiteWreck) this.groundList.add(this.whiteWreck, Math.round(x) - f.ax, Math.round(y) - f.ay, 1, 1, sortY);
    }
  }

  private drawGhosts(ctx: RenderCtx): void {
    const { client, cull, dither, art } = ctx;
    const ch = this.choice;
    for (const g of client.view!.ghosts) {
      if (client.structures.has(g.id)) continue; // seen live this snapshot
      const x = g.tx * PX_PER_TILE;
      const y = g.ty * PX_PER_TILE;
      const w = g.w * PX_PER_TILE;
      const h = g.h * PX_PER_TILE;
      if (x + w < cull.x0 || x > cull.x1 || y + h < cull.y0 || y - 16 > cull.y1) continue;
      const a = art.struct(g.def);
      if (!a) continue;
      // GhostView has no rotation: a footprint that is the def's size transposed means a quarter turn.
      const rot = a.footprintW > 0 && a.footprintW !== g.w && g.w !== g.h ? 1 : 0;
      structureAnim(g.state, 0, g.hp, g.maxHp, ch);
      const f = dither.frame(a.keys[rot], ch.anim, 0, ch.animate ? 0 : ch.frame, ctx.ramp(g.owner), g.stale ? GHOST_STALE_COVERAGE : GHOST_COVERAGE);
      if (f) this.groundList.frame(f, x, y, y + h - 1);
      this.drawn++;
    }
  }

  private drawUnits(ctx: RenderCtx): void {
    const { client, now, cull, frames, dither, art, marks } = ctx;
    const p = this.pos;
    const ch = this.choice;
    for (const u of client.view!.units) {
      if (u.flags & UF.INSIDE) continue;
      if (!client.interpolatedPos(u.id, now, p)) continue;
      if (p.x < cull.x0 || p.x > cull.x1 || p.y < cull.y0 || p.y > cull.y1 + 16) continue;
      const a = art.unit(u.def);
      const ramp = ctx.ramp(u.owner);
      let lift = 0;
      let box = a?.box;
      if (a) {
        const facing = client.displayFacing(u, now);
        const dir = sheetDir(a.dirs, facing);
        unitAnim(a.anims, u.flags, a.air, ch);
        const n = a.anims[ch.anim] ?? 1;
        let fi = ch.animate ? loopFrame(n, a.fps, now, phaseOf(u.id)) : 0;
        let sheet = a.body;
        let sortY = p.y;
        const s = a.setUp && this.setUps.get(u.id);
        if (a.setUp && s) {
          const step = (u.flags & UF.DEPLOYING) === 0 ? a.setUp.steps : Math.min(a.setUp.steps - 1, Math.floor(s.done * a.setUp.steps));
          sheet = a.setUp.key;
          ch.anim = step < a.setUp.steps ? 'setup' : 'idle';
          fi = step < a.setUp.steps ? step : 0;
          box = a.setUp.boxes[step][facing];
          // A wall stands on its tiles like a building: in front of whoever is behind it, or passes through it.
          if (a.def.deploy?.wall) sortY += facing % 8 === 4 ? HALF_TILE_PX - 1 : (a.def.deploy.wall * PX_PER_TILE) / 2 - 1;
        }
        const ghostly = (u.flags & (UF.STEALTHED | UF.BURROWED)) !== 0;
        const body = ghostly ? dither.frame(sheet, ch.anim, dir, fi, ramp, STEALTH_COVERAGE) : frames.get(sheet, ch.anim, dir, fi, ramp);
        let list = this.groundList;
        if (a.air) {
          lift = a.altitude + (a.blip === 'commander' ? loopFrame(2, 2, now, phaseOf(u.id)) : 0);
          const sh = a.shadow ? frames.get(a.shadow, 'idle', dir, 0, null) : null;
          if (sh) this.shadows.frame(sh, p.x, p.y);
          list = overSmoke(client.view!.you.clouds, p.x, p.y - lift) ? this.highList : this.airList;
        }
        if (body) list.frame(body, p.x, p.y - lift, sortY);
        if (a.turret && !(s && a.setUp!.fireZ)) {
          const tf = frames.get(a.turret, u.flags & UF.FIRING ? 'shoot' : 'idle', sheetDir(16, u.turret), 0, ramp);
          if (tf) list.frame(tf, p.x, p.y - lift, sortY);
        }
      } else {
        this.groundList.add(ctx.swatch.get(ramp.indices[2]), Math.round(p.x) - 2, Math.round(p.y) - 2, 4, 4, p.y);
      }
      // Build beam to the structure being built / repaired, mining beam to the ore tile (Mindustry style).
      if (u.beam && (u.flags & UF.BUILDING) !== 0 && this.entityPos(ctx, u.beam, this.tpos)) this.beam(p.x, p.y - lift, this.tpos.x, this.tpos.y, ramp.indices[3], false);
      else if (u.flags & UF.MINING && u.mineTile >= 0 && client.info) {
        const W = client.info.mapW;
        this.beam(p.x, p.y - lift, (u.mineTile % W) * 16 + 8, Math.floor(u.mineTile / W) * 16 + 8, 18, true);
      }
      const m = marks.add();
      m.id = u.id;
      m.structure = false;
      m.owner = u.owner;
      m.def = u.def;
      if (box) {
        m.x0 = p.x + box.x0;
        m.y0 = p.y - lift + box.y0;
        m.x1 = p.x + box.x1;
        m.y1 = p.y - lift + box.y1;
      } else {
        m.x0 = p.x - 3;
        m.y0 = p.y - 3;
        m.x1 = p.x + 3;
        m.y1 = p.y + 3;
      }
      m.cx = p.x;
      m.cy = p.y;
      m.hp = u.hp;
      m.maxHp = u.maxHp;
      this.drawn++;
    }
  }

  private drawPickups(ctx: RenderCtx): void {
    const { client, now, cull, frames } = ctx;
    const rt = client.renderTick(now);
    for (const pk of client.view!.pickups) {
      if (cacheInbound(pk, rt)) continue; // still in the sky: brmarks.ts draws its beacon and the mini drop
      const x = Math.round(pk.x / SUB_PER_PX);
      const y = Math.round(pk.y / SUB_PER_PX);
      if (x < cull.x0 || x > cull.x1 || y < cull.y0 || y > cull.y1 + 16) continue;
      const key = pk.relic ? 'pickup/relic' : (PICKUP_KEYS[pk.kind] ?? 'pickup/loot');
      const n = frames.frames(key, 'idle') || 1;
      const f = frames.get(key, 'idle', 0, loopFrame(n, 8, now, phaseOf(pk.id)), ctx.ramp(-1));
      if (f) this.groundList.frame(f, x, y, y);
      this.drawn++;
    }
  }

  destroy(): void {
    this.ground.destroy();
    this.shadows.destroy();
    this.air.destroy();
    this.high.destroy();
    this.whiteWreck?.destroy(true);
    this.whiteWreck = null;
    this.reset();
  }
}
