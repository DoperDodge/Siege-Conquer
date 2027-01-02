// Radar / minimap (§18.3 desktop sidebar, §17.4 phone minimap + full map).
//
// The map image is one texel per HUD px, each showing the tile under its middle; small maps get m×m px per
// tile (see radarGeom; §19.1 rule 5). Pixels are written on the CPU straight from palette LUTs, so the
// radar is on-palette by construction:
//  - base layer (terrain/ore colours, fog: explored = FOG_LUT darkening, shroud = ink; whose ground is whose, §13.1:
//    tinted, with an outline a pixel thick) rebuilt when the fog, the terrain or the territory changes (throttled);
//  - composite (base + structures, last-known ghosts (dithered), unit blips, commander, caches, the zones of an Afterlife
//    Vote, Locator pings, your Relaunch's landing spot, alert/ping flashes) rebuilt at ~6 Hz and uploaded as one texture;
//  - camera rectangle as four 1-px solids (moves every frame for free).
// §18.3: the radar needs a powered Comms Array; without one (or when its Grid is under 100%) it shows
// palette-cycled static noise; when it comes online a short scanline boot-up plays.
import { CORE_SIZE, PX_PER_TILE, ORE_COLOR, SUB_PER_PX, TERRAIN, structureRole } from '@fallpoint/shared';
import { FOG_LUT, P, PALETTE_RGBA32, type RampDef } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD, SF, UF, sideOf, type StructureView } from '@fallpoint/shared/net/index';
import { BufferImageSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { rampOf } from '../assets/art';
import { ZONE_GLYPHS, cacheInbound, coreReveal, pingBright, pingIsThreat, surgeStage, zoneColor } from '../game/br';
import { pixelFrame, screenFrame } from '../game/camera';
import type { GameClient } from '../game/client';
import { lookOnly, mapStill } from '../game/state';
import { landingSpotOf } from '../game/status';
import { territoryOf, type Territory } from '../game/territory';
import { claimed, type Claims } from '../render/territory';
import { veilRing } from '../render/veil';
import { STYLE, OutlineBox, drawPanel, type PanelStyle } from './panel';
import { Region, Z_BUTTON, type HudPointerEvent, type RegionSet, type TooltipSpec } from './regions';
import { radarGeom, radarToWorld, worldToRadar, type RadarGeom } from './model';
import type { Rect } from './layout';

const BASE_MIN_MS = 250;
const COMPOSITE_MS = 160;
const BOOT_MS = 900;

/** True when the viewer owns an active Comms Array whose Grid is fully powered (§18.3, §8.7). */
export function radarOnline(structures: readonly StructureView[], me: number): boolean {
  for (let i = 0; i < structures.length; i++) {
    const s = structures[i];
    if (s.owner !== me || s.state !== 'active') continue;
    if (s.flags & (SF.OFF | SF.LOW_POWER)) continue;
    if (structureRole(s.def) === 'comms_array') return true;
  }
  return false;
}

export interface RadarHandlers {
  /** World px under the pointer for each gesture phase. */
  press?(wx: number, wy: number, e: HudPointerEvent): void;
  drag?(wx: number, wy: number, e: HudPointerEvent): void;
  tap?(wx: number, wy: number, e: HudPointerEvent): void;
  longPress?(wx: number, wy: number, e: HudPointerEvent): void;
}

export class Radar {
  readonly view = new Container();
  readonly region: Region;
  private readonly bg = new Graphics();
  private readonly sprite = new Sprite();
  private readonly cam = new OutlineBox(P.white);
  private source: BufferImageSource | null = null;
  private tex: Texture | null = null;
  private buf8: Uint8Array = new Uint8Array(0);
  private buf32: Uint32Array = new Uint32Array(0);
  private base32: Uint32Array = new Uint32Array(0);
  private geom: RadarGeom = radarGeom(1, 1, 1, 1);
  private box: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private mapW = 0;
  private mapH = 0;
  private baseFog = -1;
  private baseTerrain = -1;
  private baseLand = -1;
  private baseAt = -1e9;
  private compAt = -1e9;
  private wasOnline = false;
  private bootStart = -1e9;
  private seed = 0x9e3779b9;
  /** Force-online for spectators / tests. */
  forceOnline = false;
  online = false;

  constructor(
    private readonly client: GameClient,
    regions: RegionSet,
    name: string,
    handlers: RadarHandlers,
  ) {
    this.view.eventMode = 'none';
    this.view.addChild(this.bg, this.sprite, ...this.cam.sides);
    const world = (e: HudPointerEvent) => this.toWorld(e.hx, e.hy);
    this.region = regions.add(
      new Region(name, {
        press: (e) => {
          const w = world(e);
          if (w) handlers.press?.(w.x, w.y, e);
        },
        drag: (e) => {
          const w = world(e);
          if (w) handlers.drag?.(w.x, w.y, e);
        },
        tap: (e) => {
          const w = world(e);
          if (w) handlers.tap?.(w.x, w.y, e);
        },
        longPress: (e) => {
          const w = world(e);
          if (w) handlers.longPress?.(w.x, w.y, e);
        },
        tooltip: (): TooltipSpec => ({ title: this.online ? 'RADAR' : 'RADAR OFFLINE', lines: [{ text: !this.online ? 'Needs a powered Comms Array.' : lookOnly(client.state) ? 'Click: move camera.' : 'Click: move camera. Alt+click: ping.' }] }),
      }),
    );
    this.region.z = Z_BUTTON;
  }

  /** Place the radar in a box (HUD px). Rebuilds the texture when the geometry changes. */
  layout(box: Rect, style: PanelStyle = STYLE.inset): void {
    this.box = { ...box };
    this.view.position.set(box.x, box.y);
    this.bg.clear();
    drawPanel(this.bg, 0, 0, box.w, box.h, style);
    this.region.setRect(box, this.view.visible);
    this.mapW = 0; // force geometry rebuild on the next update
  }

  setVisible(v: boolean): void {
    this.view.visible = v;
    this.region.active = v && this.box.w > 0;
  }

  private ensureGeometry(): boolean {
    const info = this.client.info;
    if (!info) return false;
    if (info.mapW === this.mapW && info.mapH === this.mapH && this.tex) return true;
    this.mapW = info.mapW;
    this.mapH = info.mapH;
    // 2 px inset border on each side.
    const g = radarGeom(info.mapW, info.mapH, this.box.w - 4, this.box.h - 4);
    g.ox += 2;
    g.oy += 2;
    this.geom = g;
    const n = g.tw * g.th;
    this.buf8 = new Uint8Array(n * 4);
    this.buf32 = new Uint32Array(this.buf8.buffer);
    this.base32 = new Uint32Array(n);
    this.tex?.destroy(true);
    this.source = new BufferImageSource({ resource: this.buf8, width: g.tw, height: g.th, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' });
    this.tex = new Texture({ source: this.source });
    this.sprite.texture = this.tex;
    this.sprite.scale.set(g.m);
    this.sprite.position.set(g.ox, g.oy);
    this.baseFog = -1;
    this.baseTerrain = -1;
    this.compAt = -1e9;
    return true;
  }

  private toWorld(hx: number, hy: number): { x: number; y: number } | null {
    if (!this.client.info) return null;
    return radarToWorld(this.geom, hx - this.box.x, hy - this.box.y, this.mapW, this.mapH);
  }

  update(now: number): void {
    if (!this.view.visible) return;
    const c = this.client;
    if (!c.ready || !c.view || !this.ensureGeometry()) return;
    const online = this.forceOnline || radarOnline(c.view.structures, c.me);
    if (online && !this.wasOnline) this.bootStart = now;
    this.wasOnline = online;
    this.online = online;
    const booting = now - this.bootStart < BOOT_MS;

    if (online && now - this.baseAt >= BASE_MIN_MS) {
      const land = territoryOf(c);
      if (c.fogVersion !== this.baseFog || c.terrainVersion !== this.baseTerrain || land.version !== this.baseLand) {
        this.buildBase(land);
        this.baseFog = c.fogVersion;
        this.baseTerrain = c.terrainVersion;
        this.baseLand = land.version;
        this.baseAt = now;
        this.compAt = -1e9;
      }
    }
    if (now - this.compAt >= (online && !booting ? COMPOSITE_MS : 70)) {
      this.compAt = now;
      if (!online) this.noise(0, this.geom.th);
      else {
        this.composite(now);
        if (booting) {
          const rows = Math.floor(((now - this.bootStart) / BOOT_MS) * this.geom.th);
          this.noise(rows + 1, this.geom.th);
          if (rows < this.geom.th) this.scanline(rows);
        }
      }
      this.source?.update();
    }
    this.updateCamera();
  }

  // ---------------------------------------------------------------------------------------- layers
  private buildBase(land: Territory): void {
    const c = this.client;
    const info = c.info!;
    const fog = c.fog;
    const { k, tw, th } = this.geom;
    const claims: Claims = { ...land, me: c.me, ramp: (pid) => rampOf(c.player(pid)?.color) };
    /** The tile under the middle of each pixel. */
    const tile = (px: number, py: number) => Math.min(info.mapH - 1, Math.floor((py + 0.5) * k)) * info.mapW + Math.min(info.mapW - 1, Math.floor((px + 0.5) * k));
    const holder = (px: number, py: number) => (px < 0 || py < 0 || px >= tw || py >= th ? 0 : land.holder[tile(px, py)]);
    for (let py = 0; py < th; py++) {
      for (let px = 0; px < tw; px++) {
        const i = tile(px, py);
        const f = fog ? fog[i] : FOG_SHROUD;
        let idx: number;
        if (f === FOG_SHROUD) idx = P.ink;
        else {
          const ore = info.ore[i];
          idx = ore && info.oreAmount[i] ? ORE_COLOR[ore] || P.yellow : (TERRAIN[info.terrain[i]]?.color ?? P.ink);
          if (f === FOG_EXPLORED) idx = FOG_LUT[idx];
          idx = claimed(idx, i, px, py, f !== FOG_EXPLORED, claims);
        }
        // The outline runs between pixels, not between tiles: it has no gaps where a pixel stands for several of them.
        const h = holder(px, py);
        if (h && (holder(px - 1, py) !== h || holder(px + 1, py) !== h || holder(px, py - 1) !== h || holder(px, py + 1) !== h)) idx = claims.ramp(h - 1).indices[2];
        this.base32[py * tw + px] = PALETTE_RGBA32[idx];
      }
    }
  }

  private plot(x: number, y: number, idx: number): void {
    const { tw, th } = this.geom;
    if (x < 0 || y < 0 || x >= tw || y >= th) return;
    this.buf32[y * tw + x] = PALETTE_RGBA32[idx];
  }

  private fill(x0: number, y0: number, x1: number, y1: number, idx: number, dither = false): void {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (!dither || ((x + y) & 1) === 0) this.plot(x, y, idx);
  }

  private composite(now: number): void {
    const c = this.client;
    const v = c.view!;
    const { k } = this.geom;
    this.buf32.set(this.base32);
    const blink = Math.floor(now / 250) & 1;
    const ramp = (owner: number): RampDef => rampOf(owner >= 0 ? c.player(owner)?.color : -1);
    const tpx = SUB_PER_PX * PX_PER_TILE * k;
    // Grace Veils (§5.1): rings of static, once you have seen their edge.
    for (const g of v.you.veils) {
      const cx = Math.floor(g.x / tpx);
      const cy = Math.floor(g.y / tpx);
      veilRing(Math.max(1, Math.round(c.info!.coreRadius / k)), g.owner, v.graceEndTick - v.tick, now, c.state.settings.reduceFlashing, ramp(g.owner), (dx, dy, idx) => this.plot(cx + dx, cy + dy, idx));
    }
    // Battle Smoke (§13.7): a dithered grey puff under everything else.
    for (const sm of v.you.smoke) {
      if (sm.untilTick <= v.tick) continue;
      const x = Math.floor(sm.x / tpx);
      const y = Math.floor(sm.y / tpx);
      this.fill(x - 1, y - 1, x + 1, y + 1, P.steel, true);
    }
    // Last-known ghosts: dithered, darker shade. A Most Wanted Core's ghost keeps its bounty frame (§13.6).
    for (const g of v.ghosts) {
      const r = ramp(g.owner);
      this.fill(Math.floor(g.tx / k), Math.floor(g.ty / k), Math.floor((g.tx + g.w - 1) / k), Math.floor((g.ty + g.h - 1) / k), r.indices[1], true);
      if (g.def === 'core' && !c.structures.has(g.id) && coreReveal(v, g.owner, false) === 'wanted') this.revealFrame(g.tx, g.ty, g.w, g.h, P.yellow, blink);
    }
    // Structures: footprint in the colour of their side (own a shade lighter). Revealed Cores get a blinking frame; a Core
    // about to relaunch blinks orange (§13.8).
    for (const s of v.structures) {
      if (s.state === 'packed') continue; // off the ground: a Core in flight
      const side = sideOf(s);
      const r = ramp(side);
      const idx = blink && (s.flags & SF.THRUSTERS) !== 0 ? P.orange : side < 0 ? P.lavGrey : side === c.me ? r.indices[3] : r.indices[2];
      this.fill(Math.floor(s.tx / k), Math.floor(s.ty / k), Math.floor((s.tx + s.w - 1) / k), Math.floor((s.ty + s.h - 1) / k), idx, s.state === 'plan');
      if (s.def !== 'core') continue;
      const why = coreReveal(v, s.owner, c.relation(s.owner) === 'enemy');
      if (why) this.revealFrame(s.tx, s.ty, s.w, s.h, why === 'wanted' ? P.yellow : P.brightRed, blink);
    }
    // Where your Relaunch comes down (§13.8).
    const spot = landingSpotOf(v);
    if (spot) this.revealFrame(spot.tx, spot.ty, CORE_SIZE, CORE_SIZE, P.aquaLight, blink);
    // The Overcharge Surge (docs/IDEAS.md #1): its Derrick framed in violet, and lit up once it pays more.
    const surge = v.you.surge;
    const stage = surgeStage(surge, v.tick);
    if (surge && stage) {
      this.revealFrame(surge.tx, surge.ty, surge.w, surge.h, P.lavender, blink);
      if (stage === 'on') this.fill(Math.floor(surge.tx / k), Math.floor(surge.ty / k), Math.floor((surge.tx + surge.w - 1) / k), Math.floor((surge.ty + surge.h - 1) / k), blink ? P.white : P.lavender);
    }
    // Unit blips; commanders 2×2 (own in white).
    for (const u of v.units) {
      if (u.flags & UF.INSIDE) continue;
      const x = Math.floor(u.x / tpx);
      const y = Math.floor(u.y / tpx);
      const r = ramp(u.owner);
      if (u.flags & UF.COMMANDER) {
        const idx = u.owner === c.me ? P.white : r.indices[3];
        this.fill(x, y, x + 1, y + 1, idx);
      } else this.plot(x, y, u.owner === c.me ? r.indices[3] : r.indices[2]);
    }
    // Where the next cache may land, while whoever is out votes on it (docs/IDEAS.md #2): each zone's letter on ink.
    const { vote } = v.you;
    vote?.zones.forEach((z, i) => {
      const x = Math.floor(z.x / tpx);
      const y = Math.floor(z.y / tpx);
      this.fill(x - 2, y - 3, x + 2, y + 3, P.ink);
      const color = zoneColor(vote, i);
      ZONE_GLYPHS[i].forEach((row, dy) => {
        for (let dx = 0; dx < row.length; dx++) if (row[dx] === '#') this.plot(x - 1 + dx, y - 2 + dy, color);
      });
    });
    // Caches / relics (beacons) blink yellow; an inbound cache's spot flashes white and yellow (§13.2).
    for (const p of v.pickups) {
      if (!p.beacon && !p.relic) continue;
      const inbound = cacheInbound(p, v.tick);
      if (!blink && !inbound) continue;
      const x = Math.floor(p.x / tpx);
      const y = Math.floor(p.y / tpx);
      this.fill(x, y, x + 1, y + 1, inbound && blink ? P.white : P.yellow);
    }
    // Locator pings (§6.2), in the target's colours: a solid ring and a blinking centre while bright, then a
    // dotted "last ping" outline. Superweapon detections are red.
    for (const pg of v.you.pings) {
      const r = ramp(pg.target);
      const threat = pingIsThreat(pg);
      const cx = pg.x / tpx;
      const cy = pg.y / tpx;
      const rr = Math.max(1, pg.r / tpx);
      if (pingBright(pg, v.tick)) {
        const col = threat ? P.brightRed : r.indices[3];
        this.ring(cx, cy, rr, col);
        if (blink) this.fill(Math.floor(cx), Math.floor(cy), Math.floor(cx) + 1, Math.floor(cy) + 1, col);
      } else this.ring(cx, cy, rr, threat ? P.red : r.indices[1], true);
    }
    // Local ping markers and fresh alerts flash.
    if (blink) {
      for (const m of c.state.markers) if (m.kind === 'ping') this.ring(m.x / (PX_PER_TILE * k), m.y / (PX_PER_TILE * k), 2, P.yellow);
      for (const a of c.state.alerts) {
        if (now - a.time > 4000 || (a.x === 0 && a.y === 0)) continue;
        const x = Math.floor(a.x / tpx);
        const y = Math.floor(a.y / tpx);
        this.fill(x - 1, y - 1, x + 1, y + 1, P.brightRed);
      }
    }
  }

  /** Revealed-Core frame: a 1-texel box around the footprint, every other composite. */
  private revealFrame(tx: number, ty: number, w: number, h: number, idx: number, blink: number): void {
    if (!blink) return;
    const { k } = this.geom;
    const x0 = Math.floor(tx / k) - 1;
    const y0 = Math.floor(ty / k) - 1;
    const x1 = Math.floor((tx + w - 1) / k) + 1;
    const y1 = Math.floor((ty + h - 1) / k) + 1;
    for (let x = x0; x <= x1; x++) {
      this.plot(x, y0, idx);
      this.plot(x, y1, idx);
    }
    for (let y = y0 + 1; y < y1; y++) {
      this.plot(x0, y, idx);
      this.plot(x1, y, idx);
    }
  }

  private ring(cx: number, cy: number, r: number, idx: number, dotted = false): void {
    const n = Math.max(8, Math.ceil(r * 6));
    for (let i = dotted ? 1 : 0; i < n; i += dotted ? 3 : 1) {
      const a = (i / n) * Math.PI * 2;
      this.plot(Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r), idx);
    }
  }

  /** Palette-cycled static (§18.3 "static noise", §19.4 palette cycling) on rows y0..y1-1. */
  private noise(y0: number, y1: number): void {
    const { tw } = this.geom;
    let s = (this.seed = (this.seed * 1664525 + 1013904223) >>> 0) || 1;
    const pal = NOISE;
    for (let y = Math.max(0, y0); y < y1; y++) {
      for (let x = 0; x < tw; x++) {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        this.buf32[y * tw + x] = pal[(s >>> 0) % pal.length];
      }
    }
  }

  private scanline(y: number): void {
    const { tw } = this.geom;
    for (let x = 0; x < tw; x++) this.buf32[y * tw + x] = PALETTE_RGBA32[P.aquaLight];
  }

  /**
   * Camera rectangle: the map on screen (nothing under the sidebar, while there is one), or the frame on the Tactical View
   * while that has the whole map. Drawn over the static too: it's the viewer's own camera, not intel (D: radar offline).
   */
  private updateCamera(): void {
    const st = this.client.state;
    const f = mapStill(st) ? pixelFrame(st) : screenFrame(st);
    const a = worldToRadar(this.geom, f.x0, f.y0);
    const b = worldToRadar(this.geom, f.x1, f.y1);
    const g = this.geom;
    const x0 = Math.max(g.ox, a.x);
    const y0 = Math.max(g.oy, a.y);
    const x1 = Math.min(g.ox + g.w, b.x + 1);
    const y1 = Math.min(g.oy + g.h, b.y + 1);
    if (x1 - x0 < 2 || y1 - y0 < 2) {
      this.cam.visible = false;
      return;
    }
    this.cam.place(x0, y0, x1 - x0, y1 - y0);
  }

  destroy(): void {
    this.tex?.destroy(true);
    this.tex = null;
  }
}

const NOISE: Uint32Array = (() => {
  // Weighted toward dark so the static reads as "no signal" rather than a bright flicker.
  const idx = [P.ink, P.ink, P.ink, P.night, P.night, P.slate, P.lavGrey, P.steel];
  return Uint32Array.from(idx.map((i) => PALETTE_RGBA32[i]));
})();
