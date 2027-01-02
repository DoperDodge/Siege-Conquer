// Units that have set themselves up (§11.6, §15.6): a Rampart Walker is drawn as the wall it closes, a Bastion Colossus as its
// fortress, a Tesla Tank as a coil (§15.5), and all of them on the way there and back.
import '@fallpoint/shared';
import { unitDef } from '@fallpoint/shared';
import { createImage, findFrame, resolveDir, setPx, unitDeployedKey } from '@fallpoint/shared/art/index';
import { UF, type UnitView, type ViewEvent, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { RIFLE_A, RIFLE_B } from '../../input/__tests__/helpers';
import type { ArtLibrary } from '../../assets/art';
import { ArtKeys } from '../context';
import { CACHE_SHAKE, EffectsLayer } from '../effects';
import { EntityLayers } from '../entities';
import { artFor, paint, renderSetup, type Painted, type RenderFixture } from './helpers';

const lib = artFor(['rampart_walker', 'bastion_colossus', 'tesla_tank', 'rifleman'], true);
afterAll(() => lib.destroy());

const ID = 70;
const [EAST, SOUTH, WEST, NORTH] = [0, 4, 8, 12];
const [UNFOLDS, SET_UP, FOLDS] = [UF.DEPLOYING, UF.DEPLOYED, UF.DEPLOYED | UF.DEPLOYING];
/** The middle of tile (30, 30), px. */
const MID = 30 * 16 + 8;
const sub = (px: number) => px * 256;

interface Scene {
  f: RenderFixture;
  layer: EntityLayers;
  /** `n` ticks go by with the unit like that; what is drawn at the end. */
  go(flags: number, n?: number, o?: Partial<UnitView>): Painted;
}

/** A unit alone in the middle of tile (30, 30), and whoever else `more` puts there. */
function scene(def: string, facing: number, more?: (v: ViewSnapshot, base: UnitView) => void): Scene {
  const f = renderSetup(lib);
  const layer = new EntityLayers();
  const base = f.client.view!.units.find((u) => u.id === RIFLE_A)!;
  // The clock of the picture settles two ticks behind the newest view.
  for (const ticks of [20, 1, 1]) f.push(undefined, ticks);
  return {
    f,
    layer,
    go(flags, n = 1, o = {}) {
      for (let i = 0; i < n; i++) {
        f.push((v) => {
          v.units = [{ ...base, id: ID, def, x: sub(MID), y: sub(MID), facing, turret: facing, flags, ...o }];
          more?.(v, base);
        });
        layer.track(f.rc);
        layer.draw(f.rc);
      }
      return paint(layer.ground.container);
    },
  };
}

/** What is painted within 40 px of the unit's middle, relative to it (x1, y1 exclusive). */
function box(p: Painted): { x0: number; y0: number; x1: number; y1: number } {
  const b = { x0: 99, y0: 99, x1: -99, y1: -99 };
  for (let y = -40; y < 40; y++) {
    for (let x = -40; x < 40; x++) {
      if (p.at(MID + x, MID + y) < 0) continue;
      Object.assign(b, { x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x + 1), y1: Math.max(b.y1, y + 1) });
    }
  }
  return b;
}

/** Which step of setting itself up is on the screen: 0 and up on the way, 'up' when it is, null while it's an ordinary unit. */
function step(p: Painted, def: string, facing: number): number | 'up' | null {
  const s = lib.sheet(unitDeployedKey(def))!;
  const shown = (anim: string, frame: number) => {
    const { img } = findFrame(s, anim, facing, frame)!;
    let [same, all] = [0, 0];
    for (let y = 0; y < img.h; y++) {
      for (let x = 0; x < img.w; x++) {
        const there = p.at(MID + x - s.anchor.x, MID + y - s.anchor.y) >= 0;
        if (there || img.px[y * img.w + x] !== 255) all++;
        if (there === (img.px[y * img.w + x] !== 255)) same += there ? 1 : 0;
      }
    }
    return same === all;
  };
  if (shown('idle', 0)) return 'up';
  const k = [...Array(s.anims.setup).keys()].find((i) => shown('setup', i));
  return k ?? null;
}

describe('a unit that sets itself up', () => {
  const [W, C] = ['rampart_walker', 'bastion_colossus'];

  it('unfolds step by step in the time it takes, and stands there when it is done', () => {
    const { setupSec } = unitDef(W).deploy!;
    const s = scene(W, SOUTH);
    expect(step(s.go(0, 3), W, SOUTH)).toBe(null);
    const seen = Array.from({ length: setupSec * 20 }, () => step(s.go(UNFOLDS), W, SOUTH));
    expect(seen).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
    expect(step(s.go(UNFOLDS, 9), W, SOUTH)).toBe(2); // not before the simulation says so
    expect(step(s.go(SET_UP), W, SOUTH)).toBe('up');
  });

  it('folds up again in the time that takes', () => {
    const { packSec } = unitDef(W).deploy!;
    const s = scene(W, SOUTH);
    s.go(SET_UP, 3);
    const seen = Array.from({ length: packSec * 20 }, () => step(s.go(FOLDS), W, SOUTH));
    expect([0, 13, 14, 26, 27, 39].map((k) => seen[k])).toEqual([2, 2, 1, 1, 0, 0]);
    expect(step(s.go(0), W, SOUTH)).toBe(null);
    // And from the beginning the next time.
    expect(step(s.go(UNFOLDS), W, SOUTH)).toBe(0);
  });

  it('turns round half way from where it is', () => {
    const s = scene(W, SOUTH);
    expect(step(s.go(UNFOLDS, 11), W, SOUTH)).toBe(1);
    // 11 of 20 ticks: 22 of 40 to undo that.
    const back = Array.from({ length: 20 }, () => step(s.go(FOLDS), W, SOUTH));
    expect([0, 8, 9, 19].map((k) => back[k])).toEqual([1, 1, 0, 0]);
    const there = Array.from({ length: 10 }, () => step(s.go(UNFOLDS), W, SOUTH));
    expect([there[0], there[9]]).toEqual([0, 1]);
  });

  it('does not run on or lag behind when the simulation takes more or less time', () => {
    const s = scene(W, SOUTH);
    // Twice as long as it should take, there and back: it waits at the end of either way.
    s.go(UNFOLDS, 40);
    const back = Array.from({ length: 40 }, () => step(s.go(FOLDS), W, SOUTH));
    expect([0, 13, 14, 26, 27, 39].map((k) => back[k])).toEqual([2, 2, 1, 1, 0, 0]);
    s.go(FOLDS, 20);
    const there = Array.from({ length: 20 }, () => step(s.go(UNFOLDS), W, SOUTH));
    expect([0, 6, 7, 13, 14, 19].map((k) => there[k])).toEqual([0, 0, 1, 1, 2, 2]);
    // One that came into sight a moment before it was done stands there as a whole when it is.
    const t = scene(W, SOUTH);
    t.go(UNFOLDS, 2);
    t.go(SET_UP);
    expect(step(t.go(FOLDS), W, SOUTH)).toBe(2);
  });

  it('is on its way too while it is off the screen, and forgotten when it is gone', () => {
    const s = scene(W, SOUTH);
    s.f.rc.cull = { x0: 0, y0: 0, x1: 100, y1: 100 };
    s.go(UNFOLDS, 16);
    s.f.rc.cull = { x0: 0, y0: 0, x1: 1024, y1: 1024 };
    expect(step(s.go(UNFOLDS), W, SOUTH)).toBe(2);
    s.f.push((v) => (v.units = []));
    s.layer.track(s.f.rc);
    expect(step(s.go(UNFOLDS), W, SOUTH)).toBe(0);
    // Whoever comes into sight later sees it the way it is.
    expect(step(scene(W, SOUTH).go(SET_UP), W, SOUTH)).toBe('up');
    expect(step(scene(W, SOUTH).go(FOLDS), W, SOUTH)).toBe(2);
    // A new match has other units with the same numbers.
    const n = scene(W, SOUTH);
    n.go(UNFOLDS, 3);
    n.layer.reset();
    expect(step(n.go(FOLDS), W, SOUTH)).toBe(2);
  });

  it('a Rampart Walker is a wall of three tiles across the way it looks', () => {
    for (const facing of [SOUTH, NORTH]) {
      const b = box(scene(W, facing).go(SET_UP));
      expect([b.x0, b.x1]).toEqual([-24, 24]);
      expect([b.y0 < -8, b.y1 > 5, b.y1 <= 8]).toEqual([true, true, true]);
    }
    for (const facing of [EAST, WEST]) {
      const b = box(scene(W, facing).go(SET_UP));
      expect([b.x0 >= -8, b.x1 <= 8, b.y0 < -24, b.y1]).toEqual([true, true, true, 24]);
    }
  });

  it('its gun goes on turning on top of it', () => {
    const s = scene(W, SOUTH);
    const gun = (turret: number) => s.go(SET_UP, 1, { turret }).region(MID - 8, MID - 8, MID + 8, MID + 4);
    expect(gun(SOUTH)).not.toBe(gun(NORTH));
    expect(gun(SOUTH)).toBe(gun(SOUTH));
  });

  it('hides who stands behind the wall, and whoever is on its way through it', () => {
    /** Pixels in the colours of the other side: a Rifleman of theirs, (dx, dy) px from the middle of the wall. */
    const foe = (facing: number, dx: number, dy: number, flags = SET_UP, def = W) => {
      const s = scene(def, facing, (v, base) => v.units.push({ ...base, id: RIFLE_B, owner: 1, x: sub(MID + dx), y: sub(MID + dy) }));
      const theirs = s.f.rc.ramp(1).indices.slice(1);
      const p = s.go(flags, 3);
      return p.within(MID + dx - 6, MID + dy - 11, MID + dx + 6, MID + dy + 2, theirs);
    };
    const alone = foe(SOUTH, 40, 0);
    expect(alone).toBeGreaterThan(5);
    expect(foe(SOUTH, 16, -9)).toBeLessThan(alone); // right behind it
    expect(foe(SOUTH, 16, 12)).toBe(alone); // before it
    expect(foe(EAST, 0, 14)).toBe(0); // under the arm to the south
    expect(foe(EAST, 0, 14, 0)).toBeGreaterThan(0); // while it's a Walker it is behind whoever stands south of it
    // A fortress is one thing: whoever stands south of its middle is before it.
    expect([SOUTH, EAST].map((facing) => foe(facing, 0, 18, SET_UP, C))).toEqual([alone, alone]);
    expect(foe(SOUTH, 0, -12, SET_UP, C)).toBeLessThan(alone);
  });

  it('is framed as a whole, health bar and all', () => {
    const s = scene(W, SOUTH);
    const mark = () => {
      const m = s.f.rc.marks.find(ID)!;
      return [m.x0 - MID, m.y0 - MID, m.x1 - MID, m.y1 - MID];
    };
    s.go(0);
    const small = mark();
    const b = box(s.go(SET_UP));
    expect(mark()).toEqual([b.x0, b.y0, b.x1, b.y1]);
    expect(small[2] - small[0]).toBeLessThan(24);
    const half = box(s.go(FOLDS, 20));
    expect(mark()).toEqual([half.x0, half.y0, half.x1, half.y1]);
    // Looking west: the picture of the other side, turned over.
    const w = scene(W, WEST + 1);
    const c = box(w.go(SET_UP));
    const m = w.f.rc.marks.find(ID)!;
    expect([m.x0 - MID, m.y0 - MID, m.x1 - MID, m.y1 - MID]).toEqual([c.x0, c.y0, c.x1, c.y1]);
  });

  it('a picture that is turned over has its bounds turned over', () => {
    // The wall and the fortress are the same on both sides; one of a later faction may not be.
    const key = unitDeployedKey(W);
    const real = lib.sheet(key)!;
    const lopsided = createImage(64, 64);
    for (const [x, y] of [[30, 20], [50, 40]]) setPx(lopsided, x, y, 9);
    const sheet = { ...real, frames: real.frames.map((f) => ({ ...f, img: lopsided })) };
    const { boxes, steps } = new ArtKeys(Object.assign(Object.create(lib) as ArtLibrary, { sheet: (k: string) => (k === key ? sheet : lib.sheet(k)) })).unit(W)!.setUp!;
    expect([WEST + 1, EAST + 1].map((facing) => resolveDir(real.dirs, real.mirror, facing).flip)).toEqual([true, false]);
    for (const i of [0, steps]) {
      expect(boxes[i][EAST + 1]).toEqual({ x0: 30 - 32, y0: 20 - 37, x1: 51 - 32, y1: 41 - 37 });
      expect(boxes[i][WEST + 1]).toEqual({ x0: 32 - 51, y0: 20 - 37, x1: 32 - 30, y1: 41 - 37 });
    }
  });

  it('a Bastion Colossus becomes a fortress twice as wide, its great gun in the middle', () => {
    const s = scene(C, SOUTH);
    const width = (p: Painted) => box(p).x1 - box(p).x0;
    const rolls = width(s.go(0, 3));
    expect([0, 13, 13, 13].map((n) => step(s.go(UNFOLDS, n || 1), C, SOUTH))).toEqual([0, 1, 2, 3]);
    const p = s.go(SET_UP);
    expect(step(p, C, SOUTH)).toBe('up');
    expect(width(p)).toBeGreaterThan(1.5 * rolls);
    expect(p.at(MID, MID - 8)).toBe(s.go(0).at(MID, MID - 8));
  });
});

describe('a Tesla Tank that grounds itself', () => {
  const T = 'tesla_tank';
  const gun = (s: Scene, flags: number, n = 1) => [SOUTH, EAST].map((turret) => s.go(flags, n, { turret }).region(MID - 32, MID - 32, MID + 32, MID + 32));

  it('has no turret any more: it is a coil, wherever it aims', () => {
    const s = scene(T, SOUTH);
    const [a, b] = gun(s, 0, 3);
    expect(a).not.toBe(b);
    for (const flags of [UNFOLDS, SET_UP, FOLDS]) {
      const [c, d] = gun(s, flags);
      expect(c).toBe(d);
    }
    // Exactly the picture of it, light and all.
    const p = s.go(SET_UP);
    const sheet = lib.sheet(unitDeployedKey(T))!;
    const { img } = findFrame(sheet, 'idle', SOUTH, 0)!;
    const same = [...img.px].every((c, i) => c === 255 || c >= 64 || p.at(MID + (i % img.w) - sheet.anchor.x, MID + Math.floor(i / img.w) - sheet.anchor.y) === c);
    expect(same).toBe(true);
    // And afterwards it is a tank as before.
    const [e, f] = gun(s, 0);
    expect([e, f]).toEqual([a, b]);
  });
});

describe('the four guns of the fortress', () => {
  it('fire from the top of their towers', () => {
    const f = renderSetup(lib);
    const shot = (id: string) => {
      const e = new EffectsLayer();
      f.push((v) => {
        v.events = [{ t: 'fx', id, x: sub(MID), y: sub(MID), x2: sub(MID + 80), y2: sub(MID), owner: 0 } as ViewEvent];
      });
      e.draw(f.rc, [], 0);
      const p = paint(e.layer.container);
      // The flash, 5 px on the way to the target.
      return [...Array(30).keys()].filter((y) => p.within(MID + 4, MID - y, MID + 6, MID - y) > 0);
    };
    const [low, high] = ['rifle', 'bastion_gun'].map(shot);
    expect(low[0]).toBeLessThan(3);
    const up = high[Math.floor(high.length / 2)] - low[Math.floor(low.length / 2)];
    expect(up).toBeGreaterThanOrEqual(9);
    expect(up).toBeLessThanOrEqual(13);
  });
});

describe('the moment it stands', () => {
  /** Where dust rises, in tiles from the unit's own. */
  const dust = (def: string, facing: number) => {
    const f = renderSetup(lib);
    const e = new EffectsLayer();
    f.push((v) => {
      v.units = [{ ...v.units[0], id: ID, def, x: sub(MID), y: sub(MID), facing, flags: SET_UP }];
      v.events = [{ t: 'fx', id: 'set_up', x: sub(MID), y: sub(MID), owner: 0 }];
    });
    e.draw(f.rc, [], 0);
    const p = paint(e.layer.container);
    const at: string[] = [];
    for (let ty = -3; ty <= 3; ty++) for (let tx = -3; tx <= 3; tx++) if (p.within(MID - 8 + tx * 16, MID - 8 + ty * 16, MID + 7 + tx * 16, MID + 7 + ty * 16)) at.push(`${tx} ${ty}`);
    return { p, at, shake: f.st.shake };
  };

  it('dust billows out all along a wall', () => {
    for (const [facing, dx, dy] of [[SOUTH, 1, 0], [EAST, 0, 1]]) {
      const { p, at, shake } = dust('rampart_walker', facing);
      for (const k of [-1, 0, 1]) expect(at).toContain(`${k * dx} ${k * dy}`);
      // And only from there: it hasn't got further than a few px yet.
      const b = p.box()!;
      expect(Math.min(b.x0 - (MID - 8 - 16 * dx), b.y0 - (MID - 8 - 16 * dy))).toBeGreaterThan(-6);
      expect(Math.max(b.x1 - (MID + 7 + 16 * dx), b.y1 - (MID + 7 + 16 * dy))).toBeLessThan(6);
      expect(shake).toBeNull();
    }
  });

  it('and round a fortress, which shakes the ground', () => {
    const { at, shake } = dust('bastion_colossus', SOUTH);
    expect(at).toEqual(['-1 -1', '1 -1', '-1 1', '1 1']);
    expect(shake).toMatchObject(CACHE_SHAKE);
  });
});
