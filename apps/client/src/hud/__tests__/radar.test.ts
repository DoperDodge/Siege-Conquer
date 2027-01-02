// What the radar shows of the ground (§18.3): terrain through the fog, and whose ground is whose (§13.1, D-CLIENT-71).
import '@fallpoint/shared';
import { CORE_TIERS, TERRAIN, structureDef } from '@fallpoint/shared';
import { FOG_LUT, MASTER_PALETTE, P, PLAYER_RAMPS } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD, FOG_VISIBLE, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { areaRadius } from '../../game/fields';
import { tinted } from '../../render/territory';
import type { DesktopLayout } from '../layout';
import type { Radar } from '../radar';
import { info, setup, struct, view } from './helpers';

const [ME, FOE] = PLAYER_RAMPS;
const rgbOf = (u: number) => ((u & 255) << 16) | (u & 0xff00) | ((u >>> 16) & 255);

/** The radar on a PC with a Comms Array, on a map of `size` tiles a side; nobody holds any ground but by `edit`. */
function radar(size: number, edit: (v: ViewSnapshot) => void) {
  const s = setup('desktop', 1920, 1080, 1, 3);
  const n = size * size;
  if (size !== 64) s.t.inits.emit({ ...info(), mapW: size, mapH: size, terrain: new Uint8Array(n), elevation: new Uint8Array(n), ore: new Uint8Array(n), oreAmount: new Uint8Array(n) });
  let tick = 10;
  const show = (change: (v: ViewSnapshot) => void) => {
    const v = view((tick += 2));
    v.units = [];
    v.structures = [struct(64, 0, 'comms_array', 34, 4, 2, 2)];
    v.fog = new Uint8Array(n).fill(FOG_VISIBLE);
    v.you.buildable = new Uint8Array(n);
    v.you.buildableVersion = tick;
    change(v);
    s.t.views.emit(v);
    s.advance(300);
    s.frame();
    s.advance(300);
    s.frame();
  };
  show(edit);
  const r = s.hud['desktop']!.sidebar['radar'] as Radar;
  expect(r.online).toBe(true);
  expect((s.hud.layout as DesktopLayout).kind).toBe('desktop');
  const { tw, th, k } = r['geom'];
  /** Palette colour of a radar pixel, without what is drawn on top (units, buildings…). */
  const at = (x: number, y: number) => MASTER_PALETTE.indexOf(rgbOf(r['base32'][y * tw + x]));
  return { s, show, at, tw, th, k, base: r['base32'] };
}

const G = TERRAIN[0].color;
/** A square of your own. */
const mine = (size: number, x0: number, y0: number, n: number) => (v: ViewSnapshot) => {
  for (let y = y0; y < y0 + n; y++) v.you.buildable!.fill(1, y * size + x0, y * size + x0 + n);
};

describe('the ground on the radar', () => {
  it('is the terrain through the fog', () => {
    const { at } = radar(64, (v) => {
      v.fog!.fill(FOG_SHROUD, 0, 64 * 20);
      v.fog!.fill(FOG_EXPLORED, 64 * 20, 64 * 40);
    });
    expect([at(5, 5), at(5, 30), at(5, 50)]).toEqual([P.ink, FOG_LUT[G], G]);
  });

  it('wears the colours of whoever holds it, with an outline', () => {
    const { at, tw } = radar(64, mine(64, 20, 20, 10));
    expect(tw).toBe(64); // a pixel per tile
    for (let y = 18; y < 32; y++) {
      for (let x = 18; x < 32; x++) {
        const inside = x >= 20 && y >= 20 && x < 30 && y < 30;
        const edge = inside && (x === 20 || y === 20 || x === 29 || y === 29);
        expect(at(x, y), `${x}, ${y}`).toBe(edge ? ME.indices[2] : inside ? tinted(G, ME, true) : G);
      }
    }
  });

  it('has its outline along the edge of the map, too', () => {
    const { at } = radar(64, (v) => (mine(64, 0, 0, 10)(v), mine(64, 54, 54, 10)(v)));
    expect([at(0, 5), at(5, 0), at(1, 1), at(63, 58), at(58, 63), at(62, 62)]).toEqual([ME.indices[2], ME.indices[2], tinted(G, ME, true), ME.indices[2], ME.indices[2], tinted(G, ME, true)]);
  });

  it('is drawn again only when something about it changes', () => {
    const r = radar(64, () => {});
    const show = (change: (v: ViewSnapshot) => void) => r.show((v) => {
      v.fog = v.you.buildable = null;
      change(v);
    });
    show(() => {});
    r.base[0] = 7;
    show((v) => void v.structures.push(struct(70, 1, 'barracks', 30, 30, 2, 3)));
    expect(r.base[0]).toBe(7);
    show((v) => void v.structures.push(struct(71, 1, 'core', 30, 30, 4, 4, { maxHp: CORE_TIERS[1]!.hp })));
    expect(r.base[0]).not.toBe(7);
  });

  it('is darker where you only remember it; where you have never been there is the outline, but no tint', () => {
    const { at } = radar(64, (v) => {
      mine(64, 20, 20, 10)(v);
      v.fog!.fill(FOG_SHROUD).fill(FOG_EXPLORED, 64 * 26);
    });
    expect([at(20, 23), at(23, 23), at(31, 23)]).toEqual([ME.indices[2], P.ink, P.ink]);
    expect([at(20, 27), at(23, 27), at(31, 27)]).toEqual([ME.indices[2], tinted(FOG_LUT[G], ME, false), FOG_LUT[G]]);
  });

  it('hatches what you are cut off from, and follows every change', () => {
    const r = radar(64, () => {});
    expect(r.at(25, 25)).toBe(G);
    /** Nothing new about the fog. */
    const show = (o: Partial<ViewSnapshot['you']>, core = false) => r.show((v) => {
      v.fog = null;
      Object.assign(v.you, o);
      if (core) v.structures.push(struct(70, 1, 'core', 30, 30, 4, 4, { maxHp: CORE_TIERS[1]!.hp }));
    });
    show({ severed: new Uint8Array(64 * 64).fill(1) });
    const line = Array.from({ length: 8 }, (_, x) => r.at(40 + x, 40));
    expect(line.filter((c) => c === ME.indices[2])).toHaveLength(2);
    expect(line.filter((c) => c === G)).toHaveLength(6);
    show({ severed: new Uint8Array(64 * 64) }, true);
    expect(r.at(32, 40)).toBe(tinted(G, FOE, true));
    show({});
    expect(r.at(32, 40)).toBe(G);
  });

  it('closes the outline however many tiles a pixel stands for', () => {
    for (const size of [96, 176, 256, 320]) {
      const { at, tw, th, k, s } = radar(size, (v) => void v.structures.push(struct(70, 1, 'core', size / 2 - 2, size / 2 - 2, 4, 4, { maxHp: CORE_TIERS[1]!.hp })));
      const r = areaRadius(s.client, 1, structureDef('core'), 1, true) / k;
      // From the middle outwards, never across a pixel of the outline: that doesn't get you out.
      const c = Math.floor(size / 2 / k);
      const seen = new Set([c * tw + c]);
      for (const i of seen) {
        const [x, y] = [i % tw, Math.floor(i / tw)];
        expect(Math.hypot(x - c, y - c), `${size}`).toBeLessThan(r + 1);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (x + dx >= 0 && y + dy >= 0 && x + dx < tw && y + dy < th && at(x + dx, y + dy) !== FOE.indices[2]) seen.add((y + dy) * tw + x + dx);
      }
      expect(seen.size, `${size}`).toBeGreaterThan(Math.PI * (r - 2) ** 2 * 0.9);
    }
  });
});
