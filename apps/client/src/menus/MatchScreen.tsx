// In-match screen: hosts the Pixi canvas (game/match.ts) and the DOM overlays that sit outside the
// pixel HUD: loading, Esc menu (resume · settings · speed · surrender · quit), chat entry, post-match.
// The clock of a match starts once its first frame is drawn, online once everybody's is (LOADING, §3).
// Online matches (§22.4) add: the "Reconnecting..." overlay, an unstable-link note, "Continue on another
// device" (handoff code + QR), Leave match (the base keeps running on Autopilot), and the notices for a seat
// that moved to another device or a match that ended while away.
import { useEffect, useReducer, useRef, useState } from 'react';
import { GameClient } from '../game/client';
import { finaleTitle, type FinaleState } from '../game/finale';
import { NO_INSETS, resolveLayout, screenHudScale } from '../game/layout';
import { mountMatch, type MatchHandle } from '../game/match';
import type { Settings } from '../game/settings';
import { createClientState } from '../game/state';
import { createLocalTransport } from '../net/localTransport';
import type { OnlineService } from '../net/online';
import { useOnline } from '../net/onlineClient';
import type { LocalMatchConfig } from '../net/protocol';
import { RemoteTransport } from '../net/remoteTransport';
import type { MatchTransport, NetStatus } from '../net/transport';
import { EndScreens, type EndNews } from './EndScreens';
import { PostMatch, type ResultAction } from './PostMatch';
import { LoadingScreen } from './LoadingScreen';
import { handoffLink, rematchLabel, rematchNews } from './lobbyText';
import { linkText, OutdatedPanel, useTicker } from './onlineWidgets';
import { Button, C, Panel, PixelText } from './pixel';
import { QrCode } from './Qr';
import { SettingsScreen } from './SettingsScreen';

export type MatchSource =
  | {
      kind: 'local';
      config: LocalMatchConfig;
      /** ?bench=N: renderer benchmark scene. */
      bench?: number;
      /** Run the sim on the main thread instead of a worker. */
      noWorker?: boolean;
      speed?: 1 | 2 | 4;
    }
  | { kind: 'remote'; svc: OnlineService; matchId: string };

export interface MatchScreenProps {
  source: MatchSource;
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  onQuit: () => void;
  /** After an offline match: the same one again, or back to its setup. */
  onRematch?: () => void;
  onSetup?: () => void;
}

function createTransport(source: MatchSource): MatchTransport {
  if (source.kind === 'remote') return new RemoteTransport(source.svc, { matchId: source.matchId });
  return createLocalTransport({ ...source.config, speed: source.speed ?? 1, startPaused: true }, { forceMainThread: source.noWorker });
}

export function MatchScreen({ source, settings, onSettingsChange, onQuit, onRematch, onSetup }: MatchScreenProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const clientRef = useRef<GameClient | null>(null);
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const [showSettings, setShowSettings] = useState(false);
  const [showHandoff, setShowHandoff] = useState(false);
  const [confirmSurrender, setConfirmSurrender] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);
  const [drawn, setDrawn] = useState(false);
  const remote = source.kind === 'remote' ? source : null;
  const online = useOnline(remote?.svc ?? null);

  // ---- create transport + client + canvas (once per match) ----
  useEffect(() => {
    const host = hostRef.current!;
    let handle: MatchHandle | null = null;
    let cancelled = false;
    const transport = createTransport(source);
    const screen = { w: 1, h: 1, cssW: 1, cssH: 1, dpr: window.devicePixelRatio || 1, safe: NO_INSETS };
    const state = createClientState(settings, resolveLayout(settings), screen, 1, 1);
    state.bench = source.kind === 'local' ? (source.bench ?? 0) : 0;
    const client = new GameClient({ transport, state });
    clientRef.current = client;
    (window as unknown as { __fallpoint?: unknown }).__fallpoint = client; // debugging / e2e hooks
    const offUi = client.onUi(rerender);
    const onDrawn = () => {
      if (cancelled) return;
      setDrawn(true);
      if (source.kind === 'remote') source.svc.loaded();
      else if (!state.menuOpen) transport.setPaused(false);
    };
    mountMatch(host, client, onDrawn)
      .then((h) => {
        if (cancelled) h.destroy();
        else {
          handle = h;
          h.app.canvas.focus();
        }
      })
      .catch((e: unknown) => {
        console.error('[match] mount failed', e);
        if (!cancelled) setMountError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
      offUi();
      handle?.destroy();
      client.destroy(); // closes the transport
      clientRef.current = null;
    };
    // Deliberately keyed on the match only: settings changes are applied below without remounting.
  }, [source]);

  // ---- live settings changes ----
  useEffect(() => {
    const c = clientRef.current;
    if (!c) return;
    const st = c.state;
    st.settings = settings;
    st.preset = settings.preset;
    st.layout = resolveLayout(settings);
    st.hudScale = screenHudScale(st.layout, st.screen, settings.hudScaleStep);
  }, [settings]);
  // ...and those made on the HUD (auto-buy in the trade window), to keep them.
  useEffect(() => clientRef.current?.intents.on('Setting', (i) => onSettingsChange({ ...settings, [i.key]: i.value })), [source, settings, onSettingsChange]);

  const client = clientRef.current;
  const st = client?.state;
  const view = client?.view;
  const net = client?.status?.net ?? null;
  const ended = view?.phase === 'ended';
  /** Out of the match (§13.10): no base left to give up or to leave behind. */
  const out = !!st?.spectate;
  const error = mountError ?? client?.status?.error ?? null;

  const resume = () => {
    setShowSettings(false);
    setShowHandoff(false);
    setConfirmSurrender(false);
    client?.intents.emit({ t: 'Menu', open: false });
  };
  /** Post-match / match gone: this seat is done. */
  const finish = () => {
    remote?.svc.forgetMatch();
    onQuit();
  };
  /** Leave a running online match: the base stays on Autopilot; the banner can bring the player back. */
  const leave = () => {
    remote?.svc.leaveMatch();
    onQuit();
  };

  // Rematch (§3.3): offline the same setup again; online back to the lobby, where others may wait already.
  const rematch = remote ? () => remote.svc.rematch(remote.matchId) : onRematch;
  const waiting = online?.rematch && online.rematch.matchId === remote?.matchId ? online.rematch.names : [];
  let news: EndNews | null = null;
  if (online?.rematching) news = { text: online.link === 'online' ? 'Back to the lobby...' : linkText(online, Infinity).text, lasting: true };
  else if (online?.error) news = { text: online.error.msg, bad: true };
  else if (waiting.length) news = { text: rematchNews(waiting) };
  // What went wrong during the match is no news at the results.
  useEffect(() => {
    if (ended) remote?.svc.clearError();
  }, [ended, remote]);

  /** The post-match screen (§3.3), kept while the player looks around. */
  const results = (c: GameClient, f: FinaleState, shown: boolean) => {
    if (!c.info || !c.view) return null;
    const actions: ResultAction[] = [{ label: 'Look around', onClick: () => c.intents.emit({ t: 'PostMatch', show: 'look' }) }];
    if (rematch) actions.unshift({ label: rematchLabel(waiting), onClick: rematch, primary: true });
    if (onSetup) actions.splice(1, 0, { label: 'New setup', onClick: onSetup });
    actions.push({ label: remote ? 'Leave' : 'Main menu', onClick: remote ? finish : onQuit, primary: !rematch });
    const placement = c.view.you.placement;
    return <PostMatch info={c.info} sum={c.summary} {...finaleTitle(f, c.info, placement)} won={f.won} placement={placement} shown={shown} flash={!settings.reduceFlashing} actions={actions} />;
  };

  // The menu can also close from the keyboard (Esc → Menu intent): the next open starts at the main menu again.
  const menuOpen = !!st?.menuOpen;
  useEffect(() => {
    if (!menuOpen) {
      setShowSettings(false);
      setShowHandoff(false);
      setConfirmSurrender(false);
    }
  }, [menuOpen]);

  // Seat-level notices (match closed, outdated build, kicked, playing elsewhere) replace the menu and its panels.
  const blocked = !!net && (net.gone !== null || net.link === 'outdated' || net.link === 'kicked' || net.link === 'replaced');

  return (
    <div className="fp-match">
      <div ref={hostRef} className="fp-canvas-host" />
      {!error && !blocked && <LoadingScreen info={client?.info ?? null} svc={remote?.svc ?? null} drawn={drawn} />}
      {error && (
        <div className="fp-overlay fp-center">
          <Panel className="fp-menu">
            <PixelText text="Match error" font="header" color={C.bad} />
            <PixelText text={error.split('\n')[0].slice(0, 80)} color={C.text} />
            <Button label="Quit to menu" onClick={remote ? leave : onQuit} wide />
          </Panel>
        </div>
      )}
      {remote && net && client?.ready && !ended && <NetOverlay net={net} svc={remote.svc} base={!out} onMenu={finish} onLeave={leave} />}
      {st?.chatOpen && client && (
        <form
          className="fp-chat"
          onSubmit={(e) => {
            e.preventDefault();
            const input = (e.currentTarget.elements.namedItem('msg') as HTMLInputElement).value;
            client.intents.emit({ t: 'Chat', text: input, team: st.chatOpen!.team });
          }}
        >
          <PixelText text={st.chatOpen.team ? 'Team:' : client.teamOut ? 'Spectators:' : 'All:'} color={C.accent} />
          <input name="msg" autoFocus maxLength={200} onKeyDown={(e) => e.key === 'Escape' && client.intents.emit({ t: 'Cancel' })} />
        </form>
      )}
      {st?.menuOpen && !showSettings && !showHandoff && !ended && !blocked && client && (
        <div className="fp-overlay fp-center">
          <Panel className="fp-menu">
            <PixelText text={remote ? 'Menu' : 'Paused'} font="header" color={C.accent} className="fp-heading" />
            <Button label="Resume" onClick={resume} primary wide autoFocus />
            <Button label="Settings" onClick={() => setShowSettings(true)} wide />
            {client.transport.kind === 'local' && (
              <div className="fp-speed">
                <PixelText text="Game speed" color={C.dim} />
                {([1, 2, 4] as const).map((s) => (
                  <button key={s} type="button" className={`fp-tab${st.speed === s ? ' fp-tab-on' : ''}`} onClick={() => client.intents.emit({ t: 'Speed', speed: s })} aria-label={`Speed ${s}x`}>
                    <PixelText text={`${s}x`} color={st.speed === s ? C.bg : C.text} />
                  </button>
                ))}
              </div>
            )}
            {remote && (
              <Button
                label="Continue on another device"
                onClick={() => {
                  remote.svc.createHandoff();
                  setShowHandoff(true);
                }}
                wide
              />
            )}
            {out ? null : confirmSurrender ? (
              <Button
                label="Confirm surrender"
                danger
                wide
                onClick={() => {
                  client.intents.emit({ t: 'Surrender' });
                  resume();
                }}
              />
            ) : (
              <Button label="Surrender" onClick={() => setConfirmSurrender(true)} wide />
            )}
            {remote ? <Button label="Leave match" note={out ? undefined : 'Your base runs on Autopilot'} onClick={leave} wide /> : <Button label="Quit to menu" onClick={onQuit} wide />}
          </Panel>
        </div>
      )}
      {st?.menuOpen && showSettings && !blocked && <SettingsScreen settings={settings} onChange={onSettingsChange} onBack={() => setShowSettings(false)} overlay />}
      {st?.menuOpen && showHandoff && !blocked && remote && <HandoffPanel svc={remote.svc} onBack={() => setShowHandoff(false)} />}
      {ended && client && <EndScreens client={client} results={(shown) => results(client, client.state.finale!, shown)} news={news} />}
    </div>
  );
}

/** Online link state over the match (§22.4): reconnect overlay, unstable link, seat moved, match gone. */
function NetOverlay({ net, svc, base, onMenu, onLeave }: { net: NetStatus; svc: OnlineService; base: boolean; onMenu: () => void; onLeave: () => void }) {
  const now = useTicker(net.link === 'reconnecting', 500);
  if (net.link === 'outdated') {
    return (
      <div className="fp-overlay fp-center">
        <OutdatedPanel />
      </div>
    );
  }
  if (net.gone === 'replaced' || net.link === 'replaced') {
    return (
      <div className="fp-overlay fp-center">
        <Panel className="fp-menu">
          <PixelText text="Playing elsewhere" font="header" color={C.accent} className="fp-heading" />
          <PixelText text="This match continues on another tab or device." color={C.text} />
          <Button
            label="Take it back here"
            onClick={() => {
              const seat = svc.storedSeat();
              if (seat) svc.rejoin(seat);
              else svc.connect();
            }}
            primary
            wide
          />
          <Button label="Main menu" onClick={onMenu} wide />
        </Panel>
      </div>
    );
  }
  if (net.gone === 'over') {
    return (
      <div className="fp-overlay fp-center">
        <Panel className="fp-menu">
          <PixelText text="Match closed" font="header" color={C.accent} className="fp-heading" />
          <PixelText text="This match is over or no longer has your seat." color={C.text} />
          <Button label="Return to menu" onClick={onMenu} primary wide autoFocus />
        </Panel>
      </div>
    );
  }
  if (net.link === 'kicked') {
    return (
      <div className="fp-overlay fp-center">
        <Panel className="fp-menu">
          <PixelText text="Disconnected" font="header" color={C.bad} className="fp-heading" />
          <Button label="Reconnect" onClick={() => svc.connect()} primary wide />
          <Button label="Leave match" onClick={onLeave} wide />
        </Panel>
      </div>
    );
  }
  if (net.link !== 'online' || net.syncing) {
    const wait = net.retryAt ? Math.max(0, Math.ceil((net.retryAt - now) / 1000)) : 0;
    const title = net.moving ? 'Server restarting' : net.link === 'online' ? 'Catching up' : 'Reconnecting';
    const sub = net.link === 'online' ? 'Getting the latest state...' : wait > 0 ? `Next try in ${wait} s (attempt ${net.attempts})` : 'Trying now...';
    return (
      <div className="fp-overlay fp-center fp-passive">
        <Panel className="fp-netpanel">
          <PixelText text={`${title}...`} font="header" color={C.accent} />
          <PixelText text={sub} color={C.text} />
          {base && <PixelText text="Your base keeps running on Autopilot" color={C.dim} />}
        </Panel>
      </div>
    );
  }
  if (net.stalled) {
    return (
      <div className="fp-netnote fp-passive">
        <PixelText text="Link unstable..." color={C.orange} />
      </div>
    );
  }
  return null;
}

/** "Continue on another device" (§22.4): a 6-character code, valid 2 minutes, and a QR of the claim link. */
function HandoffPanel({ svc, onBack }: { svc: OnlineService; onBack: () => void }) {
  const st = useOnline(svc);
  const now = useTicker(true, 500);
  const h = st.handoff;
  const left = h ? Math.max(0, Math.ceil((h.expiresAt - now) / 1000)) : 0;
  return (
    <div className="fp-overlay fp-center">
      <Panel className="fp-menu fp-handoff">
        <PixelText text="Continue on another device" font="header" color={C.accent} className="fp-heading" />
        {h && left > 0 ? (
          <>
            <PixelText text={h.code} font="header" mul={2} color={C.white} />
            <QrCode text={handoffLink(location.origin, h.code)} label={`QR code for handoff code ${h.code}`} />
            <PixelText text="Scan it, or enter the code there:" color={C.text} />
            <PixelText text="Play online, Join by code, Handoff code" color={C.dim} />
            <PixelText text={`Valid for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}. This device leaves the match.`} color={C.dim} />
          </>
        ) : (
          <PixelText text={st.error?.msg ?? (h ? 'The code expired' : 'Getting a code...')} color={C.text} />
        )}
        {(!h || left === 0) && <Button label="New code" onClick={() => svc.createHandoff()} wide />}
        <Button label="Back" onClick={onBack} wide autoFocus />
      </Panel>
    </div>
  );
}
