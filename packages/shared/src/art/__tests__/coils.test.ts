// Lightning jumps from the ball of a coil, not out of the ground under it (§15.5): the picture says how high that is.
import { describe, expect, it } from 'vitest';
import '../../index';
import { allStructureDefs, allUnitDefs } from '../../data/registry';
import { P } from '../../data/palette';
import { structureSheets } from '../structures';
import { findFrame, structureBarrelKey, structureSpriteKey, unitDeployedKey, type SpriteSheet } from '../types';
import { unitSheets } from '../units';

const LIGHT: number[] = [P.white, P.foam, P.aquaLight, P.aqua];
/** Those that are drawn; the others are these turned over. */
const DIRS = [12, 14, 0, 2, 4];
/** The pixels around that place in every picture of what it does all day: all of them of light? */
const lit = (s: SpriteSheet, anim: string, dirs: number[], x: number, y: number) =>
  dirs.every((dir) => [0, 1].every((f) => {
    const { img } = findFrame(s, anim, dir, f % s.anims[anim])!;
    return [[0, 0], [-1, 0], [0, -1], [0, 1]].every(([dx, dy]) => LIGHT.includes(img.px[(y + dy) * img.w + x + dx]));
  }));

describe('the ball of a coil', () => {
  it('is where a building with an electric turret fires from; the others have a barrel, or none', () => {
    const coils: string[] = [];
    for (const d of allStructureDefs()) {
      const sheets = structureSheets(d);
      const body = sheets.find((s) => s.key === structureSpriteKey(d.id, 0))!;
      const z = body.meta!.fireZ;
      expect(typeof z, d.id).toBe(d.turret?.damageType === 'electric' ? 'number' : 'undefined');
      if (typeof z !== 'number') continue;
      coils.push(d.id);
      // The ball is part of the building, or of what stands on it.
      const top = sheets.find((s) => s.key === structureBarrelKey(d.id)) ?? body;
      expect(lit(top, 'idle', top === body ? [0] : DIRS, d.size[0] * 8, top.anchor.y + d.size[1] * 8 - z), d.id).toBe(true);
    }
    expect(coils).toEqual(expect.arrayContaining(['arc_coil', 'tesla_coil']));
  });

  it('is where a Tesla Tank fires from once it has made a coil of itself; the others fire as they did', () => {
    for (const d of allUnitDefs().filter((x) => x.deploy)) {
      const s = unitSheets(d).find((x) => x.key === unitDeployedKey(d.id))!;
      const z = s.meta!.fireZ;
      expect(typeof z, d.id).toBe(d.id === 'tesla_tank' ? 'number' : 'undefined');
      if (typeof z === 'number') expect(lit(s, 'idle', DIRS, s.anchor.x, s.anchor.y - z)).toBe(true);
    }
  });
});
