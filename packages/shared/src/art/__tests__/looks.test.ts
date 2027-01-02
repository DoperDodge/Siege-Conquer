// Every unit can be told from every other at a glance (§19.3), and a faction's own things look like nothing anybody
// else has (§15 "Silhouettes").
import { describe, expect, it } from 'vitest';
import '../../index';
import { FACTION_CONTENT } from '../../data/factions/content';
import { allStructureDefs, allUnitDefs, structureDef } from '../../data/registry';
import type { StructureDef, UnitDef } from '../../data/types';
import { buildingPosts } from '../factions';
import { countWhere } from '../image';
import { structureSheets } from '../structures';
import type { SpriteSheet } from '../types';
import { unitSheets } from '../units';

const SIDE = 96;
const MID = SIDE / 2;

/** Pictures of something standing still, one per direction, all with the anchor at the same place: [x, y] → color. */
function pictures(sheets: SpriteSheet[]): Uint8Array[] {
  const [body, turret] = [sheets[0], sheets.find((s) => s.kind === 'turret')];
  const anim = Object.keys(body.anims)[0];
  return body.frames
    .filter((f) => f.anim === anim && f.frame === 0)
    .map((f) => {
      const px = new Uint8Array(SIDE * SIDE).fill(255);
      const put = (s: SpriteSheet, dir: number) => {
        const { img } = s.frames.find((g) => g.dir === dir && g.frame === 0)!;
        for (let y = 0; y < img.h; y++) {
          for (let x = 0; x < img.w; x++) if (img.px[y * img.w + x] !== 255) px[(y - s.anchor.y + MID) * SIDE + x - s.anchor.x + MID] = img.px[y * img.w + x];
        }
      };
      put(body, f.dir);
      if (turret) put(turret, f.dir);
      return px;
    });
}

/** How much two things differ, 0..1: of the pixels either of them covers, how many are different, and how many only one of them has. */
function differ(a: Uint8Array[], b: Uint8Array[]): { look: number; outline: number } {
  if (a.length !== b.length) return { look: 1, outline: 1 };
  let [any, other, only] = [0, 0, 0];
  a.forEach((pa, k) => {
    for (let i = 0; i < pa.length; i++) {
      const [p, q] = [pa[i], b[k][i]];
      if (p === 255 && q === 255) continue;
      any++;
      if (p !== q) other++;
      if ((p === 255) !== (q === 255)) only++;
    }
  });
  return { look: other / any, outline: only / any };
}

const looks = allUnitDefs().map((d: UnitDef) => ({ id: d.id, px: pictures(unitSheets(d)) }));
const own = new Set(FACTION_CONTENT.flatMap((c) => c.units ?? []).map((d) => d.id));

describe('looks', () => {
  it('no two units look the same', () => {
    const twins: string[] = [];
    looks.forEach((a, i) => {
      for (const b of looks.slice(i + 1)) if (differ(a.px, b.px).look < 0.1) twins.push(`${a.id} = ${b.id}`);
    });
    expect(twins).toEqual([]);
  });

  it.each([...own])('%s is told from everybody else at a glance, by its outline too', (id) => {
    const me = looks.find((l) => l.id === id)!;
    const near = looks.filter((l) => l !== me).filter((l) => {
      const { look, outline } = differ(me.px, l.px);
      return look < 0.3 || outline < 0.1;
    });
    expect(near.map((l) => l.id)).toEqual([]);
  });

  const built = FACTION_CONTENT.flatMap((c) => c.structures ?? []).map((d) => d.id);
  it.each(built)('%s is more than a box with its initials, and shows whose it is', (id) => {
    const d = structureDef(id)!;
    const sheets = structureSheets(d);
    const box = structureSheets({ ...d, id: 'any_other', flags: [] } as StructureDef);
    expect(differ(pictures(sheets), pictures(box)).look).toBeGreaterThan(0.3);
    const { img } = sheets[0].frames[0];
    const all = countWhere(img, (c) => c !== 255);
    expect(countWhere(img, (c) => c >= 64 && c < 68) / all).toBeGreaterThan(0.08);
  });
});

describe('infantry on buildings (§11.9)', () => {
  const room = allStructureDefs().filter((d) => d.garrison);

  it('every building has a place for each it has room for, and no other building has any', () => {
    expect(room.length).toBeGreaterThan(3);
    for (const d of allStructureDefs()) expect(buildingPosts(d.id)?.at.length, d.id).toBe(d.garrison);
  });

  it('they stand on it, apart from each other', () => {
    for (const d of room) {
      const posts = buildingPosts(d.id)!;
      const sheet = structureSheets(d)[0];
      const { img } = sheet.frames[0];
      posts.at.forEach(([x, y, dir], i) => {
        expect([x >= 3 && x <= 16 * d.size[0] - 3, y >= 0 && y <= 16 * d.size[1]], `${d.id} #${i}`).toEqual([true, true]);
        // The first row below what shows of them is the building's: the floor, or the parapet in front of them.
        const floor = img.px[(y + 1 - posts.hidden + sheet.anchor.y) * img.w + x];
        expect(floor === undefined || floor === 255, `${d.id} #${i}`).toBe(false);
        expect([dir, y - 10 + sheet.anchor.y >= -2], `${d.id} #${i}`).toEqual([dir & 7, true]);
        for (const [qx, qy] of posts.at.slice(i + 1)) expect(Math.max(Math.abs(x - qx), Math.abs(y - qy)), `${d.id} #${i}`).toBeGreaterThanOrEqual(6);
      });
    }
  });
});
