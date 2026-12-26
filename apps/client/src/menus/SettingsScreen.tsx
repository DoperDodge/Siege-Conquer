// Settings (§17.5 controls, §18.1 HUD scale step, §18.9 accessibility, §20 volumes).
import { structureDef } from '@fallpoint/shared';
import { useState } from 'react';
import type { Settings, VolumeSettings } from '../game/settings';
import { Button, C, FORM_TEXT_W, OptionRow, Panel, PixelText, ToggleRow } from './pixel';

export interface SettingsScreenProps {
  settings: Settings;
  onChange: (s: Settings) => void;
  onBack: () => void;
  /** Rendered over a running match (Esc → Settings). */
  overlay?: boolean;
}

type Tab = 'controls' | 'display' | 'audio';
const STEPS_0_10 = Array.from({ length: 11 }, (_, i) => i);
const VOL = Array.from({ length: 11 }, (_, i) => i * 10);
const AUTO_BUY_NOTE = `When you build, your Exchange buys the missing materials with cash, at ${structureDef('exchange').market!.buyPct}% of their value (Plunder's Black Market at ${structureDef('black_market').market!.buyPct}%).`;

export function SettingsScreen({ settings, onChange, onBack, overlay }: SettingsScreenProps) {
  const [tab, setTab] = useState<Tab>('controls');
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v });
  const setVol = (k: keyof VolumeSettings, v: number) => onChange({ ...settings, volume: { ...settings.volume, [k]: v } });
  return (
    <div className={`fp-screen fp-center${overlay ? ' fp-overlay' : ''}`}>
      <Panel className="fp-form">
        <PixelText text="Settings" font="header" color={C.accent} className="fp-heading" />
        <div className="fp-tabs" role="tablist">
          {(['controls', 'display', 'audio'] as Tab[]).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`fp-tab${tab === t ? ' fp-tab-on' : ''}`} onClick={() => setTab(t)}>
              <PixelText text={t} color={tab === t ? C.bg : C.text} />
            </button>
          ))}
        </div>
        {tab === 'controls' && (
          <>
            <OptionRow label="Controls preset" value={settings.preset} options={['commander', 'classic'] as const} format={(p) => (p === 'commander' ? 'Commander (WASD flies)' : 'Classic RTS')} onChange={(v) => set('preset', v)} />
            <OptionRow label="Layout" value={settings.layout} options={['auto', 'desktop', 'tablet', 'phone'] as const} onChange={(v) => set('layout', v)} />
            <OptionRow label="Edge pan speed" value={settings.edgePanSpeed} options={STEPS_0_10} format={(n) => (n === 0 ? 'Off' : String(n))} onChange={(v) => set('edgePanSpeed', v)} />
            <ToggleRow label="Camera follow at start" value={settings.cameraFollowDefault} onChange={(v) => set('cameraFollowDefault', v)} />
            <OptionRow label="Touch flight" value={settings.touchFlight} options={['follow', 'joystick'] as const} format={(v) => (v === 'follow' ? 'Follow camera' : 'Joystick')} onChange={(v) => set('touchFlight', v)} />
            <ToggleRow label="Auto-target (touch)" value={settings.autoTarget} onChange={(v) => set('autoTarget', v)} />
            <ToggleRow label="Double-tap to mine" value={settings.doubleTapToMine} onChange={(v) => set('doubleTapToMine', v)} />
            <ToggleRow label="Left-handed" value={settings.leftHanded} onChange={(v) => set('leftHanded', v)} />
            <ToggleRow label="Confirm before sell" value={settings.confirmBeforeSell} onChange={(v) => set('confirmBeforeSell', v)} />
            <OptionRow label="Ability cast" value={settings.smartCast} options={['press', 'release'] as const} format={(v) => (v === 'press' ? 'On press' : 'On release')} onChange={(v) => set('smartCast', v)} />
            <OptionRow label="Modifiers" value={settings.modifierMode} options={['hold', 'toggle'] as const} onChange={(v) => set('modifierMode', v)} />
            <ToggleRow label="Auto-buy materials" value={settings.autoBuy} onChange={(v) => set('autoBuy', v)} />
            <PixelText text={AUTO_BUY_NOTE} color={C.dim} maxW={FORM_TEXT_W} />
          </>
        )}
        {tab === 'display' && (
          <>
            <OptionRow label="HUD scale" value={settings.hudScaleStep} options={[-1, 0, 1] as const} format={(v) => (v === 0 ? 'Auto' : v < 0 ? 'Smaller' : 'Bigger')} onChange={(v) => set('hudScaleStep', v)} />
            <ToggleRow label="Reduce screen shake" value={settings.reduceShake} onChange={(v) => set('reduceShake', v)} />
            <ToggleRow label="Reduce flashing" value={settings.reduceFlashing} onChange={(v) => set('reduceFlashing', v)} />
            <OptionRow label="Colorblind palette" value={settings.colorblind} options={['off', 'deuteranopia', 'protanopia', 'tritanopia'] as const} onChange={(v) => set('colorblind', v)} />
            <ToggleRow label="Pattern markers" value={settings.patternMarkers} onChange={(v) => set('patternMarkers', v)} />
            <ToggleRow label="Subtitles" value={settings.subtitles} onChange={(v) => set('subtitles', v)} />
            <ToggleRow label="Full kill feed" value={settings.fullKillFeed} onChange={(v) => set('fullKillFeed', v)} />
            <ToggleRow label="Battery saver (30 fps)" value={settings.batterySaver} onChange={(v) => set('batterySaver', v)} />
            <ToggleRow label="Show FPS" value={settings.showFps} onChange={(v) => set('showFps', v)} />
          </>
        )}
        {tab === 'audio' && (
          <>
            <OptionRow label="Master volume" value={settings.volume.master} options={VOL} format={(v) => `${v}%`} onChange={(v) => setVol('master', v)} />
            <OptionRow label="Music" value={settings.volume.music} options={VOL} format={(v) => `${v}%`} onChange={(v) => setVol('music', v)} />
            <OptionRow label="Effects" value={settings.volume.sfx} options={VOL} format={(v) => `${v}%`} onChange={(v) => setVol('sfx', v)} />
            <OptionRow label="Announcer" value={settings.volume.vox} options={VOL} format={(v) => `${v}%`} onChange={(v) => setVol('vox', v)} />
            <PixelText text="Audio arrives in a later milestone" color={C.dim} />
          </>
        )}
        <div className="fp-actions">
          <Button label="Back" onClick={onBack} primary autoFocus />
        </div>
      </Panel>
    </div>
  );
}
