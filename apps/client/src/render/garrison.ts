// Infantry on the buildings it holds (§11.9, D-CLIENT-58). The view tells which of your units are in a building, how many of
// your side are, and of everybody else's only that somebody is (D-NET-33). Out of that this makes one figure per place (art:
// Posts): whoever gets in takes the first free place and keeps it.
//
// In the simulation everybody in a building fires from its middle. Here each shot is given to one of the figures: whoever
// carries such a weapon and hasn't fired for longest. It turns to the target, and the flash and the tracer start at its gun
// (`shots`, read by effects.ts).
import { PX_PER_TILE, SUB_PER_PX, SUB_PER_TILE, allUnitDefs, factionUnitId, hasUnitDef, unitDef, weaponById } from '@fallpoint/shared';
import { buildingPosts } from '@fallpoint/shared/art/index';
import { SF, sideOf, type StructureView, type UnitView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { Rectangle, Texture } from 'pixi.js';
import type { FrameRef } from '../assets/art';
import { dirOf, loopFrame, phaseOf, sheetDir } from './anim';
import type { RenderCtx } from './context';
import type { SortedDraw } from './sprites';

/** So many of an enemy's are shown, however many there are: how many is their secret (D-NET-33). */
const STRANGERS = 2;
/** So long after a shot a figure has its gun up, and looks where it fired (ms). */
const SHOOT_MS = 200;
const LOOK_MS = 2500;
/** How far above its feet it holds the gun, px. */
const GUN_Z = 4;

interface Man {
  /** Your unit's id; 0 = somebody else's. */
  id: number;
  def: string;
  owner: number;
  /** Its last shot (effects' clock) and where to: 0–7, 0 = east, clockwise. */
  shot: number;
  dir: number;
}

const armed = (def: string, weapon: string) => hasUnitDef(def) && unitDef(def).weapons.some((w) => w.id === weapon);

export class Garrisons {
  /** Building → who is at each of its places. */
  private readonly men = new Map<number, (Man | null)[]>();
  /** This frame's shots out of buildings: where the gun is, world px. */
  readonly shots = new Map<ViewEvent, { x: number; y: number }>();
  private view: ViewSnapshot | null = null;
  /** Frames without their lowest rows, by how many. */
  private readonly cut = new Map<number, Map<FrameRef, FrameRef>>();

  /** Every frame, whatever the view shows (after the clock's tick). */
  track(ctx: RenderCtx): void {
    const v = ctx.client.view;
    this.shots.clear();
    if (!v) return;
    if (v !== this.view) this.muster(ctx, v);
    this.view = v;
    if (!this.men.size) return;
    for (const ev of ctx.client.frameEvents) if (ev.t === 'fx' && ev.x2 !== undefined && weaponById(ev.id)) this.fire(ctx, ev);
  }

  /** Who is where by the new view. */
  private muster(ctx: RenderCtx, v: ViewSnapshot): void {
    const inside = new Map<number, UnitView[]>();
    for (const u of v.units) if (u.inside) inside.set(u.inside, [...(inside.get(u.inside) ?? []), u]);
    const before = new Map(this.men);
    this.men.clear();
    for (const s of v.structures) {
      const posts = s.flags & SF.MANNED && s.state === 'active' ? buildingPosts(s.def) : undefined;
      if (!posts) continue;
      const mine = inside.get(s.id) ?? [];
      const side = sideOf(s);
      // Your side is told how many there are, of whom some are yours.
      const others = s.men ? s.men - mine.length : STRANGERS;
      let n = 0;
      const men = (before.get(s.id) ?? posts.at.map(() => null)).map((m) => {
        if (!m) return null;
        return (m.id ? mine.some((u) => u.id === m.id) : m.owner === side && n++ < others) ? m : null;
      });
      const take = (id: number, def: string, owner: number) => {
        const free = men.indexOf(null);
        if (free >= 0) men[free] = { id, def, owner, shot: -Infinity, dir: 0 };
      };
      for (const u of mine) if (!men.some((m) => m?.id === u.id)) take(u.id, u.def, u.owner);
      const faction = ctx.client.player(side)?.faction;
      for (; n < others; n++) take(0, faction ? factionUnitId(faction, 'rifleman') : 'rifleman', side);
      this.men.set(s.id, men);
    }
  }

  /** A shot: if it came out of a building with somebody on it, one of them fired it. */
  private fire(ctx: RenderCtx, ev: ViewEvent & { t: 'fx' }): void {
    for (const [id, men] of this.men) {
      const s = ctx.client.structures.get(id);
      if (!s || ev.x !== (s.tx + s.w / 2) * SUB_PER_TILE || ev.y !== (s.ty + s.h / 2) * SUB_PER_TILE) continue;
      let by = -1;
      // Whoever has such a weapon; else a stranger, who then has one. Among those, whoever fired longest ago.
      const rank = (m: Man) => (armed(m.def, ev.id) ? 0 : 1);
      men.forEach((m, i) => {
        if (!m || (m.id && rank(m))) return;
        const b = men[by];
        if (!b || rank(m) < rank(b) || (rank(m) === rank(b) && m.shot < b.shot)) by = i;
      });
      const m = men[by];
      if (!m) return;
      if (rank(m)) m.def = allUnitDefs().find((d) => d.armor === 'infantry' && armed(d.id, ev.id))?.id ?? m.def;
      const [px, py] = buildingPosts(s.def)!.at[by];
      const at = { x: s.tx * PX_PER_TILE + px, y: s.ty * PX_PER_TILE + py - GUN_Z };
      m.shot = ctx.fx.now;
      m.dir = dirOf(ev.x2! / SUB_PER_PX - at.x, ev.y2! / SUB_PER_PX - at.y, 8);
      this.shots.set(ev, at);
      return;
    }
  }

  /** Whoever is on this building, over its picture. */
  draw(ctx: RenderCtx, list: SortedDraw, s: StructureView, sortY: number): void {
    const men = this.men.get(s.id);
    if (!men) return;
    const { at, hidden } = buildingPosts(s.def)!;
    men.forEach((m, i) => {
      const a = m && ctx.art.unit(m.def);
      if (!a) return;
      const [x, y, looks] = at[i];
      const ago = ctx.fx.now - m.shot;
      const anim = ago < SHOOT_MS ? 'shoot' : 'idle';
      const dir = sheetDir(a.dirs, 2 * (ago < LOOK_MS ? m.dir : looks));
      const f = ctx.frames.get(a.body, anim, dir, loopFrame(a.anims[anim] ?? 1, a.fps, ctx.now, phaseOf(s.id + i)), ctx.ramp(m.owner));
      if (f) list.frame(this.above(f, hidden), s.tx * PX_PER_TILE + x, s.ty * PX_PER_TILE + y, sortY);
    });
  }

  /** A frame without its lowest rows: a parapet hides them. */
  private above(f: FrameRef, rows: number): FrameRef {
    if (!rows) return f;
    let frames = this.cut.get(rows);
    if (!frames) this.cut.set(rows, (frames = new Map()));
    let c = frames.get(f);
    if (!c) {
      const r = f.texture.frame;
      c = { ...f, h: f.h - rows, texture: new Texture({ source: f.texture.source, frame: new Rectangle(r.x, r.y, r.width, r.height - rows) }) };
      frames.set(f, c);
    }
    return c;
  }

  /** New match: ids start over. */
  reset(): void {
    this.men.clear();
    this.shots.clear();
    this.view = null;
  }
}
