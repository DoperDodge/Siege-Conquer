// Units that set themselves up (§11.6, §15.6) are drawn as what they are then: a wall, a fortress. And on the way there.
import { describe, expect, it } from 'vitest';
import '../../index';
import { allUnitDefs } from '../../data/registry';
import { P } from '../../data/palette';
import type { UnitDef } from '../../data/types';
import { opaqueBounds } from '../sheet';
import { findFrame, unitDeployedKey, type SpriteSheet } from '../types';
import { unitSheets } from '../units';

const able = allUnitDefs().filter((d) => d.deploy);
const setUp = (d: UnitDef) => unitSheets(d).find((s) => s.key === unitDeployedKey(d.id))!;
/** What a frame covers, in px from the unit's middle (the right and the lower edge exclusive). */
function bounds(s: SpriteSheet, anim: string, dir: number, frame: number) {
  const b = opaqueBounds(findFrame(s, anim, dir, frame)!.img)!;
  return { x0: b.x0 - s.anchor.x, y0: b.y0 - s.anchor.y, x1: b.x1 - s.anchor.x, y1: b.y1 - s.anchor.y };
}
const [NORTH, EAST, SOUTH] = [12, 0, 4];

describe('units that set themselves up', () => {
  it('have a picture of that, and of the way there', () => {
    expect(able.map((d) => d.id)).toEqual(expect.arrayContaining(['rampart_walker', 'bastion_colossus']));
    for (const d of allUnitDefs()) {
      const s = setUp(d);
      expect(!!s, d.id).toBe(!!d.deploy);
      if (s) expect([s.kind, s.dirs, s.anims.setup >= 3, s.anims.idle], d.id).toEqual(['deployed', 16, true, 1]);
    }
  });

  it.each(able.map((d) => d.id))('%s grows with every step, whichever way it looks', (id) => {
    const s = setUp(able.find((d) => d.id === id)!);
    for (const dir of [NORTH, EAST, SOUTH]) {
      const area = [...Array(s.anims.setup).keys()].map((f) => bounds(s, 'setup', dir, f)).concat(bounds(s, 'idle', dir, 0)).map((b) => (b.x1 - b.x0) * (b.y1 - b.y0));
      for (let i = 1; i < area.length; i++) expect(area[i], `${dir}: step ${i}`).toBeGreaterThan(area[i - 1]);
    }
  });

  it('one that is a wall fills the tiles it closes, and no others', () => {
    for (const d of able.filter((x) => x.deploy!.wall)) {
      const s = setUp(d);
      const half = d.deploy!.wall! * 8;
      for (const dir of [NORTH, SOUTH]) {
        const b = bounds(s, 'idle', dir, 0);
        expect([b.x0, b.x1], `${d.id} ${dir}`).toEqual([-half, half]);
        expect(b.y1).toBeGreaterThanOrEqual(6);
        expect(b.y1).toBeLessThanOrEqual(8);
        expect(b.y0).toBeGreaterThanOrEqual(-16);
      }
      const b = bounds(s, 'idle', EAST, 0);
      expect(b.y1).toBe(half);
      expect([b.x0 >= -8, b.x0 <= -6, b.x1 >= 6, b.x1 <= 8]).toEqual([true, true, true, true]);
      expect(b.y0).toBeGreaterThanOrEqual(-half - 10); // as tall as the Bastion Walls next to it
    }
  });

  it('one with guns has them where it fires from', () => {
    for (const d of able.filter((x) => x.deploy!.guns)) {
      const s = setUp(d);
      for (const [dir, ahead, right] of [[EAST, [1, 0], [0, 1]], [SOUTH, [0, 1], [-1, 0]]] as const) {
        const { img } = findFrame(s, 'idle', dir, 0)!;
        const seen = d.deploy!.guns!.at.map(([f, r]) => {
          const [x, y] = [0, 1].map((k) => (f * ahead[k] + r * right[k]) * 16);
          return img.px[(s.anchor.y + y - (s.meta!.gunZ as number)) * img.w + s.anchor.x + x];
        });
        expect(seen, `${d.id} ${dir}`).toEqual(d.deploy!.guns!.at.map(() => P.mist));
      }
    }
  });
});
