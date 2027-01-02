// Tactical View (§18.6, camera.zoom 0): a clean strategic map drawn straight at screen resolution.
//
//  - Terrain as flat palette colors (TERRAIN[t].color, ore tiles in their ore color), 1 tile = k whole screen px: up to
//    16 on a map that fits the screen, which then stands still (D-CLIENT-46), else 2..4. One texel per tile in a
//    map-sized texture, shown at the integer scale k and an integer screen origin, so every tile is an exact k×k block.
//    Fog is baked into the texels (§12.1): shroud = palette index 0, explored-but-not-visible = FOG_LUT, and NIGHT_LUT
//    on visible tiles at night (§12.7); so are the tints of whose ground it is (§13.1, territory.ts), with outlines round
//    each side's. A border shows where the map ends.
//  - The camera's frame: white corner brackets round what the pixel zoom shows when you go back to it.
//  - Units as team-colored blips by class (infantry dot, vehicle square, aircraft triangle, commander diamond)
//    with an ink outline (white when selected); structures, and units that have made a wall of themselves (§15.6), as
//    team-colored outlines with a darker fill, a Core with a bright heart (plans and ghosts: only an outline, in a darker
//    shade); cache / vault beacons as gold diamonds, the zones of an Afterlife Vote as their signs (as in brmarks.ts).
//  - A Core whose Relaunch thrusters burn blinks orange (§13.8). Yours alone, in aqua: the landing spot of your
//    Relaunch and the Core's way there (a diamond flies along it), and the Derelict Cores your Exile can reach (§13.5).
//  - Grace Veils (§5.1) as rings of static in their owners' colours: your team's and those you have seen the edge of.
//  - Smoke clouds (§15.1) as thin grey discs over the tiles nobody on the ground sees through.
//  - Mass Drivers (§8.5.7): bundles as small squares, and dots that run where your drivers fire (as in overlays.ts);
//    around one being placed, how far it reaches.
//  - Move / attack markers, pings, the box-select rectangle, the placement footprint and (with O or while
//    placing) the Build Area edge. What an ability would put up tile by tile, and like plans the rows your units are on
//    their way to (D-CLIENT-56).
// Geometry comes from view.ts (originX/Y, k), the same numbers screenToWorld / worldToScreen use, so box-select
// and commands keep working (§18.6 "fully playable"). Blips and lines grow with the tiles; blips are never smaller than
// the device pixel ratio makes them, so they keep their CSS size on phones (layout.blipScale).
import { CORE_SIZE, MASS_DRIVER, ORE_COLOR, PX_PER_TILE, SUB_PER_PX, TERRAIN, hasStructureDef, structureDef } from '@fallpoint/shared';
import { bundleCargo } from '@fallpoint/shared/art/index';
import { FOG_LUT, MASTER_PALETTE, NIGHT_LUT, P, type RampDef } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_VISIBLE, PLACE_BLOCKED, PLACE_NO_GRID, SF, UF, rampartOf, sideOf } from '@fallpoint/shared/net/index';
import { BufferImageSource, Container, Sprite, Texture } from 'pixi.js';
import { indexedTexture } from '../assets/art';
import { aimFootprint, aimRadius, rowsToCome } from '../game/aim';
import { fencePreview } from '../game/barriers';
import { cacheInbound, coreReveal, pingBright, pingIsThreat, surgeStage } from '../game/br';
import { pixelFrame } from '../game/camera';
import { isDriverDef, shownDriverLines } from '../game/drivers';
import { abilityTiles, factionOf, nodeTiles, powerFields, showsFields } from '../game/fields';
import { blipScale } from '../game/layout';
import { reachOf } from '../game/placement';
import { MARKER_TTL_MS } from '../game/state';
import { exileSites, landingSpotOf, type ExileSite } from '../game/status';
import { territoryOf } from '../game/territory';
import { ditherDiscImage } from './aim';
import { ZoneSigns } from './brmarks';
import { drawRing, type BlipClass, type RenderCtx } from './context';
import { cloudDisc } from './gadgets';
import { buildAreaEdges } from './overlays';
import { UnionCache, stringImage } from './shapes';
import { SpriteLayer } from './sprites';
import { claimed, type Claims } from './territory';
import type { TileSource } from './tiles';
import { veilRing } from './veil';

/** Flat Tactical View color (master index) of a tile; never index 0, which is reserved for shroud. */
export function tacticalTileColor(terrain: number, ore: number, bucket: number): number {
  let c = ore > 0 && bucket > 0 ? (ORE_COLOR[ore] ?? 0) || P.charcoal : (TERRAIN[terrain]?.color ?? P.night);
  if (c === 0) c = P.night;
  return c;
}

/** RGBA (little-endian Uint32) of a master palette index. */
function rgba(i: number): number {
  const c = MASTER_PALETTE[i] ?? MASTER_PALETTE[0];
  return ((255 << 24) | ((c & 255) << 16) | (c & 0xff00) | ((c >> 16) & 255)) >>> 0;
}

/** Master palette index of each Tactical View texel: terrain color through the fog state (null fog = all visible), and whose it is. */
export function tacticalTexelIndex(src: TileSource, fog: ArrayLike<number> | null, night: boolean, i: number, land: Claims | null = null): number {
  const f = fog ? fog[i] : FOG_VISIBLE;
  if (f !== FOG_VISIBLE && f !== FOG_EXPLORED) return 0;
  const seen = f === FOG_VISIBLE;
  let c = tacticalTileColor(src.terrain[i], src.ore[i], src.oreAmount[i]);
  if (!seen) c = FOG_LUT[c];
  else if (night) c = NIGHT_LUT[c];
  return land ? claimed(c, i, i % src.mapW, Math.floor(i / src.mapW), seen, land) : c;
}

/** Bake the whole map into `out` (one RGBA texel per tile). */
export function bakeTacticalTerrain(src: TileSource, fog: ArrayLike<number> | null, night: boolean, out: Uint32Array, land: Claims | null = null): void {
  const n = src.mapW * src.mapH;
  for (let i = 0; i < n; i++) out[i] = rgba(tacticalTexelIndex(src, fog, night, i, land));
}

/** Blip string art ('o' outline, 'x' fill) per class, plus the pickup beacon diamond. */
export const BLIP_ART: Readonly<Record<BlipClass | 'beacon', readonly string[]>> = {
  infantry: ['oooo', 'oxxo', 'oxxo', 'oooo'],
  vehicle: ['ooooo', 'oxxxo', 'oxxxo', 'oxxxo', 'ooooo'],
  aircraft: ['...o...', '..oxo..', '.oxxxo.', 'oxxxxxo', 'ooooooo'],
  commander: ['...o...', '..oxo..', '.oxxxo.', 'oxxxxxo', '.oxxxo.', '..oxo..', '...o...'],
  beacon: ['..o..', '.oxo.', 'oxxxo', '.oxo.', '..o..'],
};
const BLIP_CLASSES: readonly (BlipClass | 'beacon')[] = ['infantry', 'vehicle', 'aircraft', 'commander', 'beacon'];

interface Blip {
  tex: Texture;
  w: number;
  h: number;
}

export class TacticalView {
  readonly root = new Container();
  private readonly terrain = new Sprite();
  private readonly layer = new SpriteLayer();
  /** The camera's frame and the map's border, over the marks. */
  private readonly frame = new SpriteLayer();
  /** Line thickness this frame (screen px), and the part of the screen the map covers (x1 / y1 exclusive). */
  private line = 1;
  private area = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private tex: Texture | null = null;
  private data: Uint32Array | null = null;
  private texW = 0;
  private texH = 0;
  private terrainVersion = -1;
  private fogVersion = -1;
  private night = false;
  private info: unknown = null;
  private readonly blips = new Map<number, Blip>();
  /** Smoke clouds by radius (in the map's own pixels). */
  private readonly discs = new Map<number, Texture>();
  private readonly signs = new ZoneSigns();
  private readonly fieldEdge = new UnionCache();
  private edges: Int32Array = new Int32Array(0);
  private edgeVersion = -1;
  /** The edges of everybody's ground (buildAreaEdges) by player, and the territory they belong to. */
  private borders: { pid: number; edges: Int32Array }[] = [];
  private landVersion = -1;
  private ctx: RenderCtx | null = null;
  private readonly pos = { x: 0, y: 0 };
  private readonly sites: ExileSite[] = [];

  constructor() {
    this.root.addChild(this.terrain, this.layer.container, this.frame.container);
    this.root.visible = false;
  }

  /** Sprites drawn this frame (stats). */
  get count(): number {
    return this.root.visible ? this.layer.count + this.frame.count + 1 : 0;
  }

  /** New map: force a re-bake. */
  reset(): void {
    this.terrainVersion = -1;
    this.fogVersion = -1;
    this.edgeVersion = -1;
    this.info = null;
  }

  private blip(cls: BlipClass | 'beacon', fill: number, outline: number): Blip {
    const k = BLIP_CLASSES.indexOf(cls) * 65536 + fill * 256 + outline;
    let b = this.blips.get(k);
    if (!b) {
      const img = stringImage(BLIP_ART[cls], { o: outline, x: fill });
      b = { tex: indexedTexture(img), w: img.w, h: img.h };
      this.blips.set(k, b);
    }
    return b;
  }

  private rect(x: number, y: number, w: number, h: number, color: number, layer = this.layer): void {
    if (w <= 0 || h <= 0) return;
    layer.tex(this.ctx!.swatch.get(color), x, y, w, h);
  }

  private outline(x: number, y: number, w: number, h: number, color: number, layer = this.layer): void {
    const t = Math.min(this.line, Math.ceil(Math.min(w, h) / 2));
    this.rect(x, y, w, t, color, layer);
    this.rect(x, y + h - t, w, t, color, layer);
    this.rect(x, y + t, t, h - 2 * t, color, layer);
    this.rect(x + w - t, y + t, t, h - 2 * t, color, layer);
  }

  /** The inside of an outline. */
  private fill(x: number, y: number, w: number, h: number, color: number, inset = this.line): void {
    this.rect(x + inset, y + inset, w - 2 * inset, h - 2 * inset, color);
  }

  /** Ring in screen px as thick as the outlines, as far as the map goes. */
  private ring(sx: number, sy: number, r: number, color: number, dotted: boolean): void {
    drawRing(this.ctx!, this.layer, sx, sy, Math.max(1, r), color, dotted, this.area, true, this.line);
  }

  /** The edge of an area (buildAreaEdges), `t` screen px thick, inside it. */
  private border(edges: Int32Array, t: number, color: number, k: number, ox: number, oy: number): void {
    for (let i = 0; i < edges.length; i += 4) {
      const vertical = edges[i + 3] === 1;
      const at = vertical ? edges[i] : edges[i + 1];
      const tb = Math.round(at / PX_PER_TILE);
      const inner = at % PX_PER_TILE === PX_PER_TILE - 1 ? -t : 0;
      const from = Math.round(((vertical ? edges[i + 1] : edges[i]) / PX_PER_TILE) * k);
      const len = Math.round((edges[i + 2] / PX_PER_TILE) * k);
      if (vertical) this.rect(ox + tb * k + inner, oy + from, t, len, color);
      else this.rect(ox + from, oy + tb * k + inner, len, t, color);
    }
  }

  private updateTerrain(ctx: RenderCtx): void {
    const { client } = ctx;
    const info = client.info!;
    const night = !!client.view?.night;
    const land = territoryOf(client);
    if (!this.tex || this.texW !== info.mapW || this.texH !== info.mapH) {
      this.tex?.destroy(true);
      this.texW = info.mapW;
      this.texH = info.mapH;
      const bytes = new Uint8Array(info.mapW * info.mapH * 4);
      this.data = new Uint32Array(bytes.buffer);
      this.tex = new Texture({ source: new BufferImageSource({ resource: bytes, width: info.mapW, height: info.mapH, scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' }) });
      this.terrain.texture = this.tex;
      this.terrainVersion = -1;
    }
    if (client.terrainVersion !== this.terrainVersion || client.fogVersion !== this.fogVersion || night !== this.night || this.info !== info || land.version !== this.landVersion) {
      if (land.version !== this.landVersion) this.borders = info.players.map(({ id }) => ({ pid: id, edges: buildAreaEdges(land.holder, info.mapW, info.mapH, id + 1) }));
      this.terrainVersion = client.terrainVersion;
      this.fogVersion = client.fogVersion;
      this.landVersion = land.version;
      this.night = night;
      this.info = info;
      bakeTacticalTerrain(info, client.fog, night, this.data!, { ...land, me: client.me, ramp: ctx.ramp });
      this.tex.source.update();
    }
  }

  /** Draw the Tactical View for this frame (ctx.geom is a tactical geometry). */
  draw(ctx: RenderCtx): void {
    this.ctx = ctx;
    const { client, st, geom: g, now } = ctx;
    const layer = this.layer;
    layer.begin();
    this.frame.begin();
    if (!client.info || !client.view) {
      this.terrain.visible = false;
      layer.end();
      this.frame.end();
      return;
    }
    this.updateTerrain(ctx);
    const k = g.scale;
    const ppw = g.pxPerWorld;
    this.terrain.visible = true;
    this.terrain.position.set(g.originX, g.originY);
    this.terrain.scale.set(k);
    const W = g.screenW;
    const H = g.screenH;
    const ox = g.originX;
    const oy = g.originY;
    const bu = blipScale(st.screen.dpr, k);
    const line = (this.line = Math.max(1, Math.round(k / 4)));
    const area = (this.area = { x0: Math.max(0, ox), y0: Math.max(0, oy), x1: Math.min(W, ox + client.info.mapW * k), y1: Math.min(H, oy + client.info.mapH * k) });
    const view = client.view;
    const sel = st.selection;
    const blink = (Math.floor(now / 300) & 1) === 0;

    // Whose ground is whose (§13.1): each side's outline, at least a CSS px thick.
    const thick = Math.max(line, blipScale(st.screen.dpr, 1));
    for (const b of this.borders) this.border(b.edges, thick, ctx.ramp(b.pid).indices[2], k, ox, oy);
    // Build Area edge (O overlay or while placing).
    if ((st.overlays.grid || st.placement) && client.buildable) {
      if (client.buildableVersion !== this.edgeVersion) {
        this.edgeVersion = client.buildableVersion;
        this.edges = buildAreaEdges(client.buildable, client.info.mapW, client.info.mapH);
      }
      this.border(this.edges, thick, P.white, k, ox, oy);
    }

    // Structures as filled outlines, then ghosts as empty ones.
    for (const s of view.structures) {
      if (s.state === 'packed') continue; // off the ground: a Core in flight
      const x = ox + s.tx * k;
      const y = oy + s.ty * k;
      const w = s.w * k;
      const h = s.h * k;
      if (x + w < 0 || y + h < 0 || x > W || y > H) continue;
      const ramp = ctx.ramp(sideOf(s));
      const hot = blink && (s.flags & SF.THRUSTERS) !== 0;
      const c = hot ? P.orange : sel.has(s.id) ? P.white : s.state === 'plan' ? ramp.indices[1] : ramp.indices[3];
      this.outline(x, y, w, h, c);
      const severed = (s.flags & SF.SEVERED) !== 0 && st.overlays.grid;
      if (severed || s.state !== 'plan') this.fill(x, y, w, h, severed ? P.brightRed : ramp.indices[1]);
      if (s.def !== 'core') continue;
      if (s.state !== 'plan') this.fill(x, y, w, h, c, Math.round(1.25 * k));
      if (!blink) continue;
      // Revealed Cores (§13.1 Exposure, §13.6 Most Wanted): a blinking frame 2 px out.
      const why = coreReveal(view, s.owner, client.relation(s.owner) === 'enemy');
      if (why) this.outline(x - 2 * bu, y - 2 * bu, w + 4 * bu, h + 4 * bu, why === 'wanted' ? P.yellow : P.brightRed);
    }
    for (const gh of view.ghosts) {
      if (client.structures.has(gh.id)) continue;
      const x = ox + gh.tx * k;
      const y = oy + gh.ty * k;
      if (x + gh.w * k < 0 || y + gh.h * k < 0 || x > W || y > H) continue;
      this.outline(x, y, gh.w * k, gh.h * k, ctx.ramp(gh.owner).indices[2]);
      if (blink && gh.def === 'core' && coreReveal(view, gh.owner, false) === 'wanted') this.outline(x - 2 * bu, y - 2 * bu, gh.w * k + 4 * bu, gh.h * k + 4 * bu, P.yellow);
    }

    for (const u of view.units) {
      const wall = rampartOf(u);
      if (!wall.length) continue;
      const [[tx, ty], [ex, ey]] = [wall[0], wall[wall.length - 1]];
      const at = [ox + tx * k, oy + ty * k, (ex - tx + 1) * k, (ey - ty + 1) * k] as const;
      const ramp = ctx.ramp(u.owner);
      this.outline(...at, sel.has(u.id) ? P.white : ramp.indices[3]);
      this.fill(...at, ramp.indices[1]);
    }

    for (const q of rowsToCome(client)) this.outline(ox + q.tx * k, oy + q.ty * k, q.w * k, q.h * k, ctx.ramp(client.me).indices[1]);

    // Energy Barrier beams (§10.1): standing ones, and the ones the emitters being placed would hold.
    const across = (x0: number, y0: number, x1: number, y1: number, color: number) => {
      const x = ox + Math.floor(x0 * ppw);
      const y = oy + Math.floor(y0 * ppw);
      this.rect(x, y, Math.max(bu, ox + Math.floor(x1 * ppw) - x), Math.max(bu, oy + Math.floor(y1 * ppw) - y), color);
    };
    for (const b of view.you.beams) across(b.x0 / SUB_PER_PX, b.y0 / SUB_PER_PX, b.x1 / SUB_PER_PX, b.y1 / SUB_PER_PX, ctx.ramp(b.owner).indices[3]);
    if (st.placement) for (const l of fencePreview(client, st.placement)) if (l.link) across(l.x0, l.y0, l.x1, l.y1, P.foam);

    // Where your Mass Drivers fire, how far one being placed reaches, and the bundles on their way (§8.5.7).
    for (const l of shownDriverLines(client, st)) {
      const color = !l.link ? P.mist : l.ids.some((id) => id < 0) ? P.foam : ctx.ramp(client.me).indices[3];
      this.dots(ox + l.x0 * ppw, oy + l.y0 * ppw, ox + l.x1 * ppw, oy + l.y1 * ppw, bu, l.link ? Math.floor(now / 90) : 0, W, H, color);
    }
    // Where your side's machines have power (§15.5).
    if (showsFields(client, st)) {
      const t = this.line;
      const px = (v: number) => Math.round((v * ppw) / t);
      const edge = this.fieldEdge.get(powerFields(client).map((f) => ({ x: px(f.x), y: px(f.y), r: px(f.r) })));
      for (let i = 0; i < edge.length; i += 2) {
        const x = ox + edge[i] * t - (t >> 1);
        const y = oy + edge[i + 1] * t - (t >> 1);
        if (x >= area.x0 && y >= area.y0 && x + t <= area.x1 && y + t <= area.y1) this.rect(x, y, t, t, P.sky);
      }
    }
    // How far a building reaches: one being placed, and a Discharge of the bank that is selected or pointed at.
    const around = (o: { tx: number; ty: number; w: number; h: number }, tiles: number, color: number) => {
      if (tiles) this.ring(ox + (o.tx + o.w / 2) * k, oy + (o.ty + o.h / 2) * k, tiles * k, color, true);
    };
    const next = st.placement && reachOf(st.placement);
    if (next && hasStructureDef(next.def)) {
      const d = structureDef(next.def);
      around(next, isDriverDef(next.def) ? MASS_DRIVER.range : 0, P.mist);
      around(next, d.shield?.radius ?? 0, P.skyLight);
      around(next, nodeTiles(factionOf(client, client.me), d), P.sky);
      around(next, abilityTiles(next.def), P.mist);
    }
    for (const id of new Set([...sel, st.hover.entityId])) {
      const s = client.structures.get(id);
      if (s?.state === 'active') around(s, abilityTiles(s.def), client.relation(s.owner) === 'enemy' ? P.brightRed : P.mist);
    }
    // What shields cover (§10.2).
    for (const s of view.you.shields) this.ring(ox + (s.x / SUB_PER_PX) * ppw, oy + (s.y / SUB_PER_PX) * ppw, s.r * k, P.skyLight, false);
    for (const pr of view.projectiles) {
      if (!bundleCargo(pr.weapon) || !client.interpolatedProjectilePos(pr.id, now, this.pos)) continue;
      const x = ox + Math.floor(this.pos.x * ppw) - bu;
      const y = oy + Math.floor(this.pos.y * ppw) - bu;
      if (x > -2 * bu && y > -2 * bu && x < W && y < H) this.rect(x, y, 2 * bu, 2 * bu, ctx.ramp(pr.owner).indices[3]);
    }

    // Your Exile's Derelict Cores (§13.5), your Relaunch's landing spot and the way there (§13.8).
    if (view.you.exile) for (const s of exileSites(view, client.info, this.sites)) this.goal(ox + s.tx * k, oy + s.ty * k, s.w * k, s.h * k, bu, blink);
    const spot = landingSpotOf(view);
    if (spot) {
      const core = client.core();
      if (core) {
        const x0 = ox + (core.tx + core.w / 2) * k;
        const y0 = oy + (core.ty + core.h / 2) * k;
        const x1 = ox + spot.x * ppw;
        const y1 = oy + spot.y * ppw;
        this.dots(x0, y0, x1, y1, bu, Math.floor(now / 90), W, H);
        if (core.state === 'packed') {
          const r = view.you.relaunch!;
          const t = Math.max(0, Math.min(1, 1 - (r.untilTick - client.renderTick(now)) / Math.max(1, r.ticks)));
          this.place(this.blip('beacon', P.white, P.ink), Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), bu, W, H);
        }
      }
      this.goal(ox + spot.tx * k, oy + spot.ty * k, CORE_SIZE * k, CORE_SIZE * k, bu, blink);
    }

    // Grace Veils (§5.1).
    for (const g of view.you.veils) {
      const cx = Math.round(ox + (g.x / SUB_PER_PX) * ppw);
      const cy = Math.round(oy + (g.y / SUB_PER_PX) * ppw);
      veilRing(Math.round((client.info.coreRadius * k) / bu), g.owner, view.graceEndTick - view.tick, now, st.settings.reduceFlashing, ctx.ramp(g.owner), (dx, dy, c) => {
        const x = cx + dx * bu;
        const y = cy + dy * bu;
        if (x >= area.x0 && y >= area.y0 && x + bu <= area.x1 && y + bu <= area.y1) this.rect(x, y, bu, bu, c);
      });
    }

    // Smoke clouds (§15.1): thin discs over the tiles they block.
    for (const c of view.you.clouds) {
      const d = cloudDisc(c);
      const r = Math.round((d.r * ppw) / bu);
      let t = this.discs.get(r);
      if (!t) this.discs.set(r, (t = indexedTexture(ditherDiscImage(r, P.mist, 8))));
      this.place({ tex: t, w: 2 * r + 1, h: 2 * r + 1 }, Math.round(ox + d.x * ppw), Math.round(oy + d.y * ppw), bu, W, H);
    }

    // Battle Smoke (§13.7): grey markers.
    for (const sm of view.you.smoke) {
      if (sm.untilTick <= view.tick) continue;
      this.place(this.blip('beacon', P.steel, P.ink), ox + Math.floor((sm.x / SUB_PER_PX) * ppw), oy + Math.floor((sm.y / SUB_PER_PX) * ppw), bu, W, H);
    }

    // The Overcharge Surge (docs/IDEAS.md #1): its Derrick in a blinking violet frame with a light on it.
    const sg = view.you.surge;
    const stage = surgeStage(sg, view.tick);
    if (sg && stage) {
      const [x, y, w, h] = [ox + sg.tx * k, oy + sg.ty * k, sg.w * k, sg.h * k];
      this.goal(x, y, w, h, bu, blink, P.violet, P.lavender);
      this.place(this.blip('beacon', stage === 'on' && blink ? P.white : P.lavender, P.ink), Math.round(x + w / 2), Math.round(y + h / 2), bu, W, H);
    }

    // Where the next cache may land, while whoever is out votes on it (docs/IDEAS.md #2): text, so as big as the HUD's.
    const { vote } = view.you;
    vote?.zones.forEach((z, i) => this.place(this.signs.get(vote, i), Math.round(ox + (z.x / SUB_PER_PX) * ppw), Math.round(oy + (z.y / SUB_PER_PX) * ppw), st.hudScale, W, H));

    // Cache / vault beacons; an inbound cache's spot flashes (§13.2).
    for (const pk of view.pickups) {
      if (!pk.beacon && !pk.relic) continue;
      const b = this.blip('beacon', cacheInbound(pk, view.tick) && blink ? P.white : P.yellow, P.ink);
      this.place(b, ox + Math.floor((pk.x / SUB_PER_PX) * ppw), oy + Math.floor((pk.y / SUB_PER_PX) * ppw), bu, W, H);
    }

    // Units: ground first, then aircraft and commanders on top.
    for (let pass = 0; pass < 2; pass++) {
      for (const u of view.units) {
        if (u.flags & UF.INSIDE || rampartOf(u).length) continue;
        const a = ctx.art.unit(u.def);
        const cls: BlipClass = a ? a.blip : u.flags & UF.COMMANDER ? 'commander' : u.flags & UF.AIR ? 'aircraft' : 'vehicle';
        const air = cls === 'aircraft' || cls === 'commander';
        if ((pass === 0) === air) continue;
        if (!client.interpolatedPos(u.id, now, this.pos)) continue;
        const ramp: RampDef = ctx.ramp(u.owner);
        const b = this.blip(cls, cls === 'commander' ? ramp.indices[3] : ramp.indices[2], sel.has(u.id) ? P.white : P.ink);
        this.place(b, ox + Math.floor(this.pos.x * ppw), oy + Math.floor(this.pos.y * ppw), bu, W, H);
      }
    }

    // Placement footprint (k×k tiles in the §9.1 colors).
    const pl = st.placement;
    if (pl) {
      const n = pl.linePreview.length;
      for (let i = 0; i < Math.max(1, n); i++) {
        const pv = n ? pl.linePreview[i] : pl.preview;
        if (!pv) continue;
        for (let j = 0; j < pv.h; j++) {
          for (let q = 0; q < pv.w; q++) {
            const t = pv.tiles[j * pv.w + q];
            this.rect(ox + (pv.tx + q) * k, oy + (pv.ty + j) * k, k, k, t === PLACE_BLOCKED ? P.brightRed : t === PLACE_NO_GRID ? P.yellow : P.white);
          }
        }
      }
    }

    // Markers, pings, box select.
    for (const mk of st.markers) {
      const age = now - mk.time;
      if (age < 0 || age > MARKER_TTL_MS) continue;
      const sx = ox + mk.x * ppw;
      const sy = oy + mk.y * ppw;
      const r = mk.kind === 'ping' ? 3 + (age / MARKER_TTL_MS) * 10 : 4 - Math.floor((age / MARKER_TTL_MS) * 3);
      this.ring(sx, sy, r * bu, mk.kind === 'attack' || mk.kind === 'attack_move' ? P.brightRed : mk.kind === 'ping' ? P.yellow : P.brightGreen, false);
    }
    // Locator pings (§6.2) in the target's colours: solid while bright (with a blinking centre), then dotted.
    for (const p of view.you.pings) {
      const sx = ox + (p.x / SUB_PER_PX) * ppw;
      const sy = oy + (p.y / SUB_PER_PX) * ppw;
      const ramp = ctx.ramp(p.target);
      const threat = pingIsThreat(p);
      const r = Math.max(3 * bu, (p.r / SUB_PER_PX) * ppw);
      if (pingBright(p, view.tick)) {
        const col = threat ? P.brightRed : ramp.indices[3];
        this.ring(sx, sy, r, col, false);
        if (blink) this.rect(Math.round(sx) - bu, Math.round(sy) - bu, 2 * bu + 1, 2 * bu + 1, col);
      } else this.ring(sx, sy, r, threat ? P.red : ramp.indices[1], true);
    }
    // The aim reticle (game/aim.ts): the effect radius or the Core's footprint, white when valid, red when not.
    const a = st.aim;
    if (a && st.mode === 'aim' && a.preview.has) {
      const col = a.preview.ok ? P.white : P.brightRed;
      if (aimFootprint(a)) {
        const s = Math.max(2, Math.round(CORE_SIZE * k));
        this.outline(Math.round(ox + a.preview.tx * k), Math.round(oy + a.preview.ty * k), s, s, col);
      } else if (a.preview.pieces.length) {
        for (const q of a.preview.pieces) this.rect(ox + q.tx * k, oy + q.ty * k, q.w * k, q.h * k, a.preview.ok && !q.ok ? P.brightRed : col);
      } else {
        const sx = ox + a.preview.x * ppw;
        const sy = oy + a.preview.y * ppw;
        this.ring(sx, sy, Math.max(3 * bu, aimRadius(a) * k), col, false);
        this.rect(Math.round(sx) - bu, Math.round(sy) - bu, 2 * bu + 1, 2 * bu + 1, col);
      }
    }
    const db = st.dragBox;
    if (db) {
      const x0 = Math.round(ox + Math.min(db.x0, db.x1) * ppw);
      const y0 = Math.round(oy + Math.min(db.y0, db.y1) * ppw);
      const x1 = Math.round(ox + Math.max(db.x0, db.x1) * ppw);
      const y1 = Math.round(oy + Math.max(db.y0, db.y1) * ppw);
      if (x1 > x0 && y1 > y0) this.outline(x0, y0, x1 - x0 + 1, y1 - y0 + 1, P.white);
    }
    layer.end();
    this.drawFrame(ox, oy, client.info.mapW * k, client.info.mapH * k, ppw);
    this.frame.end();
  }

  /** The border of the map (`w` × `h` px at (ox, oy)), and the camera's frame: brackets, white between two dark lines. */
  private drawFrame(ox: number, oy: number, w: number, h: number, ppw: number): void {
    const t = this.line;
    this.outline(ox - t, oy - t, w + 2 * t, h + 2 * t, P.slate, this.frame);
    const f = pixelFrame(this.ctx!.st);
    const x0 = ox + Math.max(0, Math.round(f.x0 * ppw));
    const y0 = oy + Math.max(0, Math.round(f.y0 * ppw));
    const x1 = ox + Math.min(w, Math.round(f.x1 * ppw));
    const y1 = oy + Math.min(h, Math.round(f.y1 * ppw));
    const arm = Math.max(3 * t, Math.round(Math.min(x1 - x0, y1 - y0) / 6));
    for (const [out, color] of [[1, P.ink], [0, P.white]]) {
      for (const [x, y, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
        // From the corner along both sides; `out` px wider all round.
        const long = arm + 2 * out;
        const thick = t + 2 * out;
        const cx = x - dx * out;
        const cy = y - dy * out;
        this.rect(dx > 0 ? cx : cx - long, dy > 0 ? cy : cy - thick, long, thick, color, this.frame);
        this.rect(dx > 0 ? cx : cx - thick, dy > 0 ? cy : cy - long, thick, long, color, this.frame);
      }
    }
  }

  /** A place to reach, of yours in aqua: a box with a blinking frame 2 px out. */
  private goal(x: number, y: number, w: number, h: number, bu: number, blink: boolean, color: number = P.aqua, light: number = P.aquaLight): void {
    this.outline(x, y, w, h, color);
    if (blink) this.outline(x - 2 * bu, y - 2 * bu, w + 4 * bu, h + 4 * bu, light);
  }

  /** Dots from (x0, y0) to (x1, y1) (screen px) that march as `step` grows; only the ones on screen. */
  private dots(x0: number, y0: number, x1: number, y1: number, bu: number, step: number, W: number, H: number, color: number = P.aqua): void {
    const d = Math.hypot(x1 - x0, y1 - y0);
    for (let a = (step * bu) % (4 * bu); a < d; a += 4 * bu) {
      const x = Math.round(x0 + ((x1 - x0) * a) / d);
      const y = Math.round(y0 + ((y1 - y0) * a) / d);
      if (x > -bu && y > -bu && x < W && y < H) this.rect(x, y, bu, bu, color);
    }
  }

  /** Blip centred on screen px (sx, sy), scaled by the integer `bu`. */
  private place(b: Blip, sx: number, sy: number, bu: number, W: number, H: number): void {
    const x = sx - Math.floor((b.w * bu) / 2);
    const y = sy - Math.floor((b.h * bu) / 2);
    if (x > W || y > H || x + b.w * bu < 0 || y + b.h * bu < 0) return;
    this.layer.tex(b.tex, x, y, bu, bu);
  }

  destroy(): void {
    this.layer.destroy();
    this.frame.destroy();
    this.root.destroy({ children: true });
    this.tex?.destroy(true);
    this.tex = null;
    this.data = null;
    for (const b of this.blips.values()) b.tex.destroy(true);
    this.blips.clear();
    for (const t of this.discs.values()) t.destroy(true);
    this.discs.clear();
    this.signs.clear();
    this.ctx = null;
  }
}
