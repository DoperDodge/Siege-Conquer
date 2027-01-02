// Contact sheet of representative generated sprites (task deliverable: 4× preview, team-swapped for 2 players).
// Builds one indexed board, converts it once per player ramp and places the two RGBA copies side by side, then
// scales by an integer factor with nearest sampling (§19.1 rule 1).

import { P, rampById, type RampDef } from '@fallpoint/shared/data/palette';
import { T } from '@fallpoint/shared/data/terrain';
import {
  blit,
  createImage,
  findFrame,
  FONT_5x7,
  mirrorX,
  renderText,
  resolveDir,
  terrainEdgeKey,
  terrainKey,
  toRGBA,
  unitClass,
  WANG_E,
  WANG_N,
  WANG_S,
  WANG_W,
  type ArtSet,
  type IndexedImage,
  type SpriteSheet,
} from '@fallpoint/shared/art/index';
import { allUnitDefs } from '@fallpoint/shared/data/registry';

/** Draw one frame with its anchor at (x, y); handles mirrored directions. */
export function drawFrame(dst: IndexedImage, sheet: SpriteSheet | undefined, anim: string, dir: number, frame: number, x: number, y: number): void {
  if (!sheet) return;
  const r = resolveDir(sheet.dirs, sheet.mirror, dir);
  const f = findFrame(sheet, anim, r.dir, frame) ?? findFrame(sheet, Object.keys(sheet.anims)[0], r.dir, 0);
  if (!f) return;
  const ax = r.flip ? sheet.w - sheet.anchor.x : sheet.anchor.x;
  blit(dst, r.flip ? mirrorX(f.img) : f.img, x - ax, y - sheet.anchor.y);
}

/** Unit = shadow (air) + body (+ altitude) + turret, all sharing the anchor. */
function drawUnit(dst: IndexedImage, art: ArtSet, id: string, anim: string, dir: number, frame: number, x: number, y: number): void {
  const body = art.byKey.get(`u/${id}`);
  const lift = Number(body?.meta?.altitude ?? 0);
  drawFrame(dst, art.byKey.get(`u/${id}#shadow`), 'idle', dir, 0, x, y);
  drawFrame(dst, body, anim, dir, frame, x, y - lift);
  drawFrame(dst, art.byKey.get(`u/${id}#turret`), 'idle', dir, 0, x, y - lift);
}

function tileBackground(img: IndexedImage, art: ArtSet): void {
  const grass = art.byKey.get(terrainKey(T.Grass));
  const dirt = art.byKey.get(terrainKey(T.Dirt));
  if (!grass) return;
  for (let ty = 0; ty * 16 < img.h; ty++)
    for (let tx = 0; tx * 16 < img.w; tx++) {
      const sheet = (tx * 7 + ty * 3) % 11 === 0 && dirt ? dirt : grass;
      const v = (tx * 5 + ty * 3) % sheet.frames.length;
      blit(img, sheet.frames[v].img, tx * 16, ty * 16);
    }
}

function label(img: IndexedImage, text: string, x: number, y: number): void {
  renderText(img, text, x, y, P.white, { font: FONT_5x7, shadow: P.ink });
}

/** The indexed board (team pixels still on the 64–67 ramp). Rows are laid out top to bottom. */
export function previewBoard(art: ArtSet): IndexedImage {
  const W = 336;
  const layer = createImage(W, 800);
  const units = allUnitDefs();
  const pick = (cls: string) => units.find((d) => unitClass(d) === cls)?.id;
  let y = 2;
  const section = (title: string) => {
    label(layer, title, 2, y);
    y += 10;
  };

  // Infantry: 8 directions, walk + die cycles; beast.
  section('INFANTRY 8 DIR / WALK / DIE  BEAST');
  const inf = pick('infantry');
  if (inf) {
    for (let d = 0; d < 8; d++) drawUnit(layer, art, inf, 'idle', d * 2, 0, 10 + d * 14, y + 10);
    for (let f = 0; f < 4; f++) drawUnit(layer, art, inf, 'walk', 4, f, 130 + f * 14, y + 10);
    for (let f = 0; f < 4; f++) drawUnit(layer, art, inf, 'die', 4, f, 190 + f * 14, y + 10);
  }
  const beast = pick('beast');
  if (beast) for (let d = 0; d < 4; d++) drawUnit(layer, art, beast, 'walk', d * 4, d, 260 + d * 18, y + 10);
  y += 16;

  // Vehicles: 16 directions of the main battle tank (body + turret layer), then other ground classes.
  section('VEHICLES 16 DIR + TURRET LAYER');
  const tank = pick('main');
  if (tank) for (let d = 0; d < 16; d++) drawUnit(layer, art, tank, 'move', d, 0, 12 + d * 20, y + 12);
  y += 24;
  let x = 12;
  for (const cls of ['light', 'harvester', 'artillery', 'walker', 'drone']) {
    const id = pick(cls);
    if (!id) continue;
    for (let d = 0; d < 2; d++) {
      drawUnit(layer, art, id, 'move', 2 + d * 4, d, x, y + 10);
      x += 26;
    }
  }
  y += 22;

  // Air (with ground shadow), commanders t1–t3 (thrust frames), T3 titan.
  section('AIR + SHADOW / COMMANDERS / T3');
  x = 14;
  for (const cls of ['jet', 'heli', 'transport']) {
    const id = pick(cls);
    if (!id) continue;
    drawUnit(layer, art, id, 'move', 2, 0, x, y + 18);
    drawUnit(layer, art, id, 'move', 13, 1, x + 26, y + 18);
    x += 56;
  }
  for (const c of units.filter((d) => unitClass(d) === 'commander')) {
    drawUnit(layer, art, c.id, 'thrust', 2, 0, x, y + 18);
    x += 28;
  }
  const t3 = pick('t3');
  if (t3) drawUnit(layer, art, t3, 'move', 2, 1, x + 8, y + 20);
  y += 34;

  // Structures: idle / damaged / 3 build stages, turret bases with their barrel layer, larger buildings.
  section('STRUCTURES IDLE / DAMAGED / BUILD 1-3 / BARRELS');
  const placeRow = (items: [string, string, number][]) => {
    let rx = 4;
    let rowH = 0;
    for (const [id, anim, f] of items) {
      const s = art.byKey.get(`s/${id}`);
      if (!s || rx + s.w > W) continue;
      drawFrame(layer, s, anim, 0, f, rx, y + s.anchor.y);
      drawFrame(layer, art.byKey.get(`s/${id}#barrel`), 'idle', 2, 0, rx, y + s.anchor.y);
      rx += s.w + 3;
      rowH = Math.max(rowH, s.h);
    }
    y += rowH + 3;
  };
  placeRow([
    ['barracks', 'idle', 0],
    ['barracks', 'damaged', 0],
    ['barracks', 'build', 0],
    ['barracks', 'build', 1],
    ['barracks', 'build', 2],
    ['pulse_laser', 'idle', 0],
    ['arc_coil', 'idle', 0],
    ['solar_panel', 'idle', 0],
    ['steel_wall', 'idle', 0],
    ['mechanical_drill', 'idle', 0],
  ]);
  placeRow([
    ['core', 'idle', 0],
    ['war_factory', 'idle', 0],
    ['refinery', 'idle', 0],
    ['railgun', 'idle', 0],
    ['plasma_mortar', 'idle', 0],
    ['wind_turbine', 'idle', 1],
  ]);

  // Wang edges (X tile in the middle; its 4 neighbours draw edge/X with the mask of their X neighbours), fx.
  section('WANG EDGES / EXPLOSIONS');
  x = 2;
  for (const t of [T.ShallowWater, T.Cliff, T.Snow]) {
    const tile = art.byKey.get(terrainKey(t));
    const edge = art.byKey.get(terrainEdgeKey(t));
    if (!tile || !edge) continue;
    blit(layer, tile.frames[0].img, x + 16, y + 16);
    blit(layer, edge.frames[WANG_S].img, x + 16, y);
    blit(layer, edge.frames[WANG_W].img, x + 32, y + 16);
    blit(layer, edge.frames[WANG_N].img, x + 16, y + 32);
    blit(layer, edge.frames[WANG_E].img, x, y + 16);
    x += 50;
  }
  for (const [key, n] of [
    ['fx/explosion_small', 6],
    ['fx/explosion_large', 2],
  ] as const) {
    const s = art.byKey.get(key);
    if (!s) continue;
    for (let f = 0; f < n && f < s.frames.length; f++) {
      blit(layer, s.frames[f].img, x, y + 8);
      x += s.w;
    }
  }
  y += 50;

  // Projectiles, pickups, icons, cameos.
  section('PROJECTILES / PICKUPS / ICONS / CAMEOS');
  const top = y;
  x = 4;
  for (const key of ['fx/proj/bullet', 'fx/proj/shell', 'fx/proj/rocket', 'fx/proj/plasma', 'fx/proj/laser', 'fx/proj/rail']) {
    const s = art.byKey.get(key);
    if (!s) continue;
    drawFrame(layer, s, Object.keys(s.anims)[0], 2, 0, x + s.anchor.x, y + 2 + s.anchor.y);
    x += s.w + 2;
  }
  for (const key of ['pickup/wreck_small', 'pickup/wreck_large', 'pickup/loot', 'pickup/cache_pod', 'pickup/vault_beacon']) {
    const s = art.byKey.get(key);
    if (!s) continue;
    blit(layer, s.frames[0].img, x, y);
    x += s.w + 2;
  }
  let ix = 4;
  let iy = y + 22;
  for (const s of art.sheets.filter((q) => q.kind === 'icon')) {
    if (ix + s.w > 214) {
      ix = 4;
      iy += 13;
      if (iy > top + 22 + 13 * 2) break;
    }
    blit(layer, s.frames[0].img, ix, iy);
    ix += s.w + 1;
  }
  let cx = W - 2 * 58;
  for (const id of [tank, 'war_factory']) {
    const s = id ? art.byKey.get(`cameo/${id}`) : undefined;
    if (!s) continue;
    blit(layer, s.frames[0].img, cx, top);
    cx += 58;
  }
  y = Math.max(iy + 13, top + 42);

  const H = Math.ceil(y / 16) * 16;
  const img = createImage(W, H, P.night);
  tileBackground(img, art);
  blit(img, layer, 0, 0);
  return img;
}

/** RGBA contact sheet: board swapped to each ramp, side by side, scaled ×`scale`. */
export function previewRGBA(art: ArtSet, ramps: readonly RampDef[] = [rampById(0), rampById(1)], scale = 4): { w: number; h: number; rgba: Uint8Array } {
  const board = previewBoard(art);
  const gap = 4;
  const bw = board.w * ramps.length + gap * (ramps.length - 1);
  const W = bw * scale;
  const H = board.h * scale;
  const out = new Uint8Array(W * H * 4);
  const ink = toRGBA(createImage(1, 1, P.ink), null);
  for (let i = 0; i < out.length; i += 4) out.set(ink, i);
  ramps.forEach((ramp, k) => {
    const rgba = toRGBA(board, ramp);
    const ox = k * (board.w + gap);
    for (let y = 0; y < board.h; y++)
      for (let x = 0; x < board.w; x++) {
        const si = (y * board.w + x) * 4;
        for (let sy = 0; sy < scale; sy++) {
          const row = ((y * scale + sy) * W + (ox + x) * scale) * 4;
          for (let sx = 0; sx < scale; sx++) out.set(rgba.subarray(si, si + 4), row + sx * 4);
        }
      }
  });
  return { w: W, h: H, rgba: out };
}
