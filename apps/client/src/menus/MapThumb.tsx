// Map thumbnails for the lobby browser and room (§18.8): the generated terrain and ore at one art pixel per
// k×k tiles, drawn at an integer scale (§19.1). Random shows a "?" card. Generated once per map and cached.
import { ORE_COLOR, TERRAIN } from '@fallpoint/shared';
import { PALETTE_RGBA32, P } from '@fallpoint/shared/data/palette';
import { initialLayers } from '@fallpoint/shared/net/matchinit';
import { useLayoutEffect, useRef } from 'react';
import { mapInfo } from './lobbyText';
import { C, PixelText, useScale } from './pixel';

const cache = new Map<string, ImageData | null>();

/** Seed for previews: maps are designed layouts, the seed only varies details. */
const PREVIEW_SEED = 1;

function thumbFor(mapId: string, size: number): ImageData | null {
  const key = `${mapId}@${size}`;
  if (cache.has(key)) return cache.get(key)!;
  let img: ImageData | null = null;
  const def = mapInfo(mapId);
  if (def && typeof ImageData !== 'undefined') {
    try {
      const layers = initialLayers(mapId, PREVIEW_SEED);
      const k = Math.max(1, Math.ceil(Math.max(def.width, def.height) / size));
      const w = Math.ceil(def.width / k);
      const h = Math.ceil(def.height / k);
      const px = new Uint32Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          // Sample the block's centre tile; ore wins if any tile of the block has some (fields stay visible).
          const tx = Math.min(def.width - 1, x * k + (k >> 1));
          const ty = Math.min(def.height - 1, y * k + (k >> 1));
          let ore = 0;
          for (let dy = 0; dy < k && !ore; dy++) {
            for (let dx = 0; dx < k && !ore; dx++) {
              const i = Math.min(def.height - 1, y * k + dy) * def.width + Math.min(def.width - 1, x * k + dx);
              if (layers.ore[i] && layers.oreAmount[i]) ore = layers.ore[i];
            }
          }
          const idx = ore ? ORE_COLOR[ore] || P.yellow : (TERRAIN[layers.terrain[ty * def.width + tx]]?.color ?? P.ink);
          px[y * w + x] = PALETTE_RGBA32[idx];
        }
      }
      img = new ImageData(new Uint8ClampedArray(px.buffer), w, h);
    } catch (e) {
      console.warn('[thumb]', mapId, e);
    }
  }
  cache.set(key, img);
  return img;
}

/** A map preview about `size` art pixels wide. */
export function MapThumb({ mapId, size = 48 }: { mapId: string; size?: number }) {
  const scale = useScale();
  const ref = useRef<HTMLCanvasElement>(null);
  const img = mapId === 'random' ? null : thumbFor(mapId, size);
  useLayoutEffect(() => {
    const cv = ref.current;
    if (!cv || !img) return;
    cv.width = img.width;
    cv.height = img.height;
    cv.getContext('2d')?.putImageData(img, 0, 0);
  }, [img]);
  if (!img) {
    return (
      <span className="fp-thumb fp-thumb-empty" style={{ width: size * scale, height: size * scale }} aria-label="Random map">
        <PixelText text="?" font="header" mul={2} color={C.off} />
      </span>
    );
  }
  return <canvas ref={ref} className="fp-thumb" role="img" aria-label={`${mapId} preview`} style={{ width: img.width * scale, height: img.height * scale }} />;
}
