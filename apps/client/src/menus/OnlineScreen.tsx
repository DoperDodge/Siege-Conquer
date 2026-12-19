// Play online (§18.8): Quick Play · Browse Lobbies · Create Lobby · Join by Code, plus the nickname, the link
// state, the Rejoin banner and "continue a match from another device" (handoff claim, §22.4).
import { NET } from '@fallpoint/shared/data/net';
import { QUICK_MODES, type LobbyRow, type QuickMode } from '@fallpoint/shared/net/protocol';
import type { GameMode, LobbySettings } from '@fallpoint/shared/sim/settings';
import { useEffect, useState } from 'react';
import type { Settings } from '../game/settings';
import type { OnlineService, OnlineState } from '../net/online';
import { normalizeCode } from '../net/session';
import { LOBBY_MODES, lobbyMapIds, lobbyRowColumns, mapBlurb, mapName, maxPlayersOptions, modeName, settingRows } from './lobbyText';
import { MapThumb } from './MapThumb';
import { ErrorLine, LinkPill, OutdatedPanel, RejoinBanner } from './onlineWidgets';
import { Button, C, OptionRow, Panel, PixelText, TextInput } from './pixel';

export interface OnlineScreenProps {
  svc: OnlineService;
  st: OnlineState;
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  onBack: () => void;
  /** From the URL (/join/CODE, ?handoff=CODE): done once the link is up. */
  pending: { join?: string; handoff?: string } | null;
  onPendingDone: () => void;
}

type Tab = 'quick' | 'browse' | 'create' | 'join';
const TABS: [Tab, string][] = [
  ['quick', 'Quick Play'],
  ['browse', 'Browse'],
  ['create', 'Create'],
  ['join', 'Join by code'],
];
const LIST_REFRESH_MS = 5000;

const QUICK_BLURB: Record<QuickMode, string> = {
  royale: 'Free for all, last core standing',
  classic: 'Plain conquest: no caches or relics',
  duel: 'One on one on a small map',
};

export function cleanNickname(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, NET.maxNameChars);
}

export function OnlineScreen({ svc, st, settings, onSettingsChange, onBack, pending, onPendingDone }: OnlineScreenProps) {
  const [tab, setTab] = useState<Tab>(pending?.join || pending?.handoff ? 'join' : 'browse');
  const online = st.link === 'online';

  useEffect(() => svc.connect(), [svc]);

  // Links from the URL wait for the connection.
  useEffect(() => {
    if (!online || !pending) return;
    if (pending.handoff) svc.claimHandoff(pending.handoff);
    else if (pending.join) svc.joinLobby(pending.join);
    onPendingDone();
  }, [online, pending, svc, onPendingDone]);

  if (st.link === 'outdated') {
    return (
      <div className="fp-screen fp-center">
        <OutdatedPanel />
      </div>
    );
  }

  return (
    <div className="fp-screen fp-center">
      <Panel className="fp-online">
        <div className="fp-head">
          <PixelText text="Play online" font="header" color={C.accent} />
          <LinkPill st={st} />
        </div>
        <RejoinBanner svc={svc} st={st} />
        <LinkProblem svc={svc} st={st} />
        <NameRow svc={svc} st={st} settings={settings} onSettingsChange={onSettingsChange} />
        <div className="fp-tabs" role="tablist">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`fp-tab${tab === id ? ' fp-tab-on' : ''}`}
              onClick={() => {
                svc.clearError();
                setTab(id);
              }}
            >
              <PixelText text={label} color={tab === id ? C.bg : C.text} />
            </button>
          ))}
        </div>
        <div className="fp-tabbody">
          {tab === 'quick' && <QuickTab svc={svc} online={online} />}
          {tab === 'browse' && <BrowseTab svc={svc} st={st} online={online} />}
          {tab === 'create' && <CreateTab svc={svc} online={online} playerName={st.name || settings.playerName} />}
          {tab === 'join' && <JoinTab svc={svc} online={online} initialCode={pending?.join ?? ''} />}
        </div>
        <LobbyNotice st={st} />
        <ErrorLine st={st} />
        <div className="fp-actions">
          <Button label="Back" onClick={onBack} />
        </div>
      </Panel>
    </div>
  );
}

function LinkProblem({ svc, st }: { svc: OnlineService; st: OnlineState }) {
  if (st.link !== 'replaced' && st.link !== 'kicked' && st.link !== 'closed') return null;
  const text = st.link === 'replaced' ? 'This game is open in another tab or device' : (st.error?.msg ?? 'Disconnected');
  return (
    <Panel className="fp-banner">
      <PixelText text={text.slice(0, 60)} color={C.orange} />
      <Button label={st.link === 'replaced' ? 'Play here' : 'Reconnect'} onClick={() => svc.connect()} />
    </Panel>
  );
}

function LobbyNotice({ st }: { st: OnlineState }) {
  const text = st.lobbyLeft === 'kicked' ? 'You were removed from the lobby' : st.lobbyLeft === 'closed' ? 'The lobby closed' : st.lobbyLeft === 'started' ? 'Starting the match...' : null;
  return text ? <PixelText text={text} color={st.lobbyLeft === 'started' ? C.accent : C.orange} /> : null;
}

function NameRow({ svc, st, settings, onSettingsChange }: { svc: OnlineService; st: OnlineState; settings: Settings; onSettingsChange: (s: Settings) => void }) {
  const [name, setName] = useState(st.name || settings.playerName);
  useEffect(() => setName(st.name || settings.playerName), [st.name, settings.playerName]);
  const commit = () => {
    const clean = cleanNickname(name);
    if (!clean) return setName(st.name || settings.playerName);
    if (clean === st.name && clean === settings.playerName) return;
    onSettingsChange({ ...settings, playerName: clean });
    svc.setName(clean);
  };
  return (
    <div className="fp-row">
      <PixelText text="Nickname" color={C.dim} />
      <TextInput label="Nickname" value={name} onChange={setName} onBlur={commit} onEnter={commit} maxLength={NET.maxNameChars} width={110} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------ Quick Play
function QuickTab({ svc, online }: { svc: OnlineService; online: boolean }) {
  const [mode, setMode] = useState<QuickMode>('royale');
  return (
    <div className="fp-col">
      <OptionRow label="Mode" value={mode} options={QUICK_MODES} format={(m) => modeName(m)} onChange={setMode} />
      <PixelText text={QUICK_BLURB[mode]} color={C.dim} />
      <PixelText text={`Starts when full, or after ${NET.quickPlayFillMs / 1000} s with bots`} color={C.dim} />
      <Button label="Find a match" onClick={() => svc.quickPlay(mode)} disabled={!online} primary wide autoFocus />
    </div>
  );
}

// ------------------------------------------------------------------------------------------ browser
function BrowseTab({ svc, st, online }: { svc: OnlineService; st: OnlineState; online: boolean }) {
  const [pwFor, setPwFor] = useState<LobbyRow | null>(null);
  const [pw, setPw] = useState('');
  useEffect(() => {
    if (!online) return;
    svc.listLobbies();
    const id = setInterval(() => svc.listLobbies(), LIST_REFRESH_MS);
    return () => clearInterval(id);
  }, [online, svc]);
  const rows = st.lobbies;
  const join = (r: LobbyRow) => {
    svc.clearError();
    if (r.locked) {
      setPwFor(r);
      setPw('');
    } else svc.joinLobby(r.code);
  };
  return (
    <div className="fp-col">
      <div className="fp-list" role="list">
        {rows === null ? (
          <PixelText text={online ? 'Loading lobbies...' : 'Waiting for the server...'} color={C.dim} />
        ) : rows.length === 0 ? (
          <PixelText text="No open lobbies yet: create one or use Quick Play" color={C.dim} />
        ) : (
          rows.map((r) => {
            const col = lobbyRowColumns(r);
            const full = r.players >= r.maxPlayers;
            return (
              <button key={r.id} type="button" role="listitem" className="fp-lrow" disabled={full || r.inProgress || !online} onClick={() => join(r)} aria-label={`Join ${r.name}`}>
                <MapThumb mapId={r.mapId} size={20} />
                <span className="fp-lrow-main">
                  <PixelText text={col.name} color={C.white} />
                  <PixelText text={`${col.mode}  ${col.map}${r.host ? `  host ${r.host}` : ''}`} color={C.dim} />
                </span>
                <span className="fp-lrow-side">
                  <PixelText text={col.players} color={full ? C.dim : C.green} />
                  <PixelText text={r.inProgress ? 'In progress' : r.locked ? 'Password' : r.quick ? 'Quick' : ' '} color={C.dim} />
                </span>
              </button>
            );
          })
        )}
      </div>
      {pwFor && (
        <div className="fp-row">
          <PixelText text={`Password for ${pwFor.name}`.slice(0, 32)} color={C.dim} />
          <TextInput label="Lobby password" type="password" value={pw} onChange={setPw} onEnter={() => svc.joinLobby(pwFor.code, pw)} autoFocus width={90} />
          <Button label="Join" onClick={() => svc.joinLobby(pwFor.code, pw)} primary />
        </div>
      )}
      <Button label="Refresh" onClick={() => svc.listLobbies()} disabled={!online} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------ create
function CreateTab({ svc, online, playerName }: { svc: OnlineService; online: boolean; playerName: string }) {
  const [name, setName] = useState(`${playerName}'s lobby`.slice(0, NET.maxLobbyNameChars));
  const [mode, setMode] = useState<GameMode>('royale');
  const [mapId, setMapId] = useState('random');
  const playerOptions = maxPlayersOptions(mapId);
  const [maxPlayers, setMaxPlayers] = useState(playerOptions.at(-1) ?? 4);
  const [teams, setTeams] = useState<LobbySettings['teams']>('ffa');
  const [visibility, setVisibility] = useState<LobbySettings['visibility']>('public');
  const [password, setPassword] = useState('');
  const teamRow = settingRows().find((r) => r.key === 'teams')!;
  const visRow = settingRows().find((r) => r.key === 'visibility')!;
  const players = mode === 'duel' ? 2 : Math.min(maxPlayers, playerOptions.at(-1) ?? maxPlayers);
  const create = () => {
    svc.clearError();
    const s: Partial<LobbySettings> = { mode, mapId, maxPlayers: players, teams: mode === 'duel' ? 'ffa' : mode === 'squads' && teams === 'ffa' ? '2s' : teams, visibility };
    svc.createLobby(name.trim() || `${playerName}'s lobby`, s, password || undefined);
  };
  return (
    <div className="fp-col">
      <div className="fp-row">
        <PixelText text="Lobby name" color={C.dim} />
        <TextInput label="Lobby name" value={name} onChange={setName} maxLength={NET.maxLobbyNameChars} width={140} />
      </div>
      <OptionRow label="Mode" value={mode} options={LOBBY_MODES} format={modeName} onChange={setMode} />
      <div className="fp-maprow">
        <MapThumb mapId={mapId} size={40} />
        <div className="fp-col">
          <OptionRow
            label="Map"
            value={mapId}
            options={lobbyMapIds()}
            format={mapName}
            onChange={(id) => {
              setMapId(id);
              setMaxPlayers(maxPlayersOptions(id).at(-1) ?? 4);
            }}
          />
          <PixelText text={mapBlurb(mapId)} color={C.dim} />
        </div>
      </div>
      {mode !== 'duel' && <OptionRow label="Max players" value={players} options={playerOptions} onChange={setMaxPlayers} />}
      {mode !== 'duel' && <OptionRow label={teamRow.label} value={teams} options={teamRow.options as LobbySettings['teams'][]} format={teamRow.format} onChange={setTeams} />}
      <OptionRow label={visRow.label} value={visibility} options={visRow.options as LobbySettings['visibility'][]} format={visRow.format} onChange={setVisibility} />
      <div className="fp-row">
        <PixelText text="Password (optional)" color={C.dim} />
        <TextInput label="Lobby password" type="password" value={password} onChange={setPassword} maxLength={64} width={110} />
      </div>
      <PixelText text="The host can change every rule in the lobby" color={C.dim} />
      <Button label="Create lobby" onClick={create} disabled={!online} primary wide />
    </div>
  );
}

// ------------------------------------------------------------------------------------------ join by code
function JoinTab({ svc, online, initialCode }: { svc: OnlineService; online: boolean; initialCode: string }) {
  const [code, setCode] = useState(initialCode);
  const [password, setPassword] = useState('');
  const [handoff, setHandoff] = useState('');
  const lobbyCode = normalizeCode(code);
  const handoffCode = normalizeCode(handoff);
  const join = () => {
    svc.clearError();
    if (lobbyCode) svc.joinLobby(lobbyCode, password || undefined);
  };
  const claim = () => {
    svc.clearError();
    if (handoffCode) svc.claimHandoff(handoffCode);
  };
  return (
    <div className="fp-col">
      <div className="fp-row">
        <PixelText text="Lobby code" color={C.dim} />
        <TextInput label="Lobby code" value={code} onChange={setCode} onEnter={join} maxLength={8} width={70} upper autoFocus placeholder="ABC123" />
      </div>
      <div className="fp-row">
        <PixelText text="Password (if any)" color={C.dim} />
        <TextInput label="Lobby password" type="password" value={password} onChange={setPassword} onEnter={join} maxLength={64} width={90} />
      </div>
      <Button label="Join lobby" onClick={join} disabled={!online || !lobbyCode} primary wide />
      <PixelText text="Continue a match from another device" color={C.accent} className="fp-subhead" />
      <PixelText text="In the match: Menu, Continue on another device" color={C.dim} />
      <div className="fp-row">
        <PixelText text="Handoff code" color={C.dim} />
        <TextInput label="Handoff code" value={handoff} onChange={setHandoff} onEnter={claim} maxLength={8} width={70} upper placeholder="XYZ789" />
      </div>
      <Button label="Take over the match" onClick={claim} disabled={!online || !handoffCode} wide />
    </div>
  );
}
