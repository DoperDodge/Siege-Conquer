// Where a unit fires from (D-CLIENT-68): the picture of its gun says where the barrel ends, or where the glass of a lamp is that
// lightning comes out of. What shoots at aircraft holds it up at the sky (D-FAC-42).
import { describe, expect, it } from 'vitest';
import '../../index';
import { P } from '../../data/palette';
import { allUnitDefs, unitDef } from '../../data/registry';
import { projectPoint } from '../stack';
import { findFrame, unitTurretKey, type SpriteSheet } from '../types';
import { unitSheets } from '../units';

/** Those that are drawn; the others are these turned over. */
const DIRS = [12, 13, 14, 15, 0, 1, 2, 3, 4];
const gunOf = (id: string): SpriteSheet | undefined => unitSheets(unitDef(id)).find((s) => s.key === unitTurretKey(id));
/** The pixels of a picture as [x, y, color], measured from its anchor. */
function pixels(s: SpriteSheet, dir: number): [number, number, number][] {
  const { img } = findFrame(s, 'idle', dir, 0)!;
  const out: [number, number, number][] = [];
  for (let i = 0; i < img.px.length; i++) if (img.px[i] !== 255) out.push([(i % img.w) - s.anchor.x, Math.floor(i / img.w) - s.anchor.y, img.px[i]!]);
  return out;
}

describe('the muzzle', () => {
  const guns = allUnitDefs().map((d) => d.id).filter((id) => typeof gunOf(id)?.meta?.muzzleF === 'number');

  it.each(guns)("of a %s is where its gun ends in the picture, whichever way it looks", (id) => {
    const s = gunOf(id)!;
    const [f, r, z] = [s.meta!.muzzleF as number, s.meta!.muzzleR as number, s.meta!.muzzleZ as number];
    for (const dir of DIRS) {
      const px = pixels(s, dir).filter(([, , c]) => c !== P.ink);
      const at = projectPoint(dir * 64, f, r, z);
      // (Of twin barrels each ends a pixel beside it.)
      const near = Math.min(...px.map(([x, y]) => Math.max(Math.abs(x + 0.5 - at.x), Math.abs(y + 0.5 - at.y))));
      expect(near, `${id} ${dir}`).toBeLessThanOrEqual(1.6);
    }
  });

  it.each(guns.filter((id) => !gunOf(id)!.meta!.glass))('nothing of the gun of a %s is farther ahead', (id) => {
    const s = gunOf(id)!;
    const ahead = Math.max(...pixels(s, 0).filter(([, , c]) => c !== P.ink).map(([x]) => x + 0.5));
    expect(ahead).toBeLessThanOrEqual((s.meta!.muzzleF as number) + 1.6);
  });

  it('of a Rook is high up, and steeper than any gun for the ground', () => {
    const rise = (id: string) => (gunOf(id)!.meta!.muzzleZ as number);
    expect(rise('rook')).toBeGreaterThan(7);
    for (const id of ['battle_tank', 'siege_crawler', 'rampart_walker', 'tesla_tank']) expect(rise(id), id).toBeLessThan(rise('rook') - 1);
    // Seen from the side: two bright tips, higher than where the barrels leave the shield.
    const tips = pixels(gunOf('rook')!, 0).filter(([, , c]) => c === P.amber);
    expect(tips).toHaveLength(2);
    for (const [x, y] of tips) expect([x >= 4, y <= -6]).toEqual([true, true]);
  });

  it('of an Arclight is its glass, as bright as it gets; from behind it shows its copper', () => {
    const s = gunOf('arclight')!;
    const [f, z] = [s.meta!.muzzleF as number, s.meta!.muzzleZ as number];
    expect(s.meta!.glass).toBe(true);
    const at = (dir: number) => {
      const p = projectPoint(dir * 64, f, 0, z);
      return pixels(s, dir).find(([x, y]) => x === Math.floor(p.x) && y === Math.floor(p.y))?.[2];
    };
    for (const dir of [1, 2, 3, 4]) expect([P.white, P.mist, P.foam, P.aquaLight] as number[], `${dir}`).toContain(at(dir)); // (mist: white in the shade)
    const behind = pixels(s, 12).map(([, , c]) => c);
    expect(behind.filter((c) => c === P.copper || c === P.rust).length).toBeGreaterThan(15);
    expect(behind.filter((c) => c === P.white || c === P.foam)).toEqual([]);
    for (const id of ['rook', 'tesla_tank']) expect(gunOf(id)!.meta!.glass, id).toBeUndefined();
  });
});
