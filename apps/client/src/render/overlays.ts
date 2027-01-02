// World overlays (§21.7 step 7), drawn into the native target AFTER the fog pass so they stay readable over fogged
// ground, still on whole native pixels and in palette colors only (§19.1). Bottom to top:
//  1. Grid & Build Area overlay (§8.5 item 9, §9.1; O key, also while placing a structure): Severed tiles hatched,
//     the Build Area edge from the server's buildable bitset, Core / Core Tower build rings; with O also the rings of
//     Power Nodes without power, isolated structures blinking amber and unpowered ones blinking red. The power fields'
//     common edge, lights running along it: with O, while putting up a node, for whoever runs on a battery (D-CLIENT-62).
//  2. Grid links (§8.5 item 8): 1-px laser lines between linked structures; on your Main Grid, palette-cycling
//     flow pixels travel toward your Core. Live wires (§15.5) crackle, anybody's. Where your Mass Drivers fire: dashes
//     that run from sender to catcher, with the Grid overlay on, for the driver selected or pointed at, and while one is
//     being placed (§8.5.7).
//  3. Plans (dashed footprints) and, drawn like them, the rows your Sappers are on their way to put up (D-CLIENT-56);
//     placement preview (§9.1: dithered structure + footprint tiles white = OK, red = blocked, yellow = valid but
//     off-Grid), how far the previewed def will reach (turret, tower, node, shield …), and the phone's pending plan
//     ghosts (§17.4).
//  4. Weapon range rings (dotted) for the selection when the ranges overlay is on, and for the hovered entity; how far a
//     building's own ability goes (Discharge).
//  5. Rally lines + flags of selected own producers.
//  6. Selection brackets (relation colors) and 1-px health bars only when selected, hovered or damaged (§19.3);
//     construction shows a progress bar instead. Over the bar of a building or a transport, when it is selected or
//     hovered: a pip for everybody it has room for, filled for each who is in it (§11.9, D-CLIENT-58). Also over it, for
//     units that run on one: a battery (§15.5, D-CLIENT-65), when selected, hovered or running low.
//  7. Move / attack markers (instant feedback, §21.7), pings (local and Locator), the box-select rectangle.
import { MASS_DRIVER, PX_PER_TILE, SUB_PER_PX, hasStructureDef, hasUnitDef, structureDef, unitDef } from '@fallpoint/shared';
import { BARRIER_BEAM, barrierBeamFrame } from '@fallpoint/shared/art/index';
import { BAYER4, P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { PLACE_BLOCKED, PLACE_NO_GRID, SF } from '@fallpoint/shared/net/index';
import type { Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { rowsToCome } from '../game/aim';
import { fencePreview } from '../game/barriers';
import { cutOff, isDriverDef, shownDriverLines } from '../game/drivers';
import { LOW_BATTERY, abilityTiles, buildRadius, factionOf, liveWire, nodeTiles, powerFields, showsFields } from '../game/fields';
import { holds } from '../game/orders';
import { reachOf } from '../game/placement';
import { MARKER_TTL_MS } from '../game/state';
import { drawGhosts } from './aim';
import { healthColor, healthFill } from './anim';
import { beamClock, beamPieces } from './barriers';
import { drawRing, type Mark, type RenderCtx } from './context';
import { PLAN_COVERAGE } from './entities';
import { UnionCache, lineRuns, reachOutline } from './shapes';
import { SpriteLayer } from './sprites';
import { tileHash } from './tiles';

// ------------------------------------------------------------------------------------------ pure helpers
/**
 * Outline runs of a tile bitset (Build Area): `[x, y, len, vertical]` quadruples in world px. Each run lies on the
 * inside edge pixels of the area (so the line never covers ground outside it); horizontal runs are merged along
 * rows, vertical runs along columns. With `of`: of the tiles that hold this value.
 */
export function buildAreaEdges(area: ArrayLike<number>, W: number, H: number, of = 0): Int32Array {
  const out: number[] = [];
  const inside = (tx: number, ty: number) => tx >= 0 && ty >= 0 && tx < W && ty < H && (of ? area[ty * W + tx] === of : area[ty * W + tx] !== 0);
  for (let y = 0; y <= H; y++) {
    let start = -1;
    let ry = 0;
    for (let tx = 0; tx <= W; tx++) {
      let py = -1;
      if (tx < W) {
        const a = inside(tx, y - 1);
        if (a !== inside(tx, y)) py = a ? y * PX_PER_TILE - 1 : y * PX_PER_TILE;
      }
      if (start >= 0 && py !== ry) {
        out.push(start * PX_PER_TILE, ry, (tx - start) * PX_PER_TILE, 0);
        start = -1;
      }
      if (py >= 0 && start < 0) {
        start = tx;
        ry = py;
      }
    }
  }
  for (let x = 0; x <= W; x++) {
    let start = -1;
    let rx = 0;
    for (let ty = 0; ty <= H; ty++) {
      let px = -1;
      if (ty < H) {
        const a = inside(x - 1, ty);
        if (a !== inside(x, ty)) px = a ? x * PX_PER_TILE - 1 : x * PX_PER_TILE;
      }
      if (start >= 0 && px !== rx) {
        out.push(rx, start * PX_PER_TILE, (ty - start) * PX_PER_TILE, 1);
        start = -1;
      }
      if (px >= 0 && start < 0) {
        start = ty;
        rx = px;
      }
    }
  }
  return Int32Array.from(out);
}

/** Bracket corner length for a box size (px): 3, or 2 for tiny boxes. */
export function bracketLen(w: number, h: number): number {
  return Math.min(w, h) < 8 ? 2 : 3;
}

/** Selection bracket color by relation (selected / hovered-only). */
export function bracketColor(relation: string, selected: boolean): number {
  switch (relation) {
    case 'own':
      return selected ? P.white : P.mist;
    case 'ally':
      return selected ? P.sky : P.blue;
    case 'enemy':
      return selected ? P.brightRed : P.red;
    default:
      return selected ? P.yellow : P.amber;
  }
}

/** An empty battery blinks: so long in red, as long in ink (ms). */
const BLINK_MS = 400;

/** Lights on the edge of a power field are this far apart (px). */
const FIELD_LIGHT = 24;

const unitRanges = new Map<string, { max: number; min: number }>();

/** Longest and shortest-minimum weapon range of a unit or structure def, world px (0 = none). */
export function weaponRangePx(def: string, structure: boolean): { max: number; min: number } {
  const k = (structure ? 's:' : 'u:') + def;
  let r = unitRanges.get(k);
  if (!r) {
    r = { max: 0, min: 0 };
    if (structure) {
      if (hasStructureDef(def)) {
        const t = structureDef(def).turret;
        if (t) {
          r.max = Math.round(t.range * PX_PER_TILE);
          r.min = Math.round((t.minRange ?? 0) * PX_PER_TILE);
        }
      }
    } else if (hasUnitDef(def)) {
      for (const w of unitDef(def).weapons) {
        r.max = Math.max(r.max, Math.round(w.range * PX_PER_TILE));
        if (w.minRange) r.min = Math.max(r.min, Math.round(w.minRange * PX_PER_TILE));
      }
    }
    unitRanges.set(k, r);
  }
  return r;
}

/** 16×16 footprint tile frame for the placement preview: 1-px border plus a sparse Bayer dot fill. */
function tileFrameImage(color: number): { w: number; h: number; px: Uint8Array } {
  const px = new Uint8Array(256).fill(TRANSPARENT);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const border = x === 0 || y === 0 || x === 15 || y === 15;
      if (border || BAYER4[(y & 3) * 4 + (x & 3)] < 2) px[y * 16 + x] = color;
    }
  }
  return { w: 16, h: 16, px };
}

/** 16×16 diagonal hatch for Severed ground (§9.1 "hatched on the map"). */
function hatchImage(color: number): { w: number; h: number; px: Uint8Array } {
  const px = new Uint8Array(256).fill(TRANSPARENT);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if ((x + y) % 4 === 0) px[y * 16 + x] = color;
  return { w: 16, h: 16, px };
}

/** A live wire has one arc for so many px of its length (none within `ARC_END` px of its ends), and they jump this often (ms). */
const ARC_EVERY = 36;
const ARC_END = 4;
const ARC_MS = 90;
const ARC_CALM_MS = 600;

/**
 * The arcs that jump along a live wire from (x0, y0) to (x1, y1), as pieces of jagged lines 1 or 2 px beside it: each lies in its own
 * stretch of the wire, anywhere there, and with every `slot` it is another one. `k` tells the arcs apart.
 */
export function wireArcs(x0: number, y0: number, x1: number, y1: number, slot: number, piece: (x0: number, y0: number, x1: number, y1: number, k: number) => void): void {
  const len = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
  const n = Math.round(len / ARC_EVERY) || 1;
  const stretch = (len - 2 * ARC_END) / n;
  const [ux, uy] = [(x1 - x0) / len, (y1 - y0) / len];
  for (let k = 0; k < n; k++) {
    const h = tileHash(k, slot, Math.round(x0 * 3 + y1));
    const size = Math.min(stretch, 6 + 3 * (h % 4)); // 2 to 5 zigzags of 3 px
    if (size < 6) continue;
    const from = ARC_END + k * stretch + (((h >>> 4) & 255) / 256) * (stretch - size);
    let [px, py] = [x0 + ux * from, y0 + uy * from];
    for (let i = 1; i * 3 <= size; i++) {
      const last = (i + 1) * 3 > size;
      const off = last ? 0 : ((i + (h >>> 12)) & 1 ? 1 : -1) * (1 + ((h >>> (12 + i)) & 1));
      const [qx, qy] = [x0 + ux * (from + i * 3) - uy * off, y0 + uy * (from + i * 3) + ux * off];
      piece(px, py, qx, qy, k);
      [px, py] = [qx, qy];
    }
  }
}

const MARKER_ATTACK = new Set(['attack', 'attack_move']);

export class OverlayLayer {
  readonly layer = new SpriteLayer();
  /** Placement tile frames: [OK white, BLOCKED red, NO_GRID yellow]. */
  private readonly tileFrames: Texture[];
  private readonly hatch: Texture;
  private edges: Int32Array = new Int32Array(0);
  private edgeVersion = -1;
  private edgeInfo: unknown = null;
  private readonly fieldEdge = new UnionCache();
  private ctx: RenderCtx | null = null;
  private runColor = 0;
  private readonly run = (x: number, y: number, len: number): void => {
    this.layer.tex(this.ctx!.swatch.get(this.runColor), x, y, len, 1);
  };

  constructor() {
    this.tileFrames = [P.white, P.brightRed, P.yellow].map((c) => indexedTexture(tileFrameImage(c)));
    this.hatch = indexedTexture(hatchImage(P.brightRed));
  }

  get count(): number {
    return this.layer.count;
  }

  // ---------------------------------------------------------------------------------------- primitives
  private rect(x: number, y: number, w: number, h: number, color: number): void {
    if (w <= 0 || h <= 0) return;
    this.layer.tex(this.ctx!.swatch.get(color), Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  private outline(x: number, y: number, w: number, h: number, color: number): void {
    this.rect(x, y, w, 1, color);
    this.rect(x, y + h - 1, w, 1, color);
    this.rect(x, y + 1, 1, h - 2, color);
    this.rect(x + w - 1, y + 1, 1, h - 2, color);
  }

  private line(x0: number, y0: number, x1: number, y1: number, color: number, dash = 0, phase = 0): void {
    this.runColor = color;
    lineRuns(x0, y0, x1, y1, this.run, dash, phase);
  }

  private dashedOutline(x: number, y: number, w: number, h: number, color: number, phase: number): void {
    this.line(x, y, x + w - 1, y, color, 2, phase);
    this.line(x + w - 1, y, x + w - 1, y + h - 1, color, 2, phase);
    this.line(x + w - 1, y + h - 1, x, y + h - 1, color, 2, phase);
    this.line(x, y + h - 1, x, y, color, 2, phase);
  }

  /** Circle outline (dotted = every other pixel). */
  private ring(cx: number, cy: number, r: number, color: number, dotted: boolean): void {
    drawRing(this.ctx!, this.layer, cx, cy, r, color, dotted, this.ctx!.cull);
  }

  /** What a turret reaches (dotted): everything within r px of its footprint's edge (D-COMBAT-13). */
  private reach(x: number, y: number, w: number, h: number, r: number, color: number): void {
    const ctx = this.ctx!;
    const c = ctx.cull;
    if (r <= 0 || x + w + r < c.x0 || x - r > c.x1 || y + h + r < c.y0 || y - r > c.y1) return;
    const o = reachOutline(w, h, r);
    const t = ctx.swatch.get(color);
    for (let k = 0; k < o.length; k += 4) {
      const px = x + o[k];
      const py = y + o[k + 1];
      if (px >= c.x0 && px <= c.x1 && py >= c.y0 && py <= c.y1) this.layer.tex(t, px, py);
    }
  }

  private brackets(m: Mark, color: number): void {
    const x0 = Math.round(m.x0) - 1;
    const y0 = Math.round(m.y0) - 1;
    const x1 = Math.round(m.x1);
    const y1 = Math.round(m.y1);
    const L = bracketLen(x1 - x0, y1 - y0);
    this.rect(x0, y0, L, 1, color);
    this.rect(x0, y0, 1, L, color);
    this.rect(x1 - L + 1, y0, L, 1, color);
    this.rect(x1, y0, 1, L, color);
    this.rect(x0, y1, L, 1, color);
    this.rect(x0, y1 - L + 1, 1, L, color);
    this.rect(x1 - L + 1, y1, L, 1, color);
    this.rect(x1, y1 - L + 1, 1, L, color);
  }

  /** 1-px bar (with a 1-px ink frame) centred above the mark: fill `fill` of `w` px in `color`. */
  private bar(m: Mark, w: number, fill: number, color: number): void {
    const x = Math.round(m.cx - w / 2);
    const y = Math.round(m.y0) - 4;
    this.rect(x - 1, y, w + 2, 3, P.ink);
    this.rect(x, y + 1, fill, 1, color);
  }

  /** A battery on top of the bar (sharing its frame), `left` % full: amber when that isn't much; an empty one blinks. */
  private battery(m: Mark, w: number, left: number): void {
    const x = Math.round(m.cx - w / 2);
    const y = Math.round(m.y0) - 6;
    const on = this.ctx!.st.settings.reduceFlashing || Math.floor(this.ctx!.now / BLINK_MS) % 2 === 0;
    const frame = left === 0 && on ? P.brightRed : P.ink;
    this.rect(x - 1, y, w + 2, 3, frame);
    this.rect(x + w + 1, y + 1, 1, 1, frame);
    if (left === 0) this.rect(x, y + 1, w, 1, P.ink);
    this.rect(x, y + 1, healthFill(left, 100, w), 1, left > LOW_BATTERY ? P.sky : P.amber);
  }

  /** A row of pips on top of the bars (sharing the upper one's frame), `used` of them filled. */
  private pips(m: Mark, used: number, cap: number, up: number): void {
    const w = cap * 3 + 1;
    const x = Math.round(m.cx - w / 2);
    const y = Math.round(m.y0) - 7 - up;
    this.rect(x, y, w, 4, P.ink);
    for (let i = 0; i < cap; i++) this.rect(x + 1 + i * 3, y + 1, 2, 2, i < used ? P.white : P.slate);
  }

  // ---------------------------------------------------------------------------------------- passes
  /** Draw every overlay for this frame (world px; the overlay root is offset by the view origin). */
  draw(ctx: RenderCtx): void {
    this.ctx = ctx;
    const layer = this.layer;
    layer.begin();
    if (ctx.client.view && ctx.client.info) {
      const st = ctx.st;
      const showArea = st.overlays.grid || st.placement !== null;
      if (showArea) this.drawBuildArea(ctx, st.overlays.grid);
      if (showsFields(ctx.client, st)) this.drawFields(ctx);
      this.drawLinks(ctx);
      this.drawDrivers(ctx);
      this.drawPlans(ctx);
      this.drawRows(ctx);
      this.drawPlacement(ctx);
      this.drawRanges(ctx);
      this.drawRally(ctx);
      this.drawSelection(ctx);
      this.drawMarkers(ctx);
    }
    layer.end();
  }

  private drawBuildArea(ctx: RenderCtx, full: boolean): void {
    const { client, cull, now, st } = ctx;
    const info = client.info!;
    const W = info.mapW;
    const H = info.mapH;
    const tx0 = Math.max(0, Math.floor(cull.x0 / PX_PER_TILE));
    const ty0 = Math.max(0, Math.floor(cull.y0 / PX_PER_TILE));
    const tx1 = Math.min(W - 1, Math.floor(cull.x1 / PX_PER_TILE));
    const ty1 = Math.min(H - 1, Math.floor(cull.y1 / PX_PER_TILE));
    // Severed ground (hatched).
    const sev = client.severed;
    if (sev) for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) if (sev[ty * W + tx]) this.layer.tex(this.hatch, tx * PX_PER_TILE, ty * PX_PER_TILE);
    // Build Area edge (recomputed when the bitset changes).
    const area = client.buildable;
    if (area) {
      if (client.buildableVersion !== this.edgeVersion || this.edgeInfo !== info) {
        this.edgeVersion = client.buildableVersion;
        this.edgeInfo = info;
        this.edges = buildAreaEdges(area, W, H);
      }
      const e = this.edges;
      for (let i = 0; i < e.length; i += 4) {
        const x = e[i];
        const y = e[i + 1];
        const len = e[i + 2];
        if (e[i + 3]) {
          if (x < cull.x0 || x > cull.x1 || y + len < cull.y0 || y > cull.y1) continue;
          this.rect(x, y, 1, len, P.white);
        } else {
          if (y < cull.y0 || y > cull.y1 || x + len < cull.x0 || x > cull.x1) continue;
          this.rect(x, y, len, 1, P.white);
        }
      }
    }
    // Core and Core Tower build rings; with O also node coverage and Grid status blinking.
    const view = client.view!;
    const blink = st.settings.reduceFlashing || Math.floor(now / 400) % 2 === 0;
    const me = client.me;
    for (const s of view.structures) {
      if (s.owner !== me || !hasStructureDef(s.def)) continue;
      const d = structureDef(s.def);
      const cx = (s.tx + s.w / 2) * PX_PER_TILE;
      const cy = (s.ty + s.h / 2) * PX_PER_TILE;
      if (s.id === view.you.coreId) this.ring(cx, cy, buildRadius(client) * PX_PER_TILE, P.aqua, true);
      else if (d.buildArea && s.state === 'active') this.ring(cx, cy, buildRadius(client, d) * PX_PER_TILE, (s.flags & SF.SEVERED) !== 0 ? P.brightRed : P.aqua, true);
      if (!full) continue;
      // (Around live ones goes the edge of the field: drawFields.)
      if (d.node && s.state === 'active' && !(s.flags & SF.LIVE)) this.ring(cx, cy, nodeTiles(factionOf(client, me), d) * PX_PER_TILE, P.sky, true);
      if (!blink || s.state === 'plan') continue;
      const x = s.tx * PX_PER_TILE;
      const y = s.ty * PX_PER_TILE;
      if ((s.flags & SF.LOW_POWER) !== 0 && (d.powerUse ?? 0) > 0) this.outline(x, y, s.w * PX_PER_TILE, s.h * PX_PER_TILE, P.brightRed);
      else if (cutOff(s)) this.outline(x, y, s.w * PX_PER_TILE, s.h * PX_PER_TILE, P.amber);
    }
  }

  /** The edge of the power fields your side's machines run in (§15.5), with little lights that run along it. */
  private drawFields(ctx: RenderCtx): void {
    const { cull: c, client, now, swatch } = ctx;
    const o = this.fieldEdge.get(powerFields(client).map((f) => ({ x: Math.round(f.x), y: Math.round(f.y), r: Math.round(f.r) })));
    const [line, light] = [swatch.get(P.sky), swatch.get(P.foam)];
    const run = FIELD_LIGHT - (Math.floor(now / 50) % FIELD_LIGHT);
    for (let k = 0; k < o.length; k += 2) {
      const x = o[k];
      const y = o[k + 1];
      if (x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1) this.layer.tex((k / 2 + run) % FIELD_LIGHT < 3 ? light : line, x, y);
    }
  }

  private drawLinks(ctx: RenderCtx): void {
    const { client, now } = ctx;
    const view = client.view!;
    const core = client.core();
    const coreX = core ? (core.tx + core.w / 2) * PX_PER_TILE : 0;
    const coreY = core ? (core.ty + core.h / 2) * PX_PER_TILE : 0;
    const me = client.me;
    const offset = Math.floor(now / 90) % 6;
    const slot = Math.floor(now / (ctx.st.settings.reduceFlashing ? ARC_CALM_MS : ARC_MS));
    const arc = (x0: number, y0: number, x1: number, y1: number, k: number) => this.line(x0, y0, x1, y1, (k + slot) & 1 ? P.white : P.foam);
    for (const s of view.structures) {
      if (!s.links.length || s.state === 'packed') continue; // a Core in flight has left its links behind
      const ax = (s.tx + s.w / 2) * PX_PER_TILE;
      const ay = (s.ty + s.h / 2) * PX_PER_TILE;
      for (const id of s.links) {
        const t = client.structures.get(id);
        if (!t || t.state === 'packed') continue;
        if (t.links.includes(s.id) && t.id < s.id) continue; // each pair once
        const bx = (t.tx + t.w / 2) * PX_PER_TILE;
        const by = (t.ty + t.h / 2) * PX_PER_TILE;
        if (!ctxSegmentVisible(ctx, ax, ay, bx, by)) continue;
        this.line(ax, ay, bx, by, ctx.ramp(s.owner).indices[3]);
        if (liveWire(s, t)) wireArcs(ax, ay, bx, by, slot, arc);
        // Flow pixels on your Main Grid, toward the end nearer your Core.
        if (!core || s.owner !== me || ((s.flags | t.flags) & SF.ISOLATED) !== 0) continue;
        const towardB = (bx - coreX) ** 2 + (by - coreY) ** 2 < (ax - coreX) ** 2 + (ay - coreY) ** 2;
        const x0 = towardB ? ax : bx;
        const y0 = towardB ? ay : by;
        const dx = (towardB ? bx : ax) - x0;
        const dy = (towardB ? by : ay) - y0;
        const len = Math.max(Math.abs(dx), Math.abs(dy));
        for (let k = offset + 3; k < len - 2; k += 6) {
          const c = ((k - offset) / 6) % 2 === 0 ? P.white : P.foam;
          this.rect(x0 + Math.round((dx * k) / len), y0 + Math.round((dy * k) / len), 1, 1, c);
        }
      }
    }
  }

  /** Where your Mass Drivers fire; from a lone new one, how far it reaches towards your Core. */
  private drawDrivers(ctx: RenderCtx): void {
    const run = -Math.floor(ctx.now / 60);
    for (const l of shownDriverLines(ctx.client, ctx.st)) {
      if (!ctxSegmentVisible(ctx, l.x0, l.y0, l.x1, l.y1)) continue;
      const fresh = l.ids.some((id) => id < 0);
      if (l.link) this.line(l.x0, l.y0, l.x1, l.y1, fresh ? P.foam : ctx.ramp(ctx.client.me).indices[3], 4, run);
      else this.line(l.x0, l.y0, l.x1, l.y1, P.mist, 2);
    }
  }

  private drawPlans(ctx: RenderCtx): void {
    const { client, now } = ctx;
    const phase = Math.floor(now / 120);
    for (const s of client.view!.structures) {
      if (s.state !== 'plan' || client.relation(s.owner) !== 'own') continue;
      const x = s.tx * PX_PER_TILE;
      const y = s.ty * PX_PER_TILE;
      if (!ctxSegmentVisible(ctx, x, y, x + s.w * PX_PER_TILE, y + s.h * PX_PER_TILE)) continue;
      this.dashedOutline(x, y, s.w * PX_PER_TILE, s.h * PX_PER_TILE, ctx.ramp(s.owner).indices[3], phase);
    }
  }

  /** What your units are on their way to put up looks like a plan. */
  private drawRows(ctx: RenderCtx): void {
    const rows = rowsToCome(ctx.client);
    drawGhosts(ctx, this.layer, rows);
    for (const q of rows) this.dashedOutline(q.tx * PX_PER_TILE, q.ty * PX_PER_TILE, q.w * PX_PER_TILE, q.h * PX_PER_TILE, ctx.ramp(ctx.client.me).indices[3], Math.floor(ctx.now / 120));
  }

  private drawPlacement(ctx: RenderCtx): void {
    const { st, art, dither, client, now } = ctx;
    const pl = st.placement;
    if (!pl) return;
    const ramp = ctx.ramp(client.me);
    // Pending phone plans (§17.4): dithered ghosts with a dashed outline until confirmed.
    for (const g of pl.ghosts) {
      if (!hasStructureDef(g.def)) continue;
      const size = structureDef(g.def).size;
      const odd = (g.rot & 1) === 1;
      const w = (odd ? size[1] : size[0]) * PX_PER_TILE;
      const h = (odd ? size[0] : size[1]) * PX_PER_TILE;
      const a = art.struct(g.def);
      const f = a ? dither.frame(a.keys[g.rot & 3], 'idle', 0, 0, ramp, 8) : null;
      if (f) this.layer.frame(f, g.tx * PX_PER_TILE, g.ty * PX_PER_TILE);
      this.dashedOutline(g.tx * PX_PER_TILE, g.ty * PX_PER_TILE, w, h, P.foam, Math.floor(now / 120));
    }
    const n = pl.linePreview.length;
    for (let i = 0; i < Math.max(1, n); i++) {
      const pv = n ? pl.linePreview[i] : pl.preview;
      if (!pv) continue;
      const x = pv.tx * PX_PER_TILE;
      const y = pv.ty * PX_PER_TILE;
      const a = art.struct(pv.def);
      const f = a ? dither.frame(a.keys[pv.rot & 3], 'idle', 0, 0, ramp, PLAN_COVERAGE) : null;
      if (f) this.layer.frame(f, x, y);
      for (let j = 0; j < pv.h; j++) {
        for (let k = 0; k < pv.w; k++) {
          const t = pv.tiles[j * pv.w + k];
          this.layer.tex(this.tileFrames[t === PLACE_BLOCKED ? 1 : t === PLACE_NO_GRID ? 2 : 0], x + k * PX_PER_TILE, y + j * PX_PER_TILE);
        }
      }
    }
    const far = reachOf(pl);
    if (far && hasStructureDef(far.def)) {
      const d = structureDef(far.def);
      const [x, y, w, h] = [far.tx * PX_PER_TILE, far.ty * PX_PER_TILE, far.w * PX_PER_TILE, far.h * PX_PER_TILE];
      if (d.turret) this.reach(x, y, w, h, d.turret.range * PX_PER_TILE, P.mist);
      const around = (tiles: number, color: number) => this.ring(x + w / 2, y + h / 2, tiles * PX_PER_TILE, color, true); // (0: nothing)
      around(buildRadius(client, d), P.aquaLight);
      around(nodeTiles(factionOf(client, client.me), d), P.sky);
      around(isDriverDef(far.def) ? MASS_DRIVER.range : 0, P.mist);
      around(d.shield?.radius ?? 0, P.skyLight);
      around(abilityTiles(far.def), P.mist);
    }
    // Energy Barrier emitters: the beams they would hold, or how far from a lone one a second may stand (§10.1).
    for (const l of fencePreview(client, pl)) {
      if (l.link) {
        beamPieces(l.x0, l.y0, l.x1, l.y1, (x, y, _sort, at) => {
          const f = dither.frame(BARRIER_BEAM, l.x0 === l.x1 ? 'v' : 'h', 0, barrierBeamFrame(at, beamClock(now)), ramp, PLAN_COVERAGE);
          if (f) this.layer.frame(f, x, y);
        });
        continue;
      }
      this.line(l.x0, l.y0, l.x1, l.y1, P.mist, 2);
    }
  }

  private drawRanges(ctx: RenderCtx): void {
    const { st, marks, client } = ctx;
    const all = st.overlays.ranges;
    const hover = st.hover.entityId;
    for (let i = 0; i < marks.n; i++) {
      const m = marks.items[i];
      const far = client.relation(m.owner) === 'enemy' ? P.brightRed : P.mist;
      // Where a Discharge would reach (§15.5): for the bank that is selected, too, as phones have nothing to point with.
      if (m.structure && (m.id === hover || st.selection.has(m.id)) && client.structures.get(m.id)?.state === 'active') this.ring(m.cx, m.cy, abilityTiles(m.def) * PX_PER_TILE, far, true);
      // How close its comrades have to be to an Arclight to make it stronger (D-FAC-43).
      const fed = !m.structure && (m.id === hover || (st.selection.size === 1 && st.selection.has(m.id))) && far === P.mist && hasUnitDef(m.def) ? unitDef(m.def).fedBy : undefined;
      if (fed) this.ring(m.cx, m.cy, fed.radius * PX_PER_TILE, P.foam, true);
      if (!(all && st.selection.has(m.id)) && m.id !== hover) continue;
      // What a shield would cover: while it is up its bubble shows that (shield.ts).
      const shield = m.structure && hasStructureDef(m.def) ? structureDef(m.def).shield : undefined;
      if (shield && !((client.structures.get(m.id)?.flags ?? 0) & SF.SHIELD)) this.ring(m.cx, m.cy, shield.radius * PX_PER_TILE, P.skyLight, true);
      const r = weaponRangePx(m.def, m.structure);
      if (!r.max) continue;
      const near = far === P.brightRed ? P.red : P.steel;
      if (m.structure) {
        // (y0 is the top of the picture; the footprint is as far above its centre as y1 is below.)
        const w = m.x1 - m.x0;
        const h = 2 * (m.y1 - m.cy);
        this.reach(m.x0, m.y1 - h, w, h, r.max, far);
        this.reach(m.x0, m.y1 - h, w, h, r.min, near);
        continue;
      }
      this.ring(m.cx, m.cy, r.max, far, true);
      if (r.min) this.ring(m.cx, m.cy, r.min, near, true);
    }
  }

  private drawRally(ctx: RenderCtx): void {
    const { st, client, frames, now } = ctx;
    if (!st.selection.size) return;
    const me = client.me;
    const flag = frames.get('icon8/rally', 'idle', 0, 0, null);
    const phase = -Math.floor(now / 120);
    for (const id of st.selection) {
      const s = client.structures.get(id);
      // Only producers (barracks, factories, ...) have a meaningful rally point.
      if (!s || s.owner !== me || (!s.rallyX && !s.rallyY) || !hasStructureDef(s.def) || !structureDef(s.def).produces?.length) continue;
      const rx = Math.round(s.rallyX / SUB_PER_PX);
      const ry = Math.round(s.rallyY / SUB_PER_PX);
      const cx = (s.tx + s.w / 2) * PX_PER_TILE;
      const cy = (s.ty + s.h / 2) * PX_PER_TILE;
      if (ctxSegmentVisible(ctx, cx, cy, rx, ry)) this.line(cx, cy, rx, ry, P.leaf, 2, phase);
      // The flag's pole (column 1, bottom row 7) stands on the rally point.
      if (flag) this.layer.frame(flag, rx - 1, ry - 7);
    }
  }

  private drawSelection(ctx: RenderCtx): void {
    const { st, marks, client } = ctx;
    const hover = st.hover.entityId;
    for (let i = 0; i < marks.n; i++) {
      const m = marks.items[i];
      const sel = st.selection.has(m.id);
      const hov = m.id === hover;
      if (sel || hov) this.brackets(m, bracketColor(client.relation(m.owner), sel));
      // Health only when selected / hovered / damaged (§19.3); construction shows its progress.
      let building = -1;
      if (m.structure) {
        const s = client.structures.get(m.id);
        if (!s || s.state === 'plan') continue;
        if (s.state === 'building' || s.state === 'selling') building = s.progress;
      }
      if (building >= 0) {
        const w = Math.max(6, Math.min(48, m.x1 - m.x0 - 4));
        this.bar(m, w, Math.max(0, Math.min(w, Math.round((building / 1000) * w))), P.sky);
        continue;
      }
      const w = m.structure ? Math.max(6, Math.min(48, m.x1 - m.x0 - 4)) : Math.max(6, Math.min(16, m.x1 - m.x0));
      const charge = m.structure ? -1 : (client.units.get(m.id)?.charge ?? -1);
      const battery = charge >= 0 && (sel || hov || charge <= LOW_BATTERY);
      if (sel || hov || (m.hp > 0 && m.hp < m.maxHp)) {
        const men = sel || hov ? holds(client, m.id) : null;
        if (men) this.pips(m, men.used, men.cap, battery ? 2 : 0);
        this.bar(m, w, healthFill(m.hp, m.maxHp, w), healthColor(m.hp, m.maxHp));
      }
      if (battery) this.battery(m, w, charge);
    }
  }

  private drawMarkers(ctx: RenderCtx): void {
    const { st, frames, now } = ctx;
    for (const mk of st.markers) {
      const age = now - mk.time;
      if (age < 0 || age > MARKER_TTL_MS) continue;
      if (mk.kind === 'ping') {
        const r = 3 + Math.floor((age / MARKER_TTL_MS) * 12);
        this.ring(mk.x, mk.y, r, P.yellow, false);
        continue;
      }
      const key = MARKER_ATTACK.has(mk.kind) ? 'fx/attack_marker' : 'fx/move_marker';
      const f = frames.get(key, 'play', 0, Math.floor((age * 12) / 1000), null);
      if (f) this.layer.frame(f, mk.x, mk.y);
    }
    // Locator pings, beacons, Battle Smoke and revealed Cores: brmarks.ts.
    // Box select (world px).
    const b = st.dragBox;
    if (b) {
      const x0 = Math.round(Math.min(b.x0, b.x1));
      const y0 = Math.round(Math.min(b.y0, b.y1));
      const x1 = Math.round(Math.max(b.x0, b.x1));
      const y1 = Math.round(Math.max(b.y0, b.y1));
      if (x1 > x0 && y1 > y0) this.outline(x0, y0, x1 - x0 + 1, y1 - y0 + 1, P.white);
    }
  }

  destroy(): void {
    this.layer.destroy();
    for (const t of this.tileFrames) t.destroy(true);
    this.hatch.destroy(true);
    this.ctx = null;
  }
}

/** Does the bounding box of a segment touch the culling rect? */
function ctxSegmentVisible(ctx: RenderCtx, x0: number, y0: number, x1: number, y1: number): boolean {
  const c = ctx.cull;
  return Math.max(x0, x1) >= c.x0 && Math.min(x0, x1) <= c.x1 && Math.max(y0, y1) >= c.y0 && Math.min(y0, y1) <= c.y1;
}
