// The page's one OnlineService (§22.2) and the React hook that reads it.
//
// The service is created lazily: an offline player who never opens Play online doesn't hold a socket. At load
// the App connects only when something needs the server: a stored match seat (auto-rejoin / Rejoin banner), a
// /join/CODE link or a ?handoff=CODE link (see App.tsx).
import { useSyncExternalStore } from 'react';
import { detectLayout, readDeviceInfo } from '../game/layout';
import { loadSettings } from '../game/settings';
import { OnlineService, type OnlineState } from './online';
import { serverWsUrl } from './session';

let svc: OnlineService | null = null;

export function online(): OnlineService {
  if (!svc) {
    svc = new OnlineService({
      url: serverWsUrl(location),
      name: () => loadSettings().playerName,
      device: () => detectLayout(readDeviceInfo()),
      build: import.meta.env.MODE,
      browserEvents: true,
    });
    (window as unknown as { __online?: OnlineService }).__online = svc; // debugging / e2e hooks
  }
  return svc;
}

const never = () => () => {};
const nothing = () => null;

/** Re-render on every OnlineState change (null: offline, nothing to follow). */
export function useOnline(s: OnlineService): OnlineState;
export function useOnline(s: OnlineService | null): OnlineState | null;
export function useOnline(s: OnlineService | null): OnlineState | null {
  return useSyncExternalStore(s ? s.subscribe : never, s ? s.getSnapshot : nothing);
}
