// The Overcharge Surge on the map (docs/IDEAS.md #1, D-CLIENT-45): light and lightning over the Derrick that is about to
// pay more or does, in the world and in the Tactical View, through the fog and whoever holds it.
import '@fallpoint/shared';
import { P, TRANSPARENT } from '@fallpoint/shared/data/palette';
import { FOG_SHROUD, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { ARC_FRAMES, ARC_PAD, BrMarks, surgeArcsImage } from '../brmarks';
import { TacticalView } from '../tactical';
import { computeView } from '../view';
import { artFor, paint, renderSetup, type RenderFixture } from './helpers';

const lib = artFor([]);
afterAll(() => lib.destroy());

const TILE = 16;
const AT = { tx: 20, ty: 12, w: 2, h: 2 };
const X = AT.tx * TILE;
const Y = AT.ty * TILE;
const LIGHTS = [P.violet, P.lavender];

/** Announced 30 s ahead, just begun, or just over. */
const surge = (stage: 'soon' | 'on' | 'over') => (v: ViewSnapshot) => {
  const from = v.tick + (stage === 'soon' ? 600 : stage === 'on' ? 0 : -1800);
  v.you.surge = { ...AT, from, until: from + 1800 };
  v.fog = v.fog!.slice().fill(FOG_SHROUD);
};

/** What is drawn at a few moments of two seconds. */
function moments<T>(f: RenderFixture, look: () => T): T[] {
  const out: T[] = [];
  for (let i = 0; i < 24; i++) {
    f.frame(90);
    out.push(look());
  }
  return out;
}

describe('the lightning', () => {
  it('jumps about: every frame differs, stays round the Derrick and ends at its tip, its pad or its edge', () => {
    const seen = new Set<string>();
    for (let i = 0; i < ARC_FRAMES; i++) {
      const img = surgeArcsImage(i);
      expect([img.w, img.h]).toEqual([32 + 2 * ARC_PAD, 32 + 2 * ARC_PAD]);
      const lit = [...img.px].filter((c) => c !== TRANSPARENT);
      expect(lit.length).toBeGreaterThan(15);
      expect(lit.length).toBeLessThan(160); // thin: the Derrick stays in view
      expect(lit.every((c) => c === P.white || LIGHTS.includes(c as never))).toBe(true);
      seen.add(img.px.join());
    }
    expect(seen.size).toBe(ARC_FRAMES);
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

  it('nothing without one, and nothing once it is over', () => {
    const f = renderSetup(lib);
    f.push();
    expect(draw(f).count(P.lavender)).toBe(0);
    f.push(surge('over'));
    expect(draw(f).count(P.lavender)).toBe(0);
  });

  it('announced: a blinking light, brackets closing in, and a spark now and then; under way: light and lightning all the time', () => {
    for (const stage of ['soon', 'on'] as const) {
      const f = renderSetup(lib);
      f.push(surge(stage));
      const rows = moments(f, () => {
        const p = draw(f);
        return {
          column: p.within(X + 14, Y - 50, X + 18, Y - 8, LIGHTS) > 20,
          brackets: p.within(X - 14, Y - 14, X + 46, Y + 46, [P.lavender]) > 0,
          arcs: p.within(X + 2, Y + 2, X + 29, Y + 29, [P.white]) > 0,
          bolt: p.within(X + 8, Y - 80, X + 24, Y - 55, [P.white]) > 5,
        };
      });
      const share = (k: keyof (typeof rows)[0]) => rows.filter((r) => r[k]).length / rows.length;
      expect(share('brackets')).toBe(1);
      expect(share('bolt'), stage).toBe(1);
      if (stage === 'on') expect([share('column'), share('arcs')].map((s) => s > 0.6)).toEqual([true, true]);
      else {
        expect(share('column')).toBeGreaterThan(0.3);
        expect(share('column')).toBeLessThan(0.7);
        expect(share('arcs')).toBeGreaterThan(0);
        expect(share('arcs')).toBeLessThan(0.4);
      }
    }
  });

  it('with less flashing the light stays on and the lightning is slow', () => {
    const f = renderSetup(lib);
    f.st.settings.reduceFlashing = true;
    f.push(surge('soon'));
    expect(moments(f, () => draw(f).within(X + 14, Y - 50, X + 18, Y - 8, LIGHTS) > 20).every(Boolean)).toBe(true);
    f.push(surge('on'));
    const arcs = moments(f, () => {
      const p = draw(f);
      return [...Array(28 * 28).keys()].map((i) => p.at(X + 2 + (i % 28), Y + 2 + Math.floor(i / 28))).join();
    });
    expect(new Set(arcs).size).toBeLessThanOrEqual(6); // in 2.2 s
    expect(new Set(arcs).size).toBeGreaterThan(1);
  });
});

describe('in the Tactical View', () => {
  it('frames the Derrick, blinking', () => {
    const f = renderSetup(lib, { zoom: 0 });
    const t = new TacticalView();
    const look = () => {
      const { camera, screen, hudScale } = f.st;
      computeView(f.rc.geom, screen.w, screen.h, camera.x, camera.y, camera.zoom, hudScale, camera.tacticalPx);
      t.draw(f.rc);
      return paint(t.root.children[1] as Parameters<typeof paint>[0]); // without the terrain
    };
    f.push();
    expect(look().count(P.lavender)).toBe(0);
    f.push(surge('soon'));
    const soon = moments(f, () => look().count(P.lavender));
    expect(Math.min(...soon)).toBeGreaterThan(0);
    expect(Math.max(...soon)).toBeGreaterThan(Math.min(...soon));
    f.push(surge('over'));
    expect(look().count(P.lavender)).toBe(0);
    t.destroy();
  });
});
