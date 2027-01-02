// MATCH_INIT (§22.2, §22.4): what a client needs before its first snapshot.
//
// The initial map is public and derivable from map id + seed (D-CLIENT-1), so the frame carries no
// tile layers: the client regenerates them and applies `patches`, the tiles where what this viewer
// last saw differs from the generated map. A rejoining client also gets its camera, the recent chat it
// may read and its recent alerts.

import { mapDef } from '../data/registry';
import { generateMap } from '../mapgen/generate';
import type { World } from '../sim/types';
import { MSG } from './protocol';
import { readValue, writeValue, isPlainObject, type ValueLimits } from './values';
import { Reader, WireError, Writer } from './wire';
import { oreBucket, publicMatchInfo, type MatchInfo, type ViewEvent, type ViewerState } from './view';

export type PublicMatchInfo = Omit<MatchInfo, 'terrain' | 'elevation' | 'ore' | 'oreAmount'>;

export interface MatchInitPayload {
  info: PublicMatchInfo;
  /** Flat [tile, terrain, ore, oreBucket]* where the viewer's knowledge differs from the generated map. */
  patches: number[];
  /** Camera centre in sub-units (stored server-side, §22.4). */
  camera: { x: number; y: number };
  /** Recent chat this viewer may read (oldest first) and its recent alerts. */
  chat: ViewEvent[];
  alerts: ViewEvent[];
}

/** The generated map's layers in MatchInfo form (fresh arrays). */
export interface MapLayers {
  terrain: Uint8Array;
  elevation: Uint8Array;
  ore: Uint8Array;
  oreAmount: Uint8Array;
}

export function initialLayers(mapId: string, seed: number): MapLayers {
  const { map } = generateMap(mapDef(mapId), seed);
  const n = map.width * map.height;
  const oreAmount = new Uint8Array(n);
  for (let i = 0; i < n; i++) oreAmount[i] = oreBucket(map.ore[i], map.oreAmount[i], map.oreCap[i]);
  return { terrain: map.terrain, elevation: map.elevation, ore: map.ore, oreAmount };
}

/** Server side: the MATCH_INIT payload for player `you`, whose client is `viewer`. `initial` is initialLayers() of this match. */
export function buildMatchInit(world: World, you: number, viewer: ViewerState, initial: MapLayers, recent: { chat: ViewEvent[]; alerts: ViewEvent[] }): MatchInitPayload {
  const info = publicMatchInfo(world, you);
  const patches: number[] = [];
  const n = viewer.knownTerrain.length;
  for (let i = 0; i < n; i++) {
    if (viewer.knownTerrain[i] !== initial.terrain[i] || viewer.knownOre[i] !== initial.ore[i] || viewer.knownBucket[i] !== initial.oreAmount[i]) {
      patches.push(i, viewer.knownTerrain[i], viewer.knownOre[i], viewer.knownBucket[i]);
    }
  }
  const p = world.players[you];
  return { info, patches, camera: { x: p.cameraX, y: p.cameraY }, chat: recent.chat, alerts: recent.alerts };
}

/** Client side: the full MatchInfo (regenerated layers + patches). */
export function expandMatchInfo(payload: MatchInitPayload, layers: MapLayers = initialLayers(payload.info.mapId, payload.info.seed)): MatchInfo {
  const { patches } = payload;
  const n = layers.terrain.length;
  for (let k = 0; k + 3 < patches.length; k += 4) {
    const i = patches[k];
    if (i < 0 || i >= n) continue;
    layers.terrain[i] = patches[k + 1];
    layers.ore[i] = patches[k + 2];
    layers.oreAmount[i] = patches[k + 3];
  }
  return { ...payload.info, terrain: layers.terrain, elevation: layers.elevation, ore: layers.ore, oreAmount: layers.oreAmount };
}

const INIT_LIMITS: ValueLimits = { maxDepth: 16, maxStringBytes: 1 << 16, maxItems: 1 << 22 };

export function encodeMatchInit(payload: MatchInitPayload): Uint8Array {
  const w = new Writer(1024 + payload.patches.length * 4);
  w.u8(MSG.MATCH_INIT);
  writeValue(w, payload, null);
  return w.finish();
}

export function decodeMatchInit(frame: Uint8Array): MatchInitPayload {
  const r = new Reader(frame);
  if (r.u8() !== MSG.MATCH_INIT) throw new WireError('Not a MATCH_INIT frame');
  const v = readValue(r, null, INIT_LIMITS);
  if (!r.done) throw new WireError('Trailing bytes in MATCH_INIT');
  if (!isPlainObject(v) || !isPlainObject(v.info) || !Array.isArray(v.patches) || !isPlainObject(v.camera) || !Array.isArray(v.chat) || !Array.isArray(v.alerts)) {
    throw new WireError('Bad MATCH_INIT');
  }
  const info = v.info;
  if (typeof info.mapId !== 'string' || typeof info.seed !== 'number' || typeof info.you !== 'number') throw new WireError('Bad MATCH_INIT info');
  return v as unknown as MatchInitPayload;
}
