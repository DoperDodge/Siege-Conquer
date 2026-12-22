// The post-match maps' pictures (§3.3, §13.1, D-CLIENT-36): who holds what in the owner's shades, land changing hands,
// a pin per base and a cross where one fell; drops glowing by how long they lasted.
import { T } from '@fallpoint/shared';
import { createImage, type IndexedImage } from '@fallpoint/shared/art/index';
import { MASTER_PALETTE, P, PLAYER_RAMPS, TRANSPARENT, luma } from '@fallpoint/shared/data/palette';
import { describe, expect, it } from 'vitest';
import { basesOf, conquestOf, dropSpots, resultRows } from '../../../game/postmatch';
import { framesOf, makeResults, type MadeMatch } from '../../../game/__tests__/results';
import { HEAT, barSec, barX, drawBases, drawDrops, groundOf, paintConquest, pinImage, shareBar, timeBar } from '../maps';

function made(m: MadeMatch) {
  const { info, sum } = makeResults(m);
  const rows = resultRows(sum, info);
  const c = conquestOf(sum);
  const spots = dropSpots(rows);
  return { info, sum, rows, c, spots, ground: groundOf(info, c.cell, c.w, c.h) };
}
const ramps = PLAYER_RAMPS;
const at = (img: IndexedImage, x: number, y: number) => img.px[y * img.w + x];
const has = (img: IndexedImage, c: number) => img.px.includes(c);

/** 'a' holds the left, 'b' the right; then 'a' takes a column and 'b' is gone. */
const WAR: MadeMatch = {
  sec: 120,
  map: { w: 8, h: 5 },
  players: [{ placement: 1, stats: { dropX: 1, dropY: 2 } }, { placement: 2, fell: 90, stats: { dropX: 6, dropY: 2 } }],
  timelapse: framesOf(
    { sec: 0, rows: ['aaa..bbb', 'aaa..bbb', 'aaa..bbb', 'aaa..bbb', 'aaa..bbb'] },
    { sec: 60, rows: ['aaaaa...', 'aaaaa...', 'aaaaa...', 'aaaaa...', 'aaaaa...'] },
  ),
};

describe('ground', () => {
  it('is darker than the map, with water in blue', () => {
    const { info } = makeResults({ sec: 60, players: [{ placement: 1 }, { placement: 2 }], map: { w: 4, h: 1 } });
    info.terrain.set([T.Dirt, T.ShallowWater, T.DeepWater, T.Cliff]);
    const g = groundOf(info, 1, 4, 1);
    expect(luma(MASTER_PALETTE[g.dim[0]])).toBeLessThan(90);
    expect([g.dim[1], g.dim[2]]).toEqual([P.indigo, P.navy]);
    expect(g.level[0]).toBeGreaterThanOrEqual(g.level[3]);
  });

  it('takes one look per cell on big maps', () => {
    const { info } = makeResults({ sec: 60, players: [{ placement: 1 }, { placement: 2 }], map: { w: 9, h: 6 } });
    const g = groundOf(info, 2, 5, 3);
    expect(g.dim).toHaveLength(15);
    expect(g.dim.every((c) => c !== undefined && c < 64)).toBe(true);
  });
});

describe('conquest map', () => {
  const paint = (sec: number, flash: boolean) => {
    const { c, ground } = made(WAR);
    const out = createImage(c.w, c.h);
    paintConquest(out, ground, c, sec, ramps, flash);
    return { out, ground, c };
  };

  it('opens on the bare map', () => {
    const { out, ground, c } = paint(-1000, true);
    expect(c.sec[0]).toBeLessThan(0);
    expect([...out.px]).toEqual([...ground.dim]);
  });

  it('tints the land in its owner’s shades inside a light border', () => {
    const { out, ground } = paint(0, true);
    const own = (x: number, y: number, p: number) => ramps[p].indices.indexOf(at(out, x, y));
    // Borders face other owners and empty land, not the edge of the map.
    expect([0, 1, 2].map((x) => own(x, 2, 0))).toEqual([ground.level[2 * 8], ground.level[2 * 8 + 1], 3]);
    expect([5, 6, 7].map((x) => own(x, 2, 1))).toEqual([3, ground.level[2 * 8 + 6], ground.level[2 * 8 + 7]]);
    expect(at(out, 3, 2)).toBe(ground.dim[2 * 8 + 3]);
  });

  it('lights up land as it changes hands, and leaves embers where a base falls', () => {
    const seen = new Set<number>();
    for (let s = 0; s <= 60; s += 1) for (const v of paint(s, true).out.px) seen.add(v);
    expect(seen.has(P.white)).toBe(true);
    expect(seen.has(P.orange)).toBe(true);
    const calm = new Set<number>();
    for (let s = 0; s <= 60; s += 1) for (const v of paint(s, false).out.px) calm.add(v);
    expect(calm.has(P.white)).toBe(false);
    expect(calm.has(P.orange)).toBe(false);
  });

  it('ends exactly on the last frame', () => {
    const { out, ground } = paint(60, true);
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 8; x++) {
        if (x < 5) expect(ramps[0].indices).toContain(at(out, x, y));
        else expect(at(out, x, y)).toBe(ground.dim[y * 8 + x]);
      }
    }
    expect([...paint(5000, true).out.px]).toEqual([...out.px]);
  });

  it('shows only the ground when nothing was recorded', () => {
    const { c, ground } = made({ sec: 0, players: [{ placement: 1 }, { placement: 2 }] });
    const out = createImage(c.w, c.h);
    paintConquest(out, ground, c, 0, ramps, true);
    expect([...out.px]).toEqual([...ground.dim]);
  });
});

describe('bases', () => {
  it('pins a base while it stands and crosses it out once it fell', () => {
    const { c, spots } = made(WAR);
    const bases = basesOf(c, spots);
    const draw = (k: number, focus = 0) => drawBases(160, 100, 20, bases[k], [1, 2], ramps, focus);
    expect(draw(0).px.every((v) => v === TRANSPARENT)).toBe(true);
    // Cell (1,2) at 20 px a cell: the pin's tip is in the middle of it, inside the pin's outline.
    const both = draw(1);
    expect(at(both, 30, 49)).toBe(ramps[0].indices[1]);
    expect(at(both, 130, 49)).toBe(ramps[1].indices[1]);
    const after = draw(2);
    expect(at(after, 30, 49)).toBe(ramps[0].indices[1]);
    for (const [dx, dy] of [[0, 0], [-2, -2], [2, 2], [-2, 2], [2, -2]]) expect(at(after, 130 + dx, 50 + dy)).toBe(ramps[1].indices[2]);
    expect(at(after, 131, 50)).toBe(P.ink);
  });

  it('keeps pins inside the picture and draws the picked player’s last', () => {
    const near = [{ id: 0, x: 0, y: 0, up: true }, { id: 1, x: 0, y: 0, up: true }];
    const own = pinImage(1, ramps[0], false);
    const img = drawBases(60, 60, 4, near, [1, 2], ramps, 1);
    expect(has(img, ramps[1].indices[2])).toBe(true);
    expect(has(img, ramps[0].indices[2])).toBe(false); // fully behind the picked one
    expect(has(drawBases(60, 60, 4, near, [1, 2], ramps, -1), ramps[0].indices[2])).toBe(true); // first place in front
    expect(own.h).toBeLessThan(24);
  });
});

describe('under the map', () => {
  it('turns moments into places on the slider and back', () => {
    for (const w of [96, 131, 200]) {
      expect(barX(w, -40, 760, -40)).toBeLessThan(barX(w, -40, 760, 0));
      expect(barX(w, -40, 760, 9999)).toBe(barX(w, -40, 760, 760));
      expect(barSec(w, -40, 760, -5)).toBe(-40);
      expect(barSec(w, -40, 760, w)).toBe(760);
      for (const sec of [0, 133, 400, 700]) expect(Math.abs(barSec(w, -40, 760, barX(w, -40, 760, sec)) - sec)).toBeLessThan(800 / (w - 5));
    }
    expect(barX(100, 0, 0, 0)).toBe(2);
  });

  it('shows how far the timelapse is, and who fell when', () => {
    const img = timeBar(105, 0, 100, 50, [{ sec: 20, color: P.sky }, { sec: 100, color: P.lime }]);
    const row = 5;
    expect([at(img, 10, row), at(img, 80, row)]).toEqual([P.yellow, P.slate]);
    expect(at(img, 52, row)).toBe(P.white);
    expect(at(img, barX(105, 0, 100, 20), 1)).toBe(P.sky);
    expect(at(img, barX(105, 0, 100, 100), 1)).toBe(P.lime);
    // The thumb stays inside at both ends.
    for (const now of [0, 100]) expect(timeBar(105, 0, 100, now, []).px.filter((v) => v === P.white)).toHaveLength(21);
  });

  it('gives everyone their part of the bar, slivers included, with a gap between neighbours', () => {
    const img = shareBar(102, [50, 0, 20, 0.2], [P.red, P.sky, P.lime, P.orange]);
    const row = Array.from({ length: 102 }, (_, x) => at(img, x, 3));
    const n = (c: number) => row.filter((v) => v === c).length;
    expect([n(P.red), n(P.sky), n(P.lime), n(P.orange)]).toEqual([49, 0, 19, 1]);
    expect(row[50]).toBe(P.ink);
    expect(n(P.night)).toBe(29);
    const full = shareBar(60, [60, 40], [P.red, P.sky]);
    expect(at(full, 59, 3)).toBe(P.ink);
    expect(at(full, 0, 3)).toBe(P.ink);
  });
});

describe('drops map', () => {
  const m = made({
    sec: 800,
    map: { w: 40, h: 40 },
    players: [
      { placement: 1, stats: { dropX: 8, dropY: 8 } },
      { placement: 3, fell: 100, stats: { dropX: 32, dropY: 8 } },
      { placement: 2, fell: 500, stats: { dropX: 20, dropY: 32 } },
    ],
  });
  const draw = (focus: number) => drawDrops({ w: 160, h: 160, scale: 4, spots: m.spots, radius: 7, matchSec: 800, focus, ramps });

  it('has a heat scale that only gets lighter', () => {
    const l = HEAT.map((c) => luma(MASTER_PALETTE[c]));
    for (let i = 1; i < l.length; i++) expect(l[i]).toBeGreaterThan(l[i - 1]);
  });

  it('glows hottest where someone stood to the end, coldest where someone fell early', () => {
    const img = draw(-1);
    // Below each drop, clear of its pin.
    const near = (x: number, y: number) => {
      const c = new Set<number>();
      for (let dy = 3; dy < 12; dy++) for (let dx = -8; dx <= 8; dx++) c.add(at(img, x * 4 + dx, y * 4 + dy));
      c.delete(TRANSPARENT);
      return [...c];
    };
    expect(near(8, 8)).toEqual([HEAT[5]]);
    expect(near(32, 8)).toEqual([HEAT[0]]);
    expect(near(20, 32)).toEqual([HEAT[3]]);
    expect(at(img, 80, 20)).toBe(TRANSPARENT);
  });

  it('points the pins at the drops', () => {
    const img = draw(-1);
    expect(at(img, 32, 31)).toBe(ramps[0].indices[1]);
    expect(at(img, 32, 32)).toBe(P.ink);
    expect(at(img, 128, 31)).toBe(ramps[1].indices[1]);
  });

  it('runs a line to the closest rival’s drop with the distance, for the picked player only', () => {
    expect(has(draw(0), P.white)).toBe(true);
    const plain = draw(-1);
    const mid = (img: IndexedImage) => at(img, 80, 32);
    expect(mid(plain)).toBe(TRANSPARENT);
    expect([P.white, P.ink]).toContain(mid(draw(0)));
  });

  it('draws nothing over the ground when nobody landed', () => {
    const img = drawDrops({ w: 40, h: 40, scale: 4, spots: [], radius: 7, matchSec: 10, focus: 0, ramps });
    expect(img.px.every((v) => v === TRANSPARENT)).toBe(true);
  });
});

describe('pins', () => {
  it('carry the place in ink or white, whichever reads better, and a white ring when picked', () => {
    ramps.forEach((r) => {
      const img = pinImage(12, r, false);
      const fill = luma(MASTER_PALETTE[r.indices[2]]);
      expect(has(img, fill > 125 ? P.ink : P.white)).toBe(true);
      const picked = pinImage(12, r, true);
      expect(picked.px.filter((v) => v === P.white).length).toBeGreaterThan(img.px.filter((v) => v === P.white).length + 20);
    });
    // A tip in the middle, whatever the number.
    for (const n of [0, 1, 10]) expect(pinImage(n, ramps[0], false).w % 2).toBe(1);
  });
});
