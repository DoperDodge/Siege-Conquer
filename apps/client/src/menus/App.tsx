// App shell: main menu → skirmish setup → match, settings (§18.8), and the online screens (Play online, lobby
// room, online match). URL hooks (?skirmish=1..., ?bench=N) jump straight into an offline match for testing;
// /join/CODE opens a lobby and ?handoff=CODE takes over a match from another device (§22.3–22.4).
//
// The online screens follow the OnlineService: a lobby state shows the lobby room, a match seat (MATCH_START)
// opens the online match, wherever the player was in the menus. At load, a stored seat younger than 10 minutes
// rejoins on its own (§22.4); an older one, or one the player left, shows the Rejoin banner.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadSettings, saveSettings, type Settings } from '../game/settings';
import { loadSkirmishSetup, randomSeed, rematchConfig, saveSkirmishSetup, skirmishToConfig, type SkirmishSetup, type UrlLaunch } from '../game/skirmish';
import { online, useOnline } from '../net/onlineClient';
import { handoffCodeFromUrl, joinCodeFromUrl, loadStoredMatch } from '../net/session';
import { LobbyScreen } from './LobbyScreen';
import { MainMenu } from './MainMenu';
import { MatchScreen, type MatchSource } from './MatchScreen';
import { OnlineScreen } from './OnlineScreen';
import { ScaleContext, useMenuView, ViewContext } from './pixel';
import { SettingsScreen } from './SettingsScreen';
import { SkirmishScreen } from './SkirmishScreen';

type Screen =
  | { k: 'main' }
  | { k: 'skirmish' }
  | { k: 'settings' }
  | { k: 'match'; source: MatchSource; id: number }
  | { k: 'online' }
  | { k: 'remote'; matchId: string; source: MatchSource; id: number };

interface UrlLinks {
  join?: string;
  handoff?: string;
}

let matchSeq = 0;
/** sessionStorage flag: this tab was on the online screens (a reload goes back there, lobby seat included). */
const ONLINE_FLAG = 'fallpoint.online.v1';

function readLinks(): UrlLinks | null {
  if (typeof location === 'undefined') return null;
  const join = joinCodeFromUrl(location) ?? undefined;
  const handoff = handoffCodeFromUrl(location) ?? undefined;
  if (!join && !handoff) return null;
  // Strip the link so a reload doesn't join again (other test hooks such as ?server= stay).
  const q = new URLSearchParams(location.search);
  q.delete('join');
  q.delete('handoff');
  const search = q.toString();
  history.replaceState(null, '', `${location.pathname.startsWith('/join/') ? '/' : location.pathname}${search ? `?${search}` : ''}`);
  return { join, handoff };
}

function flag(on?: boolean): boolean {
  try {
    if (on === undefined) return sessionStorage.getItem(ONLINE_FLAG) === '1';
    if (on) sessionStorage.setItem(ONLINE_FLAG, '1');
    else sessionStorage.removeItem(ONLINE_FLAG);
    return on;
  } catch {
    return false;
  }
}

function initialScreen(launch: UrlLaunch, setup: SkirmishSetup, links: UrlLinks | null): Screen {
  if (launch.bench > 0) {
    // The benchmark measures the match view: no drop phase (the Orbital View would replace the scene).
    const cfg = skirmishToConfig({ ...setup, mapId: launch.setup.mapId ?? 'sandbox', bots: 1, ...launch.setup, skipDrop: true }, launch.seed ?? 1);
    return { k: 'match', source: { kind: 'local', config: cfg, bench: launch.bench, noWorker: launch.noWorker, speed: launch.speed }, id: ++matchSeq };
  }
  if (launch.skirmish) {
    const cfg = skirmishToConfig({ ...setup, ...launch.setup }, launch.seed ?? randomSeed());
    return { k: 'match', source: { kind: 'local', config: cfg, noWorker: launch.noWorker, speed: launch.speed }, id: ++matchSeq };
  }
  if (links || flag()) return { k: 'online' };
  return { k: 'main' };
}

export function App({ launch }: { launch: UrlLaunch }) {
  const { scale, view } = useMenuView();
  const svc = useMemo(() => online(), []);
  const st = useOnline(svc);
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [setup, setSetup] = useState<SkirmishSetup>(() => ({ ...loadSkirmishSetup(), playerName: loadSettings().playerName }));
  const [links, setLinks] = useState<UrlLinks | null>(() => (launch.skirmish || launch.bench ? null : readLinks()));
  const [screen, setScreen] = useState<Screen>(() => initialScreen(launch, setup, links));

  // At load: take a recent seat back on its own (§22.4), or connect so the banner can offer an older one.
  useEffect(() => {
    if (launch.skirmish || launch.bench || links?.handoff) return;
    if (svc.resumeStored()) return;
    if (loadStoredMatch()) svc.connect();
  }, []); // only once, at load

  // A match seat opens the online match wherever the player is in the menus (not over an offline match).
  const seat = st.match?.matchId ?? null;
  useEffect(() => {
    if (!seat) return;
    setScreen((cur) => (cur.k === 'match' || (cur.k === 'remote' && cur.matchId === seat) ? cur : { k: 'remote', matchId: seat, source: { kind: 'remote', svc, matchId: seat }, id: ++matchSeq }));
  }, [seat, svc]);
  // A lobby (e.g. after a reconnect, or from the results by Rematch) shows the lobby room.
  const inLobby = st.lobby !== null;
  useEffect(() => {
    if (inLobby) setScreen((cur) => (cur.k === 'main' || cur.k === 'remote' ? { k: 'online' } : cur));
  }, [inLobby]);
  useEffect(() => {
    flag(screen.k === 'online' || screen.k === 'remote');
  }, [screen.k]);

  const changeSettings = useCallback((s: Settings) => {
    setSettings(s);
    saveSettings(s);
  }, []);
  const changeSetup = useCallback((s: SkirmishSetup) => {
    setSetup(s);
    saveSkirmishSetup(s);
  }, []);
  /** Leave an offline match; one started by the URL hooks doesn't start again on reload. */
  const leaveMatch = useCallback((to: Screen) => {
    if (launch.skirmish || launch.bench) history.replaceState(null, '', location.pathname);
    setScreen(to);
  }, [launch]);
  const quitToMenu = useCallback(() => leaveMatch({ k: 'main' }), [leaveMatch]);
  const toOnline = useCallback(() => setScreen({ k: 'online' }), []);
  const linksDone = useCallback(() => setLinks(null), []);

  let body;
  switch (screen.k) {
    case 'main':
      body = <MainMenu svc={svc} st={st} onPlayOnline={toOnline} onSkirmish={() => setScreen({ k: 'skirmish' })} onSettings={() => setScreen({ k: 'settings' })} />;
      break;
    case 'skirmish':
      body = (
        <SkirmishScreen
          setup={setup}
          onChange={changeSetup}
          onBack={() => setScreen({ k: 'main' })}
          onStart={() => setScreen({ k: 'match', source: { kind: 'local', config: skirmishToConfig(setup, randomSeed()) }, id: ++matchSeq })}
        />
      );
      break;
    case 'settings':
      body = <SettingsScreen settings={settings} onChange={changeSettings} onBack={() => setScreen({ k: 'main' })} />;
      break;
    case 'match': {
      const { source } = screen;
      // Rematch: the same players and rules on the same map, with another seed (§3.3 "reopens the same lobby").
      const again = source.kind === 'local' && !source.bench ? () => setScreen({ k: 'match', source: { ...source, config: rematchConfig(source.config) }, id: ++matchSeq }) : undefined;
      body = <MatchScreen key={screen.id} source={source} settings={settings} onSettingsChange={changeSettings} onQuit={quitToMenu} onRematch={again} onSetup={again && (() => leaveMatch({ k: 'skirmish' }))} />;
      break;
    }
    case 'remote':
      body = <MatchScreen key={screen.id} source={screen.source} settings={settings} onSettingsChange={changeSettings} onQuit={toOnline} />;
      break;
    case 'online':
      body = st.lobby ? (
        <LobbyScreen svc={svc} st={st} lobby={st.lobby} onLeave={() => svc.leaveLobby()} />
      ) : (
        <OnlineScreen
          svc={svc}
          st={st}
          settings={settings}
          onSettingsChange={changeSettings}
          onBack={() => setScreen({ k: 'main' })}
          pending={links}
          onPendingDone={linksDone}
        />
      );
      break;
  }

  return (
    <ScaleContext.Provider value={scale}>
      <ViewContext.Provider value={view}>
        <div className="fp-root" style={{ ['--px' as string]: `${scale}px` }}>
          {body}
        </div>
      </ViewContext.Provider>
    </ScaleContext.Provider>
  );
}
