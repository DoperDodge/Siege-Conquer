// Sprite plumbing and the entity pass (§21.7 steps 3–4): pooling, y-sorting, culling, marks, dithered textures.
import '@fallpoint/shared';
import { generateArt, structureSpriteKey, unitSpriteKey } from '@fallpoint/shared/art/index';
import { PLAYER_RAMPS, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { UF } from '@fallpoint/shared/net/index';
import type { StructureView, UnitView } from '@fallpoint/shared/net/index';
import { Texture } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { ArtLibrary } from '../../assets/art';
import type { GameClient } from '../../game/client';
import type { ClientState } from '../../game/state';
import { CoreBlasts, FxClock } from '../blast';
import { Garrisons } from '../garrison';
import { ArtKeys, MarkList, RingCache, type RenderCtx } from '../context';
import { EntityLayers } from '../entities';
import { DitherCache, FrameCache, SortedDraw, SpriteLayer, Swatches, ditherMask } from '../sprites';
import { createViewGeom } from '../view';

const lib = new ArtLibrary(generateArt({ only: new Set(['rifleman', 'battle_tank', 'barracks']), cameos: false, terrain: false, fx: false, icons: false }));

function unit(id: number, def: string, x: number, y: number, flags = 0): UnitView {
  return { id, owner: 0, def, x: x * 256, y: y * 256, facing: 4, turret: 0, hp: 50, maxHp: 100, rank: 0, flags, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0, cast: null, charge: -1 };
}

function makeCtx(units: UnitView[], structures: StructureView[]): RenderCtx {
  const uMap = new Map(units.map((u) => [u.id, u]));
  const sMap = new Map(structures.map((s) => [s.id, s]));
  const client = {
    view: { units, structures, ghosts: [], pickups: [], projectiles: [], you: { beams: [] } },
    units: uMap,
    structures: sMap,
    info: { mapW: 64, mapH: 64 },
    interpolatedPos(id: number, _now: number, out: { x: number; y: number }) {
      const u = uMap.get(id);
      if (!u) return null;
      out.x = u.x / 256;
      out.y = u.y / 256;
      return out;
    },
    displayFacing: (u: UnitView) => u.facing,
    renderTick: () => 0,
  } as unknown as GameClient;
  return {
    client,
    st: {} as ClientState,
    lib,
    frames: new FrameCache(lib),
    dither: new DitherCache(lib),
    swatch: new Swatches(),
    rings: new RingCache(),
    art: new ArtKeys(lib),
    marks: new MarkList(),
    geom: createViewGeom(),
    cull: { x0: 0, y0: 0, x1: 400, y1: 300 },
    now: 1000,
    fx: new FxClock(),
    blasts: new CoreBlasts(),
    garrisons: new Garrisons(),
    ramp: () => PLAYER_RAMPS[1],
  };
}

describe('SortedDraw', () => {
  it('flushes by ground y, keeping queue order for equal y', () => {
    const t = [Texture.WHITE, Texture.EMPTY, Texture.WHITE];
    const d = new SortedDraw();
    const layer = new SpriteLayer();
    d.begin();
    d.add(t[0], 1, 1, 1, 1, 50);
    d.add(t[1], 2, 2, 1, 1, 10);
    d.add(t[2], 3, 3, 2, 3, 10);
    layer.begin();
    d.flush(layer);
    layer.end();
    const xs = layer.container.children.filter((c) => c.visible).map((c) => c.position.x);
    expect(xs).toEqual([2, 3, 1]);
    const third = layer.container.children[1];
    expect([third.scale.x, third.scale.y]).toEqual([2, 3]);
    // Next frame with fewer commands hides the pooled tail.
    layer.begin();
    layer.next();
    layer.end();
    expect(layer.container.children.filter((c) => c.visible).length).toBe(1);
    expect(layer.count).toBe(1);
  });
});

describe('ditherMask', () => {
  it('keeps level/16 of the pixels in a Bayer pattern', () => {
    const img = { w: 8, h: 8, px: new Uint8Array(64).fill(5) };
    const n = (l: number) => ditherMask(img, l).px.filter((v) => v !== TRANSPARENT).length;
    expect(n(0)).toBe(0);
    expect(n(8)).toBe(32);
    expect(n(16)).toBe(64);
  });
});

describe('ArtKeys', () => {
  it('classifies unit art and finds turrets / die animations', () => {
    const art = new ArtKeys(lib);
    const r = art.unit('rifleman')!;
    expect(r.blip).toBe('infantry');
    expect(r.die).toBe(true);
    expect(r.body).toBe(unitSpriteKey('rifleman'));
    const t = art.unit('battle_tank')!;
    expect(t.blip).toBe('vehicle');
    expect(t.turret).not.toBeNull();
    expect(t.box.x1).toBeGreaterThan(t.box.x0);
    expect(art.unit('nope')).toBeNull();
    const b = art.struct('barracks')!;
    expect(b.keys[0]).toBe(structureSpriteKey('barracks', 0));
    expect(b.overhang[0]).toBeGreaterThanOrEqual(0);
  });
});

describe('EntityLayers', () => {
  it('draws culled, y-sorted units (turret right after its hull) and records marks', () => {
    const units = [unit(1, 'rifleman', 100, 120, UF.MOVING), unit(2, 'battle_tank', 150, 60), unit(3, 'rifleman', 900, 900)];
    const structures: StructureView[] = [
      { id: 10, owner: 0, def: 'barracks', tx: 2, ty: 2, w: 2, h: 3, rot: 0, state: 'active', progress: 1000, hp: 1200, maxHp: 1200, flags: 0, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 0, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest' },
    ];
    const ctx = makeCtx(units, structures);
    ctx.marks.begin();
    const e = new EntityLayers();
    e.draw(ctx);
    expect(e.drawn).toBe(3); // unit 3 is culled
    const ids = ctx.marks.items.slice(0, ctx.marks.n).map((m) => m.id);
    expect(new Set(ids)).toEqual(new Set([1, 2, 10]));
    // Ground order: tank (y 60) hull + turret, barracks (bottom y 79), rifleman (y 120).
    const vis = e.ground.container.children.filter((c) => c.visible);
    expect(vis.length).toBe(4);
    const lastY = vis[vis.length - 1].position.y;
    expect(lastY).toBeGreaterThan(vis[0].position.y);
    const m = ctx.marks.items.find((x) => x.id === 10)!;
    expect(m.y1).toBe(5 * 16);
    expect(m.y0).toBeLessThanOrEqual(2 * 16);
    e.destroy();
    ctx.dither.destroy();
    ctx.swatch.destroy();
  });
});
