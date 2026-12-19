// Messages between the main thread and the local match worker. They mirror the §22.2 message list
// (MATCH_INIT, SNAPSHOT incl. EVENTS, CMD...) so the M2 WebSocket transport maps 1:1 onto them.
import type { Command, MatchInit } from '@fallpoint/shared';
import type { MatchInfo, ViewSnapshot } from '@fallpoint/shared/net/index';
import type { TransportStatus } from './transport';

export interface LocalMatchConfig {
  init: MatchInit;
  /** The human player's id (views are built for this player). */
  you: number;
  /** Attach AI bots for `isBot` players (net/bots.ts). */
  bots: boolean;
  speed?: 1 | 2 | 4;
  startPaused?: boolean;
}

/** Main → worker. */
export type ToWorker =
  | { t: 'START'; config: LocalMatchConfig }
  | { t: 'CMD'; cmd: Command }
  | { t: 'PAUSE'; paused: boolean }
  | { t: 'SPEED'; speed: 1 | 2 | 4 }
  | { t: 'STOP' };

/** Worker → main. */
export type FromWorker =
  | { t: 'MATCH_INIT'; info: MatchInfo }
  | { t: 'SNAPSHOT'; view: ViewSnapshot }
  | { t: 'STATUS'; status: TransportStatus };

/** Buffers of a view that can be transferred instead of copied (fresh per snapshot). */
export function viewTransferables(view: ViewSnapshot): Transferable[] {
  const out: Transferable[] = [];
  if (view.fog) out.push(view.fog.buffer as ArrayBuffer);
  if (view.you.buildable) out.push(view.you.buildable.buffer as ArrayBuffer);
  if (view.you.severed) out.push(view.you.severed.buffer as ArrayBuffer);
  return out;
}

export function infoTransferables(info: MatchInfo): Transferable[] {
  return [info.terrain.buffer, info.elevation.buffer, info.ore.buffer, info.oreAmount.buffer] as ArrayBuffer[];
}
