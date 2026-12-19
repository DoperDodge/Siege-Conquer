// Lobby room (§18.8, §22.3): slot list (name, faction, colour, team, ready), map preview with player count,
// settings (host edits, others view), chat, host tools (kick, add bot, lock slot, transfer host), the big READY
// button, the start countdown, and the code + share link. Quick Play lobbies have no host: they start on their
// own (full, everyone ready, or after a minute with bots).
import { FACTIONS } from '@fallpoint/shared';
import { BOT_LEVELS, type BotLevel } from '@fallpoint/shared/data/ai';
import { NET } from '@fallpoint/shared/data/net';
import type { HostAction, LobbySlot, LobbyState } from '@fallpoint/shared/net/protocol';
import type { LobbySettings } from '@fallpoint/shared/sim/settings';
import { useEffect, useRef, useState } from 'react';
import type { OnlineService, OnlineState } from '../net/online';
import {
  clock,
  colorHex,
  colorName,
  FACTION_CHOICES,
  factionName,
  joinLink,
  LOBBY_MODES,
  lobbyCounts,
  lobbyMapIds,
  lobbyStatus,
  mapBlurb,
  mapName,
  maxPlayersOptions,
  modeName,
  nextFreeColor,
  settingRows,
  slotLabel,
  takenFactions,
} from './lobbyText';
import { MapThumb } from './MapThumb';
import { ErrorLine, LinkPill, useTicker } from './onlineWidgets';
import { Button, C, FORM_TEXT_W, OptionRow, Panel, PixelText, Swatch, Swatches, TextInput, wrapLines } from './pixel';

export interface LobbyScreenProps {
  svc: OnlineService;
  st: OnlineState;
  lobby: LobbyState;
  onLeave: () => void;
}

const BOT_CHOICES = Object.keys(BOT_LEVELS) as BotLevel[];
const titled = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function LobbyScreen({ svc, st, lobby, onLeave }: LobbyScreenProps) {
  const me = lobby.slots[lobby.you];
  const isHost = !!me?.host && !lobby.quick;
  const counting = lobby.countdownMs !== null || !!lobby.quick;
  // Countdowns tick locally between server states (each state carries the time left when it was sent).
  const [stateAt, setStateAt] = useState(() => Date.now());
  useEffect(() => setStateAt(Date.now()), [lobby]);
  const now = useTicker(counting || (lobby.forceStartInMs ?? 0) > 0, 250);
  const elapsed = Math.max(0, now - stateAt);
  const live: LobbyState = {
    ...lobby,
    countdownMs: lobby.countdownMs === null ? null : Math.max(0, lobby.countdownMs - elapsed),
    forceStartInMs: lobby.forceStartInMs === null ? null : Math.max(0, lobby.forceStartInMs - elapsed),
    ...(lobby.quick ? { quick: { startsInMs: Math.max(0, lobby.quick.startsInMs - elapsed) } } : {}),
  };
  const [botLevel, setBotLevel] = useState<BotLevel>('normal');
  const host = (a: HostAction) => {
    svc.clearError();
    svc.host(a);
  };
  const counts = lobbyCounts(lobby);

  return (
    <div className="fp-screen">
      <div className="fp-lobby">
        <Panel className="fp-lobby-head">
          <div className="fp-head">
            <PixelText text={lobby.name} font="header" color={C.accent} />
            <LinkPill st={st} />
          </div>
          <div className="fp-head">
            <PixelText text={`${modeName(lobby.settings.mode)}  ${counts.players}/${lobby.slots.filter((s) => s.kind !== 'closed').length} players`} color={C.text} />
            <ShareCode code={lobby.code} hasPassword={lobby.hasPassword} />
          </div>
        </Panel>

        <Panel className="fp-lobby-slots">
          <PixelText text="Players" color={C.accent} className="fp-subhead" />
          {lobby.slots.map((s) => (
            <SlotRow key={s.index} svc={svc} lobby={lobby} slot={s} isHost={isHost} botLevel={botLevel} host={host} />
          ))}
          {isHost && (
            <OptionRow label="New bots" value={botLevel} options={BOT_CHOICES} format={titled} onChange={setBotLevel} hint={botLevel === 'brutal' ? 'Hard, with faster hands' : undefined} />
          )}
          <FactionInfo slot={me} />
        </Panel>

        <Panel className="fp-lobby-side">
          <MapPanel lobby={lobby} />
          <SettingsPanel lobby={lobby} editable={isHost} onChange={(settings) => host({ action: 'settings', settings })} />
        </Panel>

        <Panel className="fp-lobby-chat">
          <ChatBox svc={svc} lobby={lobby} />
        </Panel>

        <Panel className="fp-lobby-foot">
          <ErrorLine st={st} />
          <div className="fp-foot">
            <Button label="Leave" onClick={onLeave} />
            <span className="fp-status">
              <PixelText
                text={live.quick && live.countdownMs === null ? `Starts in ${clock(live.quick.startsInMs / 1000)} with bots` : lobbyStatus(live)}
                color={live.countdownMs !== null ? C.accent : C.text}
              />
            </span>
            {isHost && live.forceStartInMs !== null && live.countdownMs === null && (
              <Button
                label={live.forceStartInMs > 0 ? `Force start ${Math.ceil(live.forceStartInMs / 1000)}` : 'Force start'}
                onClick={() => host({ action: 'force_start' })}
                disabled={live.forceStartInMs > 0}
                danger
              />
            )}
            <button type="button" className={`fp-btn fp-ready${me?.ready ? ' fp-ready-on' : ''}`} onClick={() => svc.setReady(!me?.ready)} aria-pressed={!!me?.ready}>
              <PixelText text={me?.ready ? 'Ready!' : 'Ready'} font="header" color={me?.ready ? C.bg : C.white} />
            </button>
          </div>
        </Panel>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ header
function ShareCode({ code, hasPassword }: { code: string; hasPassword: boolean }) {
  const [copied, setCopied] = useState(false);
  const link = joinLink(location.origin, code);
  const share = async () => {
    try {
      if (typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ title: 'FALLPOINT lobby', text: `Join my FALLPOINT lobby: ${code}`, url: link });
        return;
      }
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard refused (insecure origin, denied): the code is on screen anyway.
    }
  };
  return (
    <span className="fp-share">
      <PixelText text={`Code ${code}${hasPassword ? '  (password)' : ''}`} color={C.white} />
      <Button label={copied ? 'Link copied' : 'Share link'} onClick={() => void share()} />
    </span>
  );
}

// ------------------------------------------------------------------------------------------ slots
function SlotRow({ svc, lobby, slot: s, isHost, botLevel, host }: { svc: OnlineService; lobby: LobbyState; slot: LobbySlot; isHost: boolean; botLevel: BotLevel; host: (a: HostAction) => void }) {
  const mine = s.index === lobby.you;
  const taken = s.kind === 'human' || s.kind === 'bot';
  const teamed = lobby.settings.teams !== 'ffa';
  const customTeams = lobby.settings.teams === 'custom';
  const nameColor = !taken ? C.dim : mine ? C.accent : s.connected ? C.white : C.dim;
  const tags = [s.host && !lobby.quick ? 'Host' : '', s.kind === 'human' && !s.connected ? 'Link lost' : '', teamed && taken ? `Team ${s.team + 1}` : ''].filter(Boolean).join('  ');
  const blocked = takenFactions(lobby);
  const factions = FACTION_CHOICES.filter((f) => f === 'random' || !blocked.has(f) || f === s.faction);
  const color = (dir: 1 | -1) => {
    const c = nextFreeColor(lobby, s.color, dir);
    if (c !== null) svc.setSlot({ color: c });
  };
  return (
    <div className={`fp-slot${mine ? ' fp-slot-me' : ''}`}>
      <span className="fp-slot-who">
        {taken ? (
          <button type="button" className="fp-arrow fp-colorbtn" disabled={!mine} onClick={() => color(1)} aria-label={`Colour ${colorName(s.color)}${mine ? ': change' : ''}`}>
            <Swatch color={colorHex(s.color)} />
          </button>
        ) : (
          <span className="fp-colorbtn" />
        )}
        <span className="fp-slot-name">
          <PixelText text={`${slotLabel(s)}${mine ? ' (you)' : ''}`.slice(0, 24)} color={nameColor} />
          {tags && <PixelText text={tags} color={s.kind === 'human' && !s.connected ? C.orange : C.dim} />}
        </span>
      </span>
      {taken && (
        <span className="fp-slot-pick">
          {mine ? (
            <OptionRow label="Faction" value={s.faction} options={factions} format={factionName} onChange={(f) => svc.setSlot({ faction: f })} />
          ) : (
            <PixelText text={factionName(s.faction)} color={C.text} />
          )}
          {mine && customTeams && <OptionRow label="Team" value={s.team} options={Array.from({ length: lobby.slots.length }, (_, i) => i)} format={(t) => `Team ${t + 1}`} onChange={(t) => svc.setSlot({ team: t })} />}
        </span>
      )}
      <span className="fp-slot-state">
        {s.kind === 'human' && <PixelText text={s.ready ? 'Ready' : 'Not ready'} color={s.ready ? C.green : C.dim} />}
        {isHost && s.kind === 'open' && (
          <>
            <Button label="+ Bot" onClick={() => host({ action: 'add_bot', slot: s.index, level: botLevel })} />
            <Button label="Lock" onClick={() => host({ action: 'lock', slot: s.index })} />
          </>
        )}
        {isHost && s.kind === 'closed' && <Button label="Unlock" onClick={() => host({ action: 'unlock', slot: s.index })} />}
        {isHost && s.kind === 'bot' && <Button label="Remove" onClick={() => host({ action: 'remove_bot', slot: s.index })} />}
        {isHost && s.kind === 'human' && !mine && (
          <>
            <Button label="Make host" onClick={() => host({ action: 'transfer', slot: s.index })} />
            <Button label="Kick" onClick={() => host({ action: 'kick', slot: s.index })} danger />
          </>
        )}
      </span>
    </div>
  );
}

/** The own faction (placeholder picker, §18.8): palette strip, headline trait, difficulty. */
function FactionInfo({ slot }: { slot: LobbySlot | undefined }) {
  if (!slot) return null;
  const f = slot.faction === 'random' ? null : FACTIONS[slot.faction];
  return (
    <div className="fp-faction-info">
      {f ? (
        <>
          <Swatches colors={f.palette} />
          <PixelText text={f.headline ?? f.tagline} color={C.text} maxW={FORM_TEXT_W - 40} />
          <PixelText text={`Difficulty ${'*'.repeat(f.difficulty)}  - common units only for now`} color={C.dim} maxW={FORM_TEXT_W - 40} />
        </>
      ) : (
        <PixelText text="A random faction is drawn at the start" color={C.dim} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------ map + settings
function MapPanel({ lobby }: { lobby: LobbyState }) {
  const s = lobby.settings;
  const c = lobbyCounts(lobby);
  return (
    <div className="fp-maprow">
      <MapThumb mapId={s.mapId} size={56} />
      <div className="fp-col">
        <PixelText text={mapName(s.mapId)} color={C.white} />
        <PixelText text={mapBlurb(s.mapId)} color={C.dim} />
        <PixelText text={`${c.players} of ${s.maxPlayers} seats taken`} color={C.dim} />
      </div>
    </div>
  );
}

function SettingsPanel({ lobby, editable, onChange }: { lobby: LobbyState; editable: boolean; onChange: (s: Partial<LobbySettings>) => void }) {
  const s = lobby.settings;
  const rows = settingRows();
  if (!editable) {
    const lines: [string, string][] = [
      ['Mode', modeName(s.mode)],
      ['Map', mapName(s.mapId)],
      ['Max players', String(s.maxPlayers)],
      ...rows.filter((r) => r.key !== 'spectatorDelaySec' || s.spectators).map((r): [string, string] => [r.label, r.format(s[r.key])]),
    ];
    return (
      <div className="fp-settings">
        <PixelText text={lobby.quick ? 'Rules (Quick Play)' : 'Rules (the host decides)'} color={C.accent} className="fp-subhead" />
        {lines.map(([k, v]) => (
          <div className="fp-kv" key={k}>
            <PixelText text={k} color={C.dim} />
            <PixelText text={v} color={C.text} />
          </div>
        ))}
      </div>
    );
  }
  const playerOptions = maxPlayersOptions(s.mapId);
  return (
    <div className="fp-settings">
      <PixelText text="Rules" color={C.accent} className="fp-subhead" />
      <OptionRow label="Mode" value={s.mode} options={LOBBY_MODES} format={modeName} onChange={(mode) => onChange({ mode })} />
      <OptionRow label="Map" value={s.mapId} options={lobbyMapIds()} format={mapName} onChange={(mapId) => onChange({ mapId })} />
      {s.mode !== 'duel' && <OptionRow label="Max players" value={s.maxPlayers} options={playerOptions} onChange={(maxPlayers) => onChange({ maxPlayers })} />}
      {rows.map((r) => {
        if (r.key === 'spectatorDelaySec' && !s.spectators) return null;
        if (r.locked?.(s)) return null;
        const opts = r.options.includes(s[r.key]) ? r.options : [s[r.key], ...r.options];
        return <OptionRow key={r.key} label={r.label} value={s[r.key] as unknown} options={opts} format={r.format} onChange={(v) => onChange({ [r.key]: v } as Partial<LobbySettings>)} />;
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------------ chat
function ChatBox({ svc, lobby }: { svc: OnlineService; lobby: LobbyState }) {
  const [text, setText] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lobby.chat.length]);
  const send = () => {
    const t = text.trim();
    if (!t) return;
    svc.lobbyChat(t);
    setText('');
  };
  return (
    <div className="fp-col">
      <div className="fp-chatlog" ref={logRef} aria-live="polite">
        {lobby.chat.length === 0 && <PixelText text="Say hi" color={C.dim} />}
        {lobby.chat.map((l, i) =>
          wrapLines(l.system ? l.text : `${l.from}: ${l.text}`, 56).map((line, j) => <PixelText key={`${i}.${j}`} text={line || ' '} color={l.system ? C.dim : j === 0 ? C.white : C.text} />),
        )}
      </div>
      <div className="fp-row">
        <TextInput label="Lobby chat" value={text} onChange={setText} onEnter={send} maxLength={NET.maxChatChars} width={180} placeholder="Message" />
        <Button label="Send" onClick={send} disabled={!text.trim()} />
      </div>
    </div>
  );
}
