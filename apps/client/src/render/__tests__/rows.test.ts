// What abilities put up, drawn before it stands there (§9.1, D-CLIENT-56): each piece of a row while it is aimed, and the rows
// your units are on their way to. (On the Tactical View: tactical.test.ts.)
import '@fallpoint/shared';
import { COMMANDER_FLARE, factionDef, unitDef } from '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import type { ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { aimCheck, aimState, type AimTarget } from '../../game/aim';
import { RIFLE_A } from '../../input/__tests__/helpers';
import { AimLayer, drawGhosts } from '../aim';
import { OverlayLayer } from '../overlays';
import { SpriteLayer } from '../sprites';
import { artFor, paint, renderSetup, type Painted, type RenderFixture } from './helpers';

const lib = artFor(['core', 'barracks', 'copper_wall', 'bastion_copper_wall', 'landmine', 'commander_t1'], true);
afterAll(() => lib.destroy());

const TILE = 16;
const px = (t: number) => t * TILE + 8;
const Q: AimTarget = { kind: 'ship', slot: 0, relic: '', ability: factionDef('bulwark').commander.signature };
const E: AimTarget = { kind: 'ship', slot: 0, relic: '', ability: COMMANDER_FLARE };

/** Bulwark's ship over the middle of tile (10, 10), with copper on board. */
function scene(edit?: (v: ViewSnapshot) => void): RenderFixture {
  const f = renderSetup(lib);
  f.client.info!.players[0].faction = 'bulwark';
  f.push((v) => {
    v.you.materials = { ...v.you.materials, copper: 1_000_000 };
    edit?.(v);
  });
  f.frame(500);
  return f;
}
const wallAt = (v: ViewSnapshot, tx: number, ty: number) => v.structures.push({ ...v.structures.find((s) => s.def === 'barracks')!, id: 1000 + tx * 64 + ty, def: 'copper_wall', tx, ty, w: 1, h: 1 });

/** What the aim pass draws with that power aimed at a tile's middle. */
function aim(f: RenderFixture, t: AimTarget, tx: number, ty: number, denied = 0): Painted {
  const a = (f.st.aim = aimState(t));
  f.st.mode = 'aim';
  a.denied = denied;
  aimCheck(f.client, a, px(tx), px(ty), a.preview);
  const layer = new AimLayer();
  layer.draw(f.rc);
  const p = paint(layer.layer.container);
  layer.destroy();
  return p;
}
/** What the overlay pass draws. */
function overlays(f: RenderFixture): Painted {
  const o = new OverlayLayer();
  o.draw(f.rc);
  return paint(o.layer.container);
}
/** The colour of the frame round a tile, −1 when it isn't one colour all round. */
function frame(p: Painted, tx: number, ty: number): number {
  const [x, y] = [tx * TILE, ty * TILE];
  const all = new Set<number>();
  for (let i = 0; i < TILE; i++) for (const c of [p.at(x + i, y), p.at(x + i, y + 15), p.at(x, y + i), p.at(x + 15, y + i)]) all.add(c);
  return all.size === 1 ? [...all][0] : -1;
}
const inside = (p: Painted, tx: number, ty: number) => p.within(tx * TILE + 1, ty * TILE + 1, tx * TILE + 14, ty * TILE + 14);
const column = (tx: number, ...ty: number[]) => ty.map((y) => [tx, y] as const);

describe('a row while it is aimed (render/aim.ts)', () => {
  it('shows every piece where it will stand, in a white frame', () => {
    const p = aim(scene(), Q, 14, 10);
    for (const [tx, ty] of column(14, 8, 9, 10, 11, 12)) {
      expect(frame(p, tx, ty), `${ty}`).toBe(P.white);
      expect(inside(p, tx, ty), `${ty}`).toBeGreaterThan(40);
    }
    // Nothing beside the row or at its end: no ring round the spot.
    for (const [tx, ty] of [...column(13, 9, 10, 11), ...column(15, 9, 10, 11), ...column(14, 13)]) expect(inside(p, tx, ty), `${tx} ${ty}`).toBe(0);
  });

  it('in your colours, and each covers what is behind it, in whatever order they go up', () => {
    const f = scene();
    const [own, foe] = [0, 1].map((pid) => f.rc.ramp(pid).indices.slice(1));
    const p = aim(f, Q, 14, 10);
    const row = f.st.aim!.preview.pieces;
    expect([own, foe].map((ramp) => ramp.some((c) => p.count(c) > 0))).toEqual([true, false]);
    const ghosts = (pieces: typeof row) => {
      const layer = new SpriteLayer();
      drawGhosts(f.rc, layer, pieces);
      return paint(layer.container).px;
    };
    expect(row.map((q) => q.ty)).toEqual([10, 9, 11, 8, 12]);
    expect(ghosts(row)).toEqual(ghosts([...row].sort((a, b) => a.ty - b.ty)));
  });

  it('in a red one what won\'t stand; all of it while it can\'t be used', () => {
    const p = aim(scene((v) => wallAt(v, 14, 9)), Q, 14, 10);
    expect(column(14, 8, 9, 10, 11, 12).map(([tx, ty]) => frame(p, tx, ty))).toEqual([P.white, P.brightRed, P.white, P.white, P.white]);
    const f = scene((v) => (v.you.abilities = { ...v.you.abilities, signature: 100 }));
    const q = aim(f, Q, 14, 10);
    expect(column(14, 8, 9, 10, 11, 12).map(([tx, ty]) => frame(q, tx, ty))).toEqual(Array(5).fill(P.brightRed));
    // A refused click flashes it.
    const r = aim(f, Q, 14, 10, f.rc.now);
    expect(frame(r, 14, 10)).toBe(P.white);
  });

  it('shows how far your ship reaches, and stays inside with the cursor beyond', () => {
    const f = scene();
    /** Dots of a circle round the ship, to the east and to the south. */
    const reach = (p: Painted, r: number) => [p.within(px(10 + r), px(10) - 1, px(10 + r), px(10) + 1, [P.mist]), p.within(px(10) - 1, px(10 + r), px(10) + 1, px(10 + r), [P.mist])].map((n) => n > 0);
    expect(reach(aim(f, Q, 14, 10), 8)).toEqual([true, true]);
    expect(reach(aim(f, E, 14, 10), 20)).toEqual([true, true]);
    expect(reach(aim(f, E, 14, 10), 8)).toEqual([false, false]);
    // Away from the axes that is between two pixels.
    const far = aim(f, Q, 40, 23);
    expect(f.st.aim!.preview.pieces).toHaveLength(5);
    expect(Number.isInteger(f.st.aim!.preview.x)).toBe(false);
    for (const { tx, ty } of f.st.aim!.preview.pieces) expect(frame(far, tx, ty), `${tx} ${ty}`).toBe(P.white);
    aim(f, E, 60, 23);
    expect(Number.isInteger(f.st.aim!.preview.x)).toBe(false);
  });
});

describe('rows your units are on their way to (render/overlays.ts)', () => {
  /** A Sapper sent from (20, 20) to put that up at (30, 20). */
  const sent = (ability: string, more?: (v: ViewSnapshot) => void) => scene((v) => {
    const cast = { id: ability, x: px(30) * 256, y: px(20) * 256, fromX: px(20) * 256, fromY: px(20) * 256 };
    v.units.push({ ...v.units.find((u) => u.id === RIFLE_A)!, id: 90, def: 'sapper', cast });
    more?.(v);
  });

  it('stay in sight like plans', () => {
    const p = overlays(sent('field_wall'));
    const own = renderSetup(lib).rc.ramp(0).indices[3];
    for (const [tx, ty] of column(30, 19, 20, 21)) {
      expect(p.within(tx * TILE, ty * TILE, tx * TILE + 15, ty * TILE + 15, [own]), `${ty}`).toBeGreaterThan(25);
      expect(inside(p, tx, ty), `${ty}`).toBeGreaterThan(40);
    }
    for (const [tx, ty] of [...column(29, 19, 20, 21), ...column(31, 19, 20, 21), ...column(30, 22)]) expect(inside(p, tx, ty), `${tx} ${ty}`).toBe(0);
    // A mine is one piece.
    const q = overlays(sent('field_mine'));
    expect(column(30, 19, 20, 21).map(([tx, ty]) => inside(q, tx, ty) > 10)).toEqual([false, true, false]);
  });

  it('as far as they could stand there now, and nothing for errands of other kinds', () => {
    const p = overlays(sent('field_wall', (v) => wallAt(v, 30, 21)));
    expect(column(30, 19, 20, 21).map(([tx, ty]) => inside(p, tx, ty) > 40)).toEqual([true, true, false]);
    expect(unitDef('cutthroat').abilities[0].id).toBe('heist');
    const f = sent('heist');
    f.push((v) => (v.units.find((u) => u.id === 90)!.def = 'cutthroat'));
    expect(inside(overlays(f), 30, 20)).toBe(0);
  });
});
