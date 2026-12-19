// In-match screen: hosts the Pixi canvas (game/match.ts) and the DOM overlays that sit outside the
// pixel HUD: loading, Esc menu (resume · settings · speed · surrender · quit), chat entry, post-match.
import { useEffect, useReducer, useRef, useState } from 'react';
import { GameClient } from '../game/client';
import { computeHudScale, resolveLayout } from '../game/layout';
import { mountMatch, type MatchHandle } from '../game/match';
import type { Settings } from '../game/settings';
import { createClientState } from '../game/state';
import { createLocalTransport } from '../net/localTransport';
import type { LocalMatchConfig } from '../net/protocol';
import { Button, C, Panel, PixelText } from './pixel';
import { SettingsScreen } from './SettingsScreen';

export interface MatchScreenProps {
  config: LocalMatchConfig;
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  onQuit: () => void;
  /** ?bench=N: renderer benchmark scene. */
  bench?: number;
  /** Run the sim on the main thread instead of a worker. */
  noWorker?: boolean;
  speed?: 1 | 2 | 4;
}

const fmt = (n: number) => Math.floor(n / 1000).toLocaleString('en-US');

export function MatchScreen({ config, settings, onSettingsChange, onQuit, bench = 0, noWorker, speed = 1 }: MatchScreenProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const clientRef = useRef<GameClient | null>(null);
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const [showSettings, setShowSettings] = useState(false);
  const [confirmSurrender, setConfirmSurrender] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);

  // ---- create transport + client + canvas (once per match) ----
  useEffect(() => {
    const host = hostRef.current!;
    let handle: MatchHandle | null = null;
    let cancelled = false;
    const transport = createLocalTransport({ ...config, speed }, { forceMainThread: noWorker });
    const screen = { w: 1, h: 1, cssW: 1, cssH: 1, dpr: window.devicePixelRatio || 1 };
    const state = createClientState(settings, resolveLayout(settings), screen, 1, 1);
    state.bench = bench;
    const client = new GameClient({ transport, state });
    clientRef.current = client;
    (window as unknown as { __fallpoint?: unknown }).__fallpoint = client; // debugging / e2e hooks
    const offUi = client.onUi(rerender);
    mountMatch(host, client)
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
      client.destroy();
      clientRef.current = null;
    };
    // Deliberately keyed on the match only: settings changes are applied below without remounting.
  }, [config, bench, noWorker]);

  // ---- live settings changes ----
  useEffect(() => {
    const c = clientRef.current;
    if (!c) return;
    const st = c.state;
    st.settings = settings;
    st.preset = settings.preset;
    st.layout = resolveLayout(settings);
    st.hudScale = computeHudScale(st.screen.w, st.screen.h, settings.hudScaleStep);
  }, [settings]);

  const client = clientRef.current;
  const st = client?.state;
  const view = client?.view;
  const ended = view?.phase === 'ended';
  const error = mountError ?? client?.status?.error ?? null;
  const me = client?.info?.players[client.info.you];
  const won = ended && view && client?.info && view.winnerTeam === client.info.team;

  const resume = () => {
    setShowSettings(false);
    setConfirmSurrender(false);
    client?.intents.emit({ t: 'Menu', open: false });
  };

  // The menu can also close from the keyboard (Esc → Menu intent): the next open starts at the main menu again.
  const menuOpen = !!st?.menuOpen;
  useEffect(() => {
    if (!menuOpen) {
      setShowSettings(false);
      setConfirmSurrender(false);
    }
  }, [menuOpen]);

  return (
    <div className="fp-match">
      <div ref={hostRef} className="fp-canvas-host" />
      {!client?.ready && !error && (
        <div className="fp-overlay fp-center fp-passive">
          <PixelText text="Deploying..." font="header" color={C.accent} />
        </div>
      )}
      {error && (
        <div className="fp-overlay fp-center">
          <Panel className="fp-menu">
            <PixelText text="Match error" font="header" color={C.red} />
            <PixelText text={error.split('\n')[0].slice(0, 80)} color={C.text} />
            <Button label="Quit to menu" onClick={onQuit} wide />
          </Panel>
        </div>
      )}
      {st?.chatOpen && client && (
        <form
          className="fp-chat"
          onSubmit={(e) => {
            e.preventDefault();
            const input = (e.currentTarget.elements.namedItem('msg') as HTMLInputElement).value;
            client.intents.emit({ t: 'Chat', text: input, team: st.chatOpen!.team });
          }}
        >
          <PixelText text={st.chatOpen.team ? 'Team:' : 'All:'} color={C.accent} />
          <input name="msg" autoFocus maxLength={200} onKeyDown={(e) => e.key === 'Escape' && client.intents.emit({ t: 'Cancel' })} />
        </form>
      )}
      {st?.menuOpen && !showSettings && !ended && client && (
        <div className="fp-overlay fp-center">
          <Panel className="fp-menu">
            <PixelText text="Paused" font="header" color={C.accent} className="fp-heading" />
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
            {confirmSurrender ? (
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
            <Button label="Quit to menu" onClick={onQuit} wide />
          </Panel>
        </div>
      )}
      {st?.menuOpen && showSettings && <SettingsScreen settings={settings} onChange={onSettingsChange} onBack={() => setShowSettings(false)} overlay />}
      {ended && view && client && (
        <div className="fp-overlay fp-center">
          <Panel className="fp-menu">
            <PixelText text={won ? 'Victory' : 'Defeated'} font="header" mul={2} color={won ? C.accent : C.red} />
            <PixelText text={`${me?.name ?? 'You'}  #${view.you.placement || 1} of ${view.players.length}`} color={C.text} />
            <PixelText text={`Kills ${view.you.stats.kills}  Lost ${view.you.stats.unitsLost}  Structures destroyed ${view.you.stats.structuresKilled}`} color={C.dim} />
            <PixelText text={`Cash earned $${fmt(view.you.stats.cashEarned)}  Time ${Math.floor(view.matchSec / 60)}:${String(view.matchSec % 60).padStart(2, '0')}`} color={C.dim} />
            <Button label="Return to menu" onClick={onQuit} primary wide autoFocus />
          </Panel>
        </div>
      )}
    </div>
  );
}
