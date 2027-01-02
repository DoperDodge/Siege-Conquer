// The zones of the Afterlife Vote on the map (docs/IDEAS.md #2, D-CLIENT-47): where the next Orbital Cache may land, for
// everybody to see, in the world and in the Tactical View, through the fog.
import '@fallpoint/shared';
import { FONT_5x7, forEachTextPixel, measureText } from '@fallpoint/shared/art/font';
import { P } from '@fallpoint/shared/data/palette';
import { FOG_SHROUD, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { BrMarks, zoneSignImage } from '../brmarks';
import { TacticalView } from '../tactical';
import { computeView } from '../view';
import { artFor, paint, renderSetup, type Painted, type RenderFixture } from './helpers';

const lib = artFor([]);
afterAll(() => lib.destroy());

/** Where the zones are (tiles; each in the middle of one). */
const SPOTS = [[20, 12], [40, 30], [30, 50]] as const;

const poll = (votes: [number, number, number], mine = -1) => (v: ViewSnapshot) => {
  v.you.vote = { until: v.tick + 600, zones: SPOTS.map(([x, y], i) => ({ x: x * 4096 + 2048, y: y * 4096 + 2048, votes: votes[i] })), mine };
  v.fog = v.fog!.slice().fill(FOG_SHROUD);
};

/** Is `text` written in `color`, in blocks of `s` px, with its middle within `dx` px of `cx` and its top in y0..y1? */
function reads(p: Painted, text: string, color: number, cx: number, y0: number, y1: number, s = 1, dx = 0): boolean {
  const lit = new Set<number>();
  forEachTextPixel(text, 0, 0, FONT_5x7, (x, y) => lit.add(y * 64 + x));
  const { w } = measureText(text);
  const at = (x: number, y: number) => {
    for (let j = 0; j < 7; j++) for (let i = 0; i < w; i++) if ((p.at(x + i * s, y + j * s) === color) !== lit.has(j * 64 + i)) return false;
    return true;
  };
  for (let y = y0; y <= y1; y++) for (let d = -dx; d <= dx; d++) if (at(cx - (w >> 1) * s + d, y)) return true;
  return false;
}

describe('the sign of a zone', () => {
  it('is its letter on ink, with its votes under it once it has some', () => {
    const none = zoneSignImage(0, 0, P.amber);
    expect([none.w, none.h]).toEqual([7, 9]);
    expect(new Set(none.px)).toEqual(new Set([P.ink, P.amber]));
    const some = zoneSignImage(2, 7, P.yellow);
    expect([some.w, some.h]).toEqual([7, 17]);
    expect(new Set(some.px)).toEqual(new Set([P.ink, P.yellow, P.white]));
    // Two digits make it wider, and the letter stays in the middle.
    const many = zoneSignImage(1, 12, P.yellow);
    expect(many.w).toBe(13);
    const row = [...many.px.subarray(many.w * 7, many.w * 8)]; // the foot of the Y
    expect(row.map((c, i) => (c === P.yellow ? i : -1)).filter((i) => i >= 0)).toEqual([6]);
  });
});

describe('in the world', () => {
  const draw = (f: RenderFixture) => {
    const m = new BrMarks();
    m.draw(f.rc);
    const p = paint(m.layer.container);
    m.destroy();
    return p;
  };
  const px = (tiles: number) => tiles * 16 + 8;

  it('brackets round each spot and its sign above, the one in the lead brighter', () => {
    const f = renderSetup(lib);
    f.push(poll([1, 3, 0]));
    const p = draw(f);
    SPOTS.forEach(([tx, ty], i) => {
      const [x, y] = [px(tx), px(ty)];
      const [color, other] = i === 1 ? [P.yellow, P.amber] : [P.amber, P.yellow];
      expect(p.within(x - 16, y - 16, x + 16, y + 16, [color]), `zone ${i}`).toBeGreaterThan(8);
      expect(p.within(x - 16, y - 16, x + 16, y + 16, [other]), `zone ${i}`).toBe(0);
      // Nothing over the spot itself: whoever stands there stays in view.
      expect(p.within(x - 8, y - 8, x + 8, y + 8), `zone ${i}`).toBe(0);
      expect(reads(p, 'XYZ'[i], color, x, y - 40, y - 20), `zone ${i}`).toBe(true);
    });
    expect(reads(p, '1', P.white, px(20), px(12) - 32, px(12) - 14)).toBe(true);
    expect(reads(p, '3', P.white, px(40), px(30) - 32, px(30) - 14)).toBe(true);
    expect(p.within(px(30) - 16, px(50) - 40, px(30) + 16, px(50) - 10, [P.white])).toBe(0);
  });

  it('nobody leads before the first vote; several can', () => {
    const f = renderSetup(lib);
    f.push(poll([0, 0, 0]));
    expect(draw(f).count(P.yellow)).toBe(0);
    f.push(poll([2, 2, 1]));
    const p = draw(f);
    expect(SPOTS.map(([tx, ty], i) => reads(p, 'XYZ'[i], P.yellow, px(tx), px(ty) - 40, px(ty) - 20))).toEqual([true, true, false]);
  });

  it('gone once it is decided', () => {
    const f = renderSetup(lib);
    f.push(poll([1, 3, 0]));
    f.push((v) => (v.you.vote = null));
    const p = draw(f);
    expect(p.count(P.yellow) + p.count(P.amber)).toBe(0);
  });
});

describe('in the Tactical View', () => {
  it('a sign on each spot, as big as the HUD writes', () => {
    const f = renderSetup(lib, { zoom: 0 });
    const t = new TacticalView();
    const look = () => {
      const { camera, screen, hudScale } = f.st;
      const g = computeView(f.rc.geom, screen.w, screen.h, camera.x, camera.y, camera.zoom, hudScale, camera.tacticalPx);
      t.draw(f.rc);
      return { p: paint(t.root.children[1] as Parameters<typeof paint>[0]), g };
    };
    f.push();
    expect(look().p.count(P.amber)).toBe(0);
    f.push(poll([1, 3, 0]));
    const { p, g } = look();
    const s = f.st.hudScale;
    expect(s).toBeGreaterThan(1);
    SPOTS.forEach(([tx, ty], i) => {
      const [x, y] = [g.originX + (tx + 0.5) * g.scale, g.originY + (ty + 0.5) * g.scale].map(Math.round);
      expect(reads(p, 'XYZ'[i], i === 1 ? P.yellow : P.amber, x, y - 12 * s, y, s, 2 * s), `zone ${i}`).toBe(true);
      expect(reads(p, '3', P.white, x, y - 4 * s, y + 8 * s, s, 2 * s), `zone ${i}`).toBe(i === 1);
    });
    f.push((v) => (v.you.vote = null));
    expect(look().p.count(P.amber)).toBe(0);
    t.destroy();
  });
});
