// Skirmish setup (§18.8 Skirmish, §14 lobby settings for an offline match vs AI).
import { FACTIONS, FACTION_IDS, type FactionId, type StartingResources } from '@fallpoint/shared';
import { BOT_LEVELS, GRACE_OPTIONS, maxBotsFor, skirmishMaps, type SkirmishSetup } from '../game/skirmish';
import { Button, C, FORM_TEXT_W, OptionRow, Panel, PixelText, Swatches } from './pixel';

export interface SkirmishScreenProps {
  setup: SkirmishSetup;
  onChange: (s: SkirmishSetup) => void;
  onStart: () => void;
  onBack: () => void;
}

const FACTION_OPTIONS: (FactionId | 'random')[] = [...(FACTION_IDS as FactionId[]), 'random'];
const RESOURCES: StartingResources[] = ['low', 'normal', 'high', 'rich'] as StartingResources[];
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function SkirmishScreen({ setup, onChange, onStart, onBack }: SkirmishScreenProps) {
  const maps = skirmishMaps();
  const set = <K extends keyof SkirmishSetup>(k: K, v: SkirmishSetup[K]) => onChange({ ...setup, [k]: v });
  const maxBots = maxBotsFor(setup.mapId);
  const botOptions = Array.from({ length: maxBots }, (_, i) => i + 1);
  const faction = setup.faction === 'random' ? null : FACTIONS[setup.faction];
  const graceOptions = GRACE_OPTIONS.includes(setup.graceSec) ? GRACE_OPTIONS : [setup.graceSec, ...GRACE_OPTIONS];
  const map = maps.find((m) => m.id === setup.mapId) ?? maps[0];

  return (
    <div className="fp-screen fp-center">
      <Panel className="fp-form">
        <PixelText text="Skirmish" font="header" color={C.accent} className="fp-heading" />
        <OptionRow
          label="Map"
          value={map?.id ?? setup.mapId}
          options={maps.map((m) => m.id)}
          format={(id) => maps.find((m) => m.id === id)?.name ?? id}
          hint={map ? `${map.size}  up to ${map.maxPlayers}` : undefined}
          onChange={(id) => onChange({ ...setup, mapId: id, bots: Math.min(setup.bots, maxBotsFor(id)) })}
        />
        <OptionRow label="Opponents" value={Math.min(setup.bots, maxBots)} options={botOptions} format={(n) => `${n} AI`} onChange={(n) => set('bots', n)} />
        <OptionRow label="Bot difficulty" value={setup.botLevel} options={BOT_LEVELS} onChange={(v) => set('botLevel', v)} />
        <OptionRow
          label="Your faction"
          value={setup.faction}
          options={FACTION_OPTIONS}
          format={(id) => (id === 'random' ? 'Random' : FACTIONS[id].name)}
          onChange={(v) => set('faction', v)}
        />
        <div className="fp-faction-info">
          {faction ? (
            <>
              <Swatches colors={faction.palette} />
              <PixelText text={faction.headline ?? faction.tagline} color={C.text} maxW={FORM_TEXT_W} />
              <PixelText text={`Difficulty ${'*'.repeat(faction.difficulty)}  - common units only for now`} color={C.dim} maxW={FORM_TEXT_W} />
            </>
          ) : (
            <PixelText text="A random faction is drawn at start" color={C.dim} />
          )}
        </div>
        <OptionRow label="Rules" value={setup.mode} options={['royale', 'classic'] as const} format={(m) => (m === 'royale' ? 'Royale' : 'Classic conquest')} onChange={(v) => set('mode', v)} />
        <OptionRow label="Fog of war" value={setup.fog} options={['standard', 'explored', 'off'] as const} format={(f) => (f === 'standard' ? 'Standard' : f === 'explored' ? 'Explored map' : 'Off')} onChange={(v) => set('fog', v)} />
        <OptionRow label="Drop phase" value={setup.skipDrop} options={[false, true]} format={(v) => (v ? 'Skip (auto-land)' : 'On (pick your spot)')} onChange={(v) => set('skipDrop', v)} />
        <OptionRow label="Grace period" value={setup.graceSec} options={graceOptions} format={clock} onChange={(v) => set('graceSec', v)} />
        <OptionRow label="Resources" value={setup.startingResources} options={RESOURCES} onChange={(v) => set('startingResources', v)} />
        <div className="fp-actions">
          <Button label="Back" onClick={onBack} />
          <Button label="Start" onClick={onStart} primary autoFocus />
        </div>
      </Panel>
    </div>
  );
}
