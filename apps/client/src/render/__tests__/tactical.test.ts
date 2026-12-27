// Tactical View terrain baking and blips (§18.6, §12.1), and a whole map on screen (D-CLIENT-46).
import '@fallpoint/shared';
import { ORE_COLOR, T, TERRAIN, factionDef } from '@fallpoint/shared';
import { FOG_LUT, MASTER_PALETTE, NIGHT_LUT, P } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE, SF, UF } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { aimCheck, aimState } from '../../game/aim';
import { pixelFrame } from '../../game/camera';
import { blipScale } from '../../game/layout';
import { cameraAnchor } from '../../game/state';
import { BARRACKS, CORE, ENEMY, ENEMY_BARRACKS, PLAN, RIFLE_A, openMap } from '../../input/__tests__/helpers';
import { BLIP_ART, TacticalView, bakeTacticalTerrain, tacticalTexelIndex, tacticalTileColor } from '../tactical';
import { computeView } from '../view';
import { artFor, paint, renderSetup } from './helpers';

const rgbOf = (u: number) => ((u & 255) << 16) | (u & 0xff00) | ((u >>> 16) & 255);

describe('tactical terrain', () => {
  it('uses the terrain color, the ore color on ore tiles, and never the shroud index', () => {
    expect(tacticalTileColor(T.Grass, 0, 0)).toBe(TERRAIN[T.Grass].color);
    const ore = ORE_COLOR.findIndex((c, i) => i > 0 && c > 0);
    expect(tacticalTileColor(T.Grass, ore, 2)).toBe(ORE_COLOR[ore]);
    expect(tacticalTileColor(T.Grass, ore, 0)).toBe(TERRAIN[T.Grass].color);
    for (let t = 0; t < TERRAIN.length; t++) for (let o = 0; o < ORE_COLOR.length; o++) expect(tacticalTileColor(t, o, 3)).not.toBe(0);
  });

  it('bakes fog: shroud black, explored through FOG_LUT, visible as is (NIGHT_LUT at night)', () => {
    const src = { mapW: 3, mapH: 1, terrain: new Uint8Array([T.Grass, T.Grass, T.Grass]), ore: new Uint8Array(3), oreAmount: new Uint8Array(3) };
    const fog = new Uint8Array([FOG_SHROUD, FOG_EXPLORED, FOG_VISIBLE]);
    const c = TERRAIN[T.Grass].color;
    expect(tacticalTexelIndex(src, fog, false, 0)).toBe(0);
    expect(tacticalTexelIndex(src, fog, false, 1)).toBe(FOG_LUT[c]);
    expect(tacticalTexelIndex(src, fog, false, 2)).toBe(c);
    expect(tacticalTexelIndex(src, fog, true, 2)).toBe(NIGHT_LUT[c]);
    expect(tacticalTexelIndex(src, null, false, 0)).toBe(c);
    const out = new Uint32Array(3);
    bakeTacticalTerrain(src, fog, false, out);
    expect(out.map(rgbOf)).toEqual(new Uint32Array([MASTER_PALETTE[0], MASTER_PALETTE[FOG_LUT[c]], MASTER_PALETTE[c]]));
    expect(out.every((u) => u >>> 24 === 255)).toBe(true);
  });
});

describe('blips', () => {
  it('are rectangular string art with an outline and a fill', () => {
    for (const rows of Object.values(BLIP_ART)) {
      expect(rows.every((r) => r.length === rows[0].length)).toBe(true);
      const all = rows.join('');
      expect(all.includes('o') && all.includes('x')).toBe(true);
    }
    // Distinct silhouettes per class.
    const shapes = new Set(Object.values(BLIP_ART).map((r) => r.join('|')));
    expect(shapes.size).toBe(Object.keys(BLIP_ART).length);
    expect(P.ink).toBe(0);
  });

  it('have at least the device’s pixels, and grow with a map drawn bigger', () => {
    expect([1, 1.5, 2, 3, 4].map((dpr) => blipScale(dpr, 2))).toEqual([1, 2, 2, 3, 3]);
    expect([2, 4, 5, 8, 10, 13, 16].map((k) => blipScale(1, k))).toEqual([1, 1, 2, 3, 3, 4, 5]);
    expect(blipScale(3, 6)).toBe(3);
  });
});

describe('a map that fits the screen (D-CLIENT-46)', () => {
  const lib = artFor(['core', 'barracks', 'copper_wall', 'rifleman', 'harvester', 'commander_t1']);

  /** One frame of the match with the whole map open: what is marked on it, and the frame and border over it. */
  function open(o: { at?: [number, number]; size?: number } = {}) {
    const f = renderSetup(lib, { controller: true, zoom: 4 });
    const [x, y] = o.at ?? [500, 400];
    f.client.intents.emit({ t: 'PanTo', x, y });
    openMap(f, o.size);
    f.push();
    const { st } = f;
    const t = new TacticalView();
    const look = () => {
      const { camera, screen, hudScale } = st;
      const g = computeView(f.rc.geom, screen.w, screen.h, camera.x, camera.y, camera.zoom, hudScale, camera.tacticalPx, cameraAnchor(st));
      t.draw(f.rc);
      const [, marks, frame] = t.root.children.map((c, i) => (i ? paint(c as Parameters<typeof paint>[0]) : null!));
      return { g, k: g.scale, marks, frame, px: (tx: number) => g.originX + tx * g.scale, py: (ty: number) => g.originY + ty * g.scale };
    };
    return { ...f, look };
  }

  it('is drawn where the layout puts it', () => {
    const f = open();
    const { g, k } = f.look();
    const map = f.st.camera.map!;
    expect([map.still, k, g.originX, g.originY]).toEqual([true, map.k, map.x, map.y]);
  });

  it('buildings are outlines as thick as the tiles are big, with a darker fill; plans have none', () => {
    const f = open();
    const { k, marks, px, py } = f.look();
    const t = Math.round(k / 4);
    expect(t).toBeGreaterThan(1);
    for (const [id, owner] of [[BARRACKS, 0], [ENEMY_BARRACKS, 1]]) {
      const s = f.client.structures.get(id)!;
      const [x, y, w, h] = [px(s.tx), py(s.ty), s.w * k, s.h * k];
      const { indices } = f.rc.ramp(owner);
      expect(marks.within(x, y, x + w - 1, y + h - 1, [indices[3]]), `${id}`).toBe(w * h - (w - 2 * t) * (h - 2 * t));
      expect(marks.within(x + t, y + t, x + w - 1 - t, y + h - 1 - t, [indices[1]]), `${id}`).toBe((w - 2 * t) * (h - 2 * t));
      expect(marks.within(x - 1, y - 1, x + w, y + h), `${id}`).toBe(w * h);
    }
    const p = f.client.structures.get(PLAN)!;
    expect(marks.within(px(p.tx), py(p.ty), px(p.tx) + k - 1, py(p.ty) + k - 1, [f.rc.ramp(0).indices[1]])).toBe(k * k - (k - 2 * t) ** 2);
  });

  it('buildings you only remember are empty outlines, a shade darker than those in sight', () => {
    const f = open();
    f.push((v) => (v.ghosts = [{ id: 77, def: 'barracks', owner: 1, tx: 50, ty: 20, w: 3, h: 3, hp: 1, maxHp: 1, state: 'active', seenTick: v.tick, stale: false }] as unknown as typeof v.ghosts));
    const { k, marks, px, py } = f.look();
    const [x, y, size] = [px(50), py(20), 3 * k];
    const outline = size * size - (size - 2 * Math.round(k / 4)) ** 2;
    const [, , darker, inSight] = f.rc.ramp(1).indices;
    expect(marks.within(x, y, x + size - 1, y + size - 1, [darker])).toBe(outline);
    expect(marks.within(x, y, x + size - 1, y + size - 1)).toBe(outline);
    expect(darker).not.toBe(inSight);
  });

  it('one that is nobody\'s has the colours of whoever holds it (§11.9)', () => {
    const f = open();
    const inks = (holder: number) => {
      f.push((v) => Object.assign(v.structures.find((s) => s.id === ENEMY_BARRACKS)!, { owner: -1, holder }));
      const { k, marks, px, py } = f.look();
      const { tx, ty } = f.client.structures.get(ENEMY_BARRACKS)!;
      return [marks.at(px(tx), py(ty)), marks.at(px(tx + 1), py(ty + 1) + (k >> 1))];
    };
    const of = (owner: number) => [f.rc.ramp(owner).indices[3], f.rc.ramp(owner).indices[1]];
    expect([inks(-1), inks(1), inks(0)]).toEqual([of(-1), of(1), of(0)]);
  });

  it('a Core stands out by its bright heart', () => {
    const f = open();
    const { k, marks, px, py } = f.look();
    const s = f.client.structures.get(CORE)!;
    const mid = [px(s.tx) + 2 * k, py(s.ty) + 2 * k];
    expect(marks.at(mid[0], mid[1])).toBe(f.rc.ramp(0).indices[3]);
    // Between the heart and the outline: the fill.
    expect(marks.at(px(s.tx) + Math.round(k / 4) + 1, mid[1])).toBe(f.rc.ramp(0).indices[1]);
  });

  it('units are blips of whole blocks, bigger than before', () => {
    const f = open();
    const { k, marks, px, py } = f.look();
    const b = blipScale(f.st.screen.dpr, k);
    const u = f.client.units.get(ENEMY)!; // a rifleman in the open
    const x = px(u.x / 4096) - 2 * b;
    const y = py(u.y / 4096) - 2 * b;
    expect(b).toBeGreaterThan(1);
    const { indices } = f.rc.ramp(1);
    expect(marks.within(x - 2 * b, y - 2 * b, x + 6 * b, y + 6 * b)).toBe(16 * b * b);
    expect(marks.within(x + b, y + b, x + 3 * b - 1, y + 3 * b - 1, [indices[2]])).toBe(4 * b * b);
  });

  it('corner brackets show what you see when you go back in, cut off at the map’s edge', () => {
    for (const at of [[500, 400], [40, 1000]] as [number, number][]) {
      const f = open({ at });
      const { g, k, frame } = f.look();
      const w = pixelFrame(f.st);
      const sx = (x: number) => g.originX + Math.round((Math.min(1024, Math.max(0, x)) * k) / 16);
      const sy = (y: number) => g.originY + Math.round((Math.min(1024, Math.max(0, y)) * k) / 16);
      const box = { x0: sx(w.x0), y0: sy(w.y0), x1: sx(w.x1) - 1, y1: sy(w.y1) - 1 };
      expect(frame.box(P.white)).toEqual(box);
      for (const x of [box.x0, box.x1]) for (const y of [box.y0, box.y1]) expect(frame.at(x, y)).toBe(P.white);
      // Open in the middle of every side, and inside.
      const [mx, my] = [Math.round((box.x0 + box.x1) / 2), Math.round((box.y0 + box.y1) / 2)];
      for (const [x, y] of [[mx, box.y0], [mx, box.y1], [box.x0, my], [box.x1, my], [mx, my]]) expect(frame.at(x, y)).toBe(-1);
      // Dark on both sides of the white, so that it shows on any ground.
      expect(frame.count(P.ink)).toBeGreaterThan(0);
    }
  });

  it('a border shows where the map ends: unknown ground is as black as what is beyond', () => {
    const f = open();
    const { g, k, frame } = f.look();
    const [x0, y0, x1, y1] = [g.originX, g.originY, g.originX + 64 * k, g.originY + 64 * k];
    for (const [x, y] of [[x0 - 1, y0 + 9], [x1, y0 + 9], [x0 + 9, y0 - 1], [x0 + 9, y1], [x0 - 1, y0 - 1], [x1, y1]]) expect(frame.at(x, y)).toBe(P.slate);
    expect(frame.at(x0, y0)).toBe(-1);
  });

  it('a smoke cloud lies over the tiles it blocks, thin enough to see what is under it, and under the units', () => {
    const f = open();
    const cloud = () => f.push((v) => {
      v.you.clouds = [{ x: 40 * 4096 + 100, y: 20 * 4096 + 4000, r: 4, until: v.tick + 200 }];
      Object.assign(v.units.find((u) => u.id === RIFLE_A)!, { x: 40.5 * 4096, y: 20.5 * 4096 });
    });
    cloud();
    cloud();
    f.frame(500); // the newest snapshot is what shows
    const { k, marks, px, py } = f.look();
    const [cx, cy, R] = [px(40.5), py(20.5), 4.5 * k];
    const n = marks.within(cx - R - k / 2, cy - R - k / 2, cx + R + k / 2, cy + R + k / 2, [P.mist]);
    expect(n / (Math.PI * R * R)).toBeGreaterThan(0.35);
    expect(n / (Math.PI * R * R)).toBeLessThan(0.65);
    expect(marks.count(P.mist)).toBe(n);
    // The corners of its square are free, its rim isn't.
    const corner = (dx: number, dy: number) => marks.within(cx + dx * 0.85 * R - k / 4, cy + dy * 0.85 * R - k / 4, cx + dx * 0.85 * R + k / 4, cy + dy * 0.85 * R + k / 4, [P.mist]);
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) expect(corner(dx, dy)).toBe(0);
    for (const [x, y] of [[cx - R + k / 2, cy], [cx + R - k / 2, cy], [cx, cy - R + k / 2], [cx, cy + R - k / 2]]) expect(marks.within(x - k / 2, y - k / 2, x + k / 2, y + k / 2, [P.mist])).toBeGreaterThan(0);
    expect(marks.at(cx, cy)).toBe(f.rc.ramp(0).indices[2]);
  });

  it('a ring of light round what a shield covers, and a dotted one where one being placed will reach (D-CLIENT-61)', () => {
    const f = open();
    /** The pixels of a ring of 7 tiles round (31.5, 31.5): it is all there is in this colour. */
    const ring = () => {
      const { k, marks, px, py } = f.look();
      const n = marks.count(P.skyLight);
      if (!n) return 0;
      const b = marks.box(P.skyLight)!;
      for (const [is, at] of [[b.x0, px(24.5)], [b.x1, px(38.5)], [b.y0, py(24.5)], [b.y1, py(38.5)]]) expect(Math.abs(is - at)).toBeLessThanOrEqual(k / 4);
      expect(marks.within(px(27), py(27), px(36), py(36), [P.skyLight])).toBe(0);
      return n;
    };
    expect(ring()).toBe(0);
    f.push((v) => (v.you.shields = [{ id: 80, owner: 1, x: 31.5 * 4096, y: 31.5 * 4096, r: 7, left: 60 }]));
    const full = ring();
    expect(full).toBeGreaterThan(100);
    f.push((v) => (v.you.shields = []));
    f.st.placement = { defId: 'shield_projector', rot: 0, lineStart: null, confirm: false, diagonal: false, ghosts: [], linePreview: [], preview: { def: 'shield_projector', tx: 30, ty: 30, w: 3, h: 3, rot: 0, tiles: new Uint8Array(9), ok: true, grid: true, reason: null } };
    expect(ring() / full).toBeGreaterThan(0.4);
    expect(ring() / full).toBeLessThan(0.6);
  });

  it('power for whoever runs on a battery, how far a node being placed reaches, and how far a Discharge goes (D-CLIENT-62)', () => {
    const f = open();
    f.client.info!.players[0].faction = 'voltwrights';
    const placing = (def: string, w: number) => ({ defId: def, rot: 0, lineStart: null, confirm: false, diagonal: false, ghosts: [], linePreview: [], preview: { def, tx: 30, ty: 30, w, h: w, rot: 0, tiles: new Uint8Array(w * w), ok: true, grid: true, reason: null } });
    /** Does all there is of this colour lie between these tiles, up to their edge (null: there is nothing)? */
    const fills = (color: number, ...want: number[]) => {
      const { k, marks, px, py } = f.look();
      const b = marks.box(color);
      return b && [b.x0 - px(want[0]), b.y0 - py(want[1]), b.x1 - px(want[2]), b.y1 - py(want[3])].every((d) => Math.abs(d) <= k / 3);
    };
    f.push((v) => {
      const node = { ...v.structures.find((s) => s.id === BARRACKS)!, def: 'power_node', w: 1, h: 1, flags: SF.OWN | SF.LIVE };
      // (The enemy's things are blue, like the line.)
      v.structures = v.structures.filter((s) => s.owner === 0);
      v.units = v.units.filter((u) => u.owner === 0);
      v.structures.push({ ...node, id: 80, tx: 26, ty: 30 }, { ...node, id: 81, tx: 35, ty: 30 }, { ...node, id: 82, def: 'capacitor_bank', tx: 30, ty: 45, w: 3, h: 3, flags: SF.OWN });
      v.units.find((u) => u.id === RIFLE_A)!.charge = 50;
    });
    expect(fills(P.sky)).toBe(null);
    f.st.selection.add(RIFLE_A);
    // One line around both, 11.2 tiles from their middles, and nothing where the one's ends in the other's.
    expect(fills(P.sky, 26.5 - 11.2, 30.5 - 11.2, 35.5 + 11.2, 30.5 + 11.2)).toBe(true);
    const { marks, px, py } = f.look();
    expect(marks.within(px(25), py(27), px(37) + 5, py(34), [P.sky])).toBe(0);
    expect(marks.count(P.sky)).toBeGreaterThan(200);
    f.st.selection.clear();
    f.st.selection.add(82);
    expect([fills(P.sky), fills(P.mist, 23.5, 38.5, 39.5, 54.5)]).toEqual([null, true]);
    f.st.selection.clear();
    f.st.placement = placing('capacitor_bank', 3);
    expect(fills(P.mist, 23.5, 23.5, 39.5, 39.5)).toBe(true);
    // Placing a node, too, shows where there is power already.
    f.push((v) => (v.structures = v.structures.filter((s) => s.id !== 80 && s.id !== 81)));
    f.st.placement = placing('power_node', 1);
    expect(fills(P.sky, 30.5 - 11.2, 30.5 - 11.2, 30.5 + 11.2, 30.5 + 11.2)).toBe(true);
    f.st.placement = null;
    expect([fills(P.sky), fills(P.mist)]).toEqual([null, null]);
  });

  it('rings are as thick as the outlines: a fresh Locator ping is solid, an old one dotted', () => {
    const f = open();
    const ping = (age: number) =>
      f.push((v) => (v.you.pings = [{ id: 1, target: 1, x: 24 * 4096, y: 46 * 4096, r: 8 * 4096, tick: v.tick - age, untilTick: v.tick + 4000, kind: 'pulse' }] as unknown as typeof v.you.pings));
    ping(0);
    const { k, marks, px, py } = f.look();
    const t = Math.round(k / 4);
    const [cx, cy, r, c] = [px(24), py(46), 8 * k, f.rc.ramp(1).indices[3]];
    // Its line from the outside in, on all four sides, at the distance it stands for.
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const line: number[] = [];
      for (let d = r - 2 * t; d <= r + 2 * t; d++) if (marks.at(cx + ux * d, cy + uy * d) === c) line.push(d);
      expect(line.length, `${ux},${uy}`).toBe(t);
      expect(line.every((d) => Math.abs(d - r) <= t), `${line} ${r}`).toBe(true);
    }
    ping(3000);
    const old = f.look().marks.within(cx - r - 2 * t, cy - r - 2 * t, cx + r + 2 * t, cy + r + 2 * t, [f.rc.ramp(1).indices[1]]);
    expect([old > 0, old % (t * t)]).toEqual([true, 0]);
  });

  it('what an ability would put up shows tile by tile, and what a unit is on its way to put up like a plan (D-CLIENT-56)', () => {
    const f = open();
    f.client.info!.players[0].faction = 'bulwark';
    const mid = (t: number) => t * 16 + 8;
    f.push((v) => {
      v.you.materials = { ...v.you.materials, copper: 1_000_000 };
      v.structures.push({ ...v.structures.find((s) => s.id === BARRACKS)!, id: 90, def: 'copper_wall', tx: 14, ty: 12, w: 1, h: 1 });
      v.units.push({ ...v.units.find((u) => u.id === RIFLE_A)!, id: 91, def: 'sapper', cast: { id: 'field_wall', x: mid(40) * 256, y: mid(20) * 256, fromX: mid(30) * 256, fromY: mid(20) * 256 } });
    });
    f.clock.t += 500;
    f.frame();
    const a = (f.st.aim = aimState({ kind: 'ship', slot: 0, relic: '', ability: factionDef('bulwark').commander.signature }));
    f.st.mode = 'aim';
    aimCheck(f.client, a, mid(14), mid(10), a.preview);
    const { k, marks, px, py } = f.look();
    const tile = (tx: number, ty: number, c: number) => marks.within(px(tx), py(ty), px(tx + 1) - 1, py(ty + 1) - 1, [c]);
    for (const ty of [8, 9, 10, 11]) expect(tile(14, ty, P.white), `${ty}`).toBe(k * k);
    expect(tile(14, 12, P.brightRed)).toBe(k * k);
    expect(tile(13, 10, P.white) + tile(15, 10, P.white)).toBe(0);
    const t = Math.round(k / 4);
    for (const ty of [19, 20, 21]) expect(tile(40, ty, f.rc.ramp(0).indices[1]), `${ty}`).toBe(k * k - (k - 2 * t) ** 2);
    expect(tile(40, 22, f.rc.ramp(0).indices[1])).toBe(0);
  });

  it('a unit that has made a wall of itself is drawn as that wall (§15.6)', () => {
    const f = open();
    const put = (flags: number, facing: number) => {
      f.push((v) => (v.units = [{ ...v.units.find((u) => u.id === RIFLE_A || u.id === 91)!, id: 91, owner: 1, def: 'rampart_walker', x: 40 * 4096 + 2048, y: 20 * 4096 + 2048, facing, flags }]));
      f.clock.t += 500;
      f.frame();
      return f.look();
    };
    const [, dark, , light] = f.rc.ramp(1).indices;
    for (const [facing, w, h] of [[4, 3, 1], [0, 1, 3]]) {
      const { k, marks, px, py } = put(UF.DEPLOYED, facing);
      const t = Math.round(k / 4);
      const [x0, y0] = [px(40 - (w >> 1)), py(20 - (h >> 1))];
      const all = marks.within(x0, y0, x0 + w * k - 1, y0 + h * k - 1, [light, dark]);
      const inner = marks.within(x0 + t, y0 + t, x0 + w * k - t - 1, y0 + h * k - t - 1, [dark]);
      expect([all, inner]).toEqual([w * h * k * k, (w * k - 2 * t) * (h * k - 2 * t)]);
      expect(marks.within(px(42), py(20), px(43) - 1, py(21) - 1) + marks.within(px(40), py(22), px(41) - 1, py(23) - 1)).toBe(0);
    }
    f.st.selection.add(91);
    const { k, marks, px, py } = put(UF.DEPLOYED, 4);
    expect(marks.within(px(39), py(20), px(39) + k - 1, py(20), [P.white])).toBe(k);
    f.st.selection.clear();
    // On the way there it is still a unit like any other.
    const way = put(UF.DEPLOYING, 4);
    expect(way.marks.within(way.px(39), way.py(20), way.px(39), way.py(21) - 1)).toBe(0);
    expect(way.marks.within(way.px(40), way.py(20), way.px(41) - 1, way.py(21) - 1, [f.rc.ramp(1).indices[2]])).toBeGreaterThan(0);
  });

  it('nothing is marked outside it', () => {
    const f = open();
    f.push((v) => {
      v.you.pings = [{ id: 1, target: 1, x: 2 * 4096, y: 3 * 4096, r: 20 * 4096, tick: v.tick, untilTick: v.tick + 400, kind: 'pulse' }] as unknown as typeof v.you.pings;
      v.you.veils = [{ owner: 0, x: 6 * 4096, y: 6 * 4096 }] as unknown as typeof v.you.veils;
      v.graceEndTick = v.tick + 4000;
    });
    const { g, k, marks } = f.look();
    const b = marks.box()!;
    expect(marks.count(f.rc.ramp(0).indices[3])).toBeGreaterThan(100);
    expect([b.x0 >= g.originX, b.y0 >= g.originY, b.x1 < g.originX + 64 * k, b.y1 < g.originY + 64 * k]).toEqual([true, true, true, true]);
  });
});
