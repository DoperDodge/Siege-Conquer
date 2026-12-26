// Small pieces shared by the online screens: the link indicator, the error line, the Rejoin banner (§22.4)
// and the outdated-build panel.
import { useEffect, useState } from 'react';
import type { OnlineService, OnlineState } from '../net/online';
import type { StoredMatch } from '../net/session';
import { Button, C, Panel, PixelText } from './pixel';

/** Re-render every `ms` while `on` (countdowns). */
export function useTicker(on: boolean, ms = 250): number {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(id);
  }, [on, ms]);
  return t;
}

/** "ONLINE 42 MS", "RECONNECTING IN 3", ... */
export function linkText(st: OnlineState, now: number): { text: string; color: string } {
  switch (st.link) {
    case 'online':
      return { text: st.rtt > 0 ? `Online  ${st.rtt} ms` : 'Online', color: st.rtt > 250 ? C.orange : C.green };
    case 'connecting':
      return { text: 'Connecting...', color: C.accent };
    case 'reconnecting': {
      const s = st.retryAt ? Math.max(0, Math.ceil((st.retryAt - now) / 1000)) : 0;
      return { text: s > 0 ? `Reconnecting in ${s}` : 'Reconnecting...', color: C.orange };
    }
    case 'outdated':
      return { text: 'Update available', color: C.bad };
    case 'replaced':
      return { text: 'Open in another tab', color: C.bad };
    case 'kicked':
      return { text: 'Disconnected', color: C.bad };
    case 'closed':
    case 'idle':
      return { text: 'Offline', color: C.dim };
  }
}

export function LinkPill({ st }: { st: OnlineState }) {
  const now = useTicker(st.link === 'reconnecting', 500);
  const l = linkText(st, now);
  return <PixelText text={l.text} color={l.color} className="fp-link" />;
}

/** The last server error, until the next action clears it. */
export function ErrorLine({ st }: { st: OnlineState }) {
  if (!st.error && !st.warning) return null;
  return <PixelText text={(st.error?.msg ?? st.warning ?? '').slice(0, 70)} color={st.error ? C.bad : C.orange} className="fp-error" />;
}

/** "A new version is out": the only way forward is a reload. */
export function OutdatedPanel() {
  return (
    <Panel className="fp-menu">
      <PixelText text="New version" font="header" color={C.accent} className="fp-heading" />
      <PixelText text="The server runs a newer build of the game." color={C.text} />
      <Button label="Reload" onClick={() => location.reload()} primary wide autoFocus />
    </Panel>
  );
}

export interface RejoinOffer {
  /** Seat stored on this device (may be one the player left on purpose). */
  stored: StoredMatch | null;
  /** The server says this session holds a seat (WELCOME.rejoin). */
  server: boolean;
}

/** What the Rejoin banner offers now, or null (§22.4). */
export function rejoinOffer(svc: OnlineService, st: OnlineState): RejoinOffer | null {
  if (st.match) return null;
  const stored = svc.storedSeat();
  if (stored || st.rejoin) return { stored, server: !!st.rejoin };
  return null;
}

/** The "Rejoin match" banner (main menu, Play online). */
export function RejoinBanner({ svc, st }: { svc: OnlineService; st: OnlineState }) {
  const offer = rejoinOffer(svc, st);
  if (st.gone && !st.match) {
    return (
      <Panel className="fp-banner">
        <PixelText text="That match is over" color={C.text} />
        <Button label="OK" onClick={() => svc.clearGone()} />
      </Panel>
    );
  }
  if (st.rejoining && !st.match) {
    return (
      <Panel className="fp-banner">
        <PixelText text="Rejoining your match..." color={C.accent} />
        <Button label="Cancel" onClick={() => svc.leaveMatch()} />
      </Panel>
    );
  }
  if (!offer) return null;
  const take = () => {
    if (offer.stored) svc.rejoin(offer.stored);
    else svc.rejoinOffered();
  };
  return (
    <Panel className="fp-banner">
      <PixelText text="Your match is still running" color={C.accent} />
      <div className="fp-banner-actions">
        <Button label="Rejoin match" onClick={take} primary autoFocus />
        <Button label="Forget" onClick={() => svc.forgetMatch()} />
      </div>
    </Panel>
  );
}
