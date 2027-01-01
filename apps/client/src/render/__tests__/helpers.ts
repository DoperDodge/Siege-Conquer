// Renderer test fixtures: a RenderCtx over the real GameClient (fed synthetic snapshots by the input fixture), and a
// software screen that paints display objects pixel by pixel, so tests check what a drawing pass really puts where.
import { generateArt } from '@fallpoint/shared/art/index';
import { MASTER_PALETTE } from '@fallpoint/shared/data/palette';
import type { StructureView, ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import { Sprite, type Container, type Texture } from 'pixi.js';
import { ArtLibrary } from '../../assets/art';
import { setup as inputSetup, type Fixture, type FixtureOptions } from '../../input/__tests__/helpers';
import { CoreBlasts, FxClock } from '../blast';
import { ArtKeys, MarkList, RingCache, rampForOwner, type RenderCtx } from '../context';
import { EffectsLayer } from '../effects';
import { Garrisons } from '../garrison';
import { DitherCache, FrameCache, Swatches } from '../sprites';
import { createViewGeom } from '../view';

/** Art for a few defs, plus the fx sheets (pods, pickups) when asked for. */
export function artFor(defs: string[], fx = false): ArtLibrary {
  return new ArtLibrary(generateArt({ only: new Set(defs), cameos: false, terrain: false, fx, icons: false }));
}

export interface RenderFixture extends Fixture {
  rc: RenderCtx;
  /** Receive the next snapshot, `ticks` after the last one (50 ms each), then start a frame: rc.now, frameEvents. */
  push(edit?: (v: ViewSnapshot) => void, ticks?: number): ViewSnapshot;
  /** Start a frame `ms` later. */
  frame(ms?: number): void;
}

export function renderSetup(lib: ArtLibrary, o: FixtureOptions = {}): RenderFixture {
  const f = inputSetup(o);
  const { client } = f;
  const rc: RenderCtx = {
    client,
    st: f.st,
    lib,
    frames: new FrameCache(lib),
    dither: new DitherCache(lib),
    swatch: new Swatches(),
    rings: new RingCache(),
    art: new ArtKeys(lib),
    marks: new MarkList(),
    geom: createViewGeom(),
    cull: { x0: -64, y0: -64, x1: 64 * 16 + 64, y1: 64 * 16 + 64 },
    now: f.clock.t,
    fx: new FxClock(),
    blasts: new CoreBlasts(),
    garrisons: new Garrisons(),
    ramp: (owner) => rampForOwner(client, owner),
  };
  const frame = (ms = 0) => {
    f.clock.t += ms;
    rc.now = f.clock.t;
    client.beginFrame(rc.now);
    rc.marks.begin();
    rc.fx.tick(rc.now, f.st.finale);
    rc.blasts.track(rc);
    rc.garrisons.track(rc);
  };
  frame();
  return {
    ...f,
    rc,
    frame,
    push(edit, ticks = 1) {
      const v = { ...client.view!, tick: client.view!.tick + ticks, events: [], you: { ...client.view!.you } } as ViewSnapshot;
      v.structures = v.structures.map((s) => ({ ...s }));
      v.units = v.units.map((u) => ({ ...u }));
      edit?.(v);
      f.clock.t += ticks * 50;
      f.transport.views.emit(v);
      frame();
      return v;
    },
  };
}

/** Something happens; then the picture of it so many ms after it, and the marks it leaves on the ground. */
export function play(lib: ArtLibrary, ev: ViewEvent | ViewEvent[], edit: (v: ViewSnapshot) => void = () => {}, cull = { x0: -4000, y0: -4000, x1: 4000, y1: 4000 }) {
  const f = renderSetup(lib);
  const e = new EffectsLayer();
  f.rc.cull = cull;
  f.push((v) => {
    edit(v);
    v.events = [ev].flat();
  });
  e.draw(f.rc, [], 0);
  let t = 0;
  return {
    f,
    e,
    at: (ms: number) => {
      for (; t < ms; t += 20) {
        f.frame(20);
        e.draw(f.rc, [], 0);
      }
      return paint(e.layer.container);
    },
    ground: () => paint(e.decals.container),
  };
}

/** An fx event at a tile corner (its centre for a Core-sized footprint: pass tx + 2, ty + 2). */
export function fx(id: string, tx: number, ty: number, owner = 0): ViewEvent {
  return { t: 'fx', id, x: tx * 4096, y: ty * 4096, owner } as ViewEvent;
}

export function structOf(v: ViewSnapshot, id: number): StructureView {
  return v.structures.find((s) => s.id === id)!;
}

// ------------------------------------------------------------------------------------------ software screen
const INDEX_OF = new Map(MASTER_PALETTE.map((c, i) => [c, i] as const));

/** The visible pixels of a painted container: master palette index by position. */
export class Painted {
  readonly px = new Map<string, number>();

  at(x: number, y: number): number {
    return this.px.get(`${x},${y}`) ?? -1;
  }
  /** Pixels (of one colour). */
  count(color?: number): number {
    if (color === undefined) return this.px.size;
    let n = 0;
    for (const c of this.px.values()) if (c === color) n++;
    return n;
  }
  /** The pixels of a rectangle (x1 / y1 inclusive) as one comparable string. */
  region(x0: number, y0: number, x1: number, y1: number): string {
    const out: number[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(this.at(x, y));
    return out.join();
  }
  /** Pixels in a rectangle (x1 / y1 inclusive) whose colour is one of `colors` (any colour without them). */
  within(x0: number, y0: number, x1: number, y1: number, colors?: readonly number[]): number {
    let n = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = this.at(x, y);
        if (c >= 0 && (!colors || colors.includes(c))) n++;
      }
    }
    return n;
  }
  /** Bounding box (of one colour), x1 / y1 inclusive; null when there is none. */
  box(color?: number): { x0: number; y0: number; x1: number; y1: number } | null {
    let b: { x0: number; y0: number; x1: number; y1: number } | null = null;
    for (const [k, c] of this.px) {
      if (color !== undefined && c !== color) continue;
      const [x, y] = k.split(',').map(Number);
      if (!b) b = { x0: x, y0: y, x1: x, y1: y };
      else b = { x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x), y1: Math.max(b.y1, y) };
    }
    return b;
  }
}

/**
 * Paint a container's visible sprites in draw order. Every opaque pixel must be a master palette colour on a whole
 * position (§19.1): anything else throws.
 */
export function paint(root: Container, out = new Painted(), ox = 0, oy = 0): Painted {
  if (!root.visible) return out;
  const x = ox + root.position.x;
  const y = oy + root.position.y;
  if (root instanceof Sprite) stamp(root, x, y, out);
  for (const c of root.children) paint(c as Container, out, x, y);
  return out;
}

function stamp(s: Sprite, x: number, y: number, out: Painted): void {
  const t = s.texture as Texture;
  const data = t.source?.resource as Uint8Array | undefined;
  if (!data?.length) return;
  const f = t.frame;
  const sx = s.scale.x;
  const sy = s.scale.y;
  if (![x, y, sx, sy].every(Number.isInteger)) throw new Error(`sprite off the pixel grid: (${x}, ${y}) × (${sx}, ${sy})`);
  const stride = t.source.pixelWidth;
  for (let v = 0; v < f.height; v++) {
    for (let u = 0; u < f.width; u++) {
      const i = ((f.y + v) * stride + f.x + u) * 4;
      if (!data[i + 3]) continue;
      const c = INDEX_OF.get((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      if (c === undefined || data[i + 3] !== 255) throw new Error('a pixel off the master palette');
      // A negative x scale mirrors: texture x = 0 sits just left of the position and runs leftwards.
      const px0 = sx < 0 ? x + (u + 1) * sx : x + u * sx;
      for (let b = 0; b < sy; b++) for (let a = 0; a < Math.abs(sx); a++) out.px.set(`${px0 + a},${y + v * sy + b}`, c);
    }
  }
}
