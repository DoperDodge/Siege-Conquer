// Client/server compatibility (§22.2 handshake, D-NET-9). A client may keep playing against a redeployed
// server as long as the wire protocol, the view shapes and the game data are the same: the HELLO carries
// PROTOCOL_VERSION and this hash of everything both sides read (unit, structure, faction, contraband and map data).
// Any data change makes the server answer VERSION_MISMATCH and the client reloads (and rejoins).
import { CONTRABAND } from '../data/contraband';
import { FACTIONS } from '../data/factions';
import { allMapDefs, allStructureDefs, allUnitDefs } from '../data/registry';
import { PROTOCOL_VERSION } from './protocol';
import { VIEW_VERSION } from './view';

let cached: string | null = null;

/** FNV-1a (two 32-bit lanes) over a canonical JSON of the protocol versions and the game data: 16 hex chars. */
export function dataHash(): string {
  if (cached) return cached;
  const text = JSON.stringify([PROTOCOL_VERSION, VIEW_VERSION, allUnitDefs(), allStructureDefs(), FACTIONS, CONTRABAND, allMapDefs()]);
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15);
  }
  cached = (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  return cached;
}
