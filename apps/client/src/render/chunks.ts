// Chunked tile layer (§21.7 step 1): 32×32-tile chunks rendered once into 512×512 render textures from the
// terrain / Wang edge / ore sheets (tiles.ts decides what goes on each tile), kept in an LRU of ~64 chunks and
// rebuilt when GameClient reports changed tiles. Only chunks overlapping the native target are drawn, as one
// sprite each, so the per-frame cost of the ground is a handful of sprites whatever the map size.
//
// Builds are spread over frames (a time budget, at least one per frame), so a fast pan or a zoom-out never stalls a
// frame; a chunk that isn't built yet simply shows the clear color (shroud black) for a frame or two.
import { MASTER_PALETTE } from '@fallpoint/shared/data/palette';
import { Container, RenderTexture, type Renderer as PixiRenderer } from 'pixi.js';
import { DitherCache, FrameCache, SpriteLayer } from './sprites';
import { CHUNK_CACHE_MAX, CHUNK_PX, CHUNK_TILES, ChunkLru, chunkKey, chunksForTiles, createTileLayers, tileLayers, type TileSource } from './tiles';

/** Milliseconds of chunk building allowed per frame (beyond the first chunk). */
const BUILD_BUDGET_MS = 4;

interface Chunk {
  rt: RenderTexture;
  dirty: boolean;
}

export class ChunkLayer {
  /** Sprites of the visible chunks (inside the world camera container). */
  readonly layer = new SpriteLayer();
  private readonly lru = new ChunkLru<Chunk>(CHUNK_CACHE_MAX);
  private readonly buildRoot = new Container();
  private readonly buildSprites = new SpriteLayer();
  private readonly layers = createTileLayers();
  private readonly dirty = new Set<number>();
  private frameNo = 0;
  /** Total chunk builds (stats). */
  built = 0;
  private readonly clearColor = MASTER_PALETTE[0];

  constructor(
    private readonly renderer: PixiRenderer,
    private readonly frames: FrameCache,
    private readonly dither: DitherCache,
  ) {
    this.buildRoot.addChild(this.buildSprites.container);
  }

  get cached(): number {
    return this.lru.size;
  }

  /** Forget every chunk (new map). */
  reset(): void {
    for (const e of this.lru.values()) e.value.rt.destroy(true);
    this.lru.clear();
    this.dirty.clear();
  }

  /** Mark the chunks touched by changed tiles (GameClient.takeDirtyTiles) for rebuild. */
  invalidate(tiles: readonly number[], mapW: number, mapH: number): void {
    if (!tiles.length) return;
    this.dirty.clear();
    chunksForTiles(tiles, mapW, mapH, this.dirty);
    for (const k of this.dirty) {
      const c = this.lru.get(k);
      if (c) c.dirty = true;
    }
  }

  /**
   * Draw the chunks overlapping world rect [x0, x1) × [y0, y1) (world px), building missing / dirty ones within the
   * frame budget. Call between layer.begin() and layer.end() is handled here.
   */
  draw(src: TileSource, x0: number, y0: number, x1: number, y1: number): void {
    this.frameNo++;
    const f = this.frameNo;
    const layer = this.layer;
    layer.begin();
    const ncx = Math.ceil(src.mapW / CHUNK_TILES);
    const ncy = Math.ceil(src.mapH / CHUNK_TILES);
    const cx0 = Math.max(0, Math.floor(x0 / CHUNK_PX));
    const cy0 = Math.max(0, Math.floor(y0 / CHUNK_PX));
    const cx1 = Math.min(ncx - 1, Math.floor((x1 - 1) / CHUNK_PX));
    const cy1 = Math.min(ncy - 1, Math.floor((y1 - 1) / CHUNK_PX));
    // The cache must at least hold every visible chunk (huge screens at zoom 1), plus a ring for panning.
    const visible = Math.max(0, cx1 - cx0 + 1) * Math.max(0, cy1 - cy0 + 1);
    this.lru.capacity = Math.max(CHUNK_CACHE_MAX, visible + 8);
    // Pass 1: mark visible chunks as used (so the LRU never evicts something on screen).
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) this.lru.touch(chunkKey(cx, cy), f);
    // Pass 2: build (budgeted) and draw.
    const t0 = performance.now();
    let builds = 0;
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const k = chunkKey(cx, cy);
        let c = this.lru.get(k);
        if (!c || c.dirty) {
          if (builds > 0 && performance.now() - t0 > BUILD_BUDGET_MS) {
            if (c) layer.tex(c.rt, cx * CHUNK_PX, cy * CHUNK_PX); // stale but better than nothing
            continue;
          }
          c = this.build(src, cx, cy, c, f);
          builds++;
          if (!c) continue;
        }
        layer.tex(c.rt, cx * CHUNK_PX, cy * CHUNK_PX);
      }
    }
    layer.end();
  }

  private build(src: TileSource, cx: number, cy: number, existing: Chunk | undefined, frame: number): Chunk | undefined {
    const k = chunkKey(cx, cy);
    let c = existing;
    if (!c) {
      // Reuse the least recently used chunk's texture when the cache is full.
      if (this.lru.full) {
        const v = this.lru.victim(frame);
        if (v === undefined) return undefined;
        c = this.lru.delete(v);
      }
      if (!c) c = { rt: RenderTexture.create({ width: CHUNK_PX, height: CHUNK_PX, scaleMode: 'nearest', antialias: false }), dirty: true };
      this.lru.set(k, c, frame);
    }
    const sp = this.buildSprites;
    sp.begin();
    const L = this.layers;
    const tx0 = cx * CHUNK_TILES;
    const ty0 = cy * CHUNK_TILES;
    for (let j = 0; j < CHUNK_TILES; j++) {
      for (let i = 0; i < CHUNK_TILES; i++) {
        tileLayers(src, tx0 + i, ty0 + j, L);
        for (let n = 0; n < L.n; n++) {
          const f = L.coverage[n] >= 16 ? this.frames.get(L.keys[n], L.anims[n], 0, L.frames[n], null) : this.dither.frame(L.keys[n], L.anims[n], 0, L.frames[n], null, L.coverage[n]);
          if (f) sp.frame(f, i * 16, j * 16);
        }
      }
    }
    sp.end();
    this.renderer.render({ container: this.buildRoot, target: c.rt, clear: true, clearColor: this.clearColor });
    c.dirty = false;
    this.built++;
    return c;
  }

  destroy(): void {
    this.reset();
    this.buildRoot.destroy({ children: true });
    this.layer.destroy();
  }
}
