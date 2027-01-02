// Player settings (§17.5 controls, §18.1 UI scale step, §18.9 accessibility, §20 audio).
// Persisted to localStorage; unknown/missing keys fall back to defaults so old saves keep working.

export type Layout = 'desktop' | 'tablet' | 'phone';
export type ControlPreset = 'commander' | 'classic';

export interface VolumeSettings {
  /** 0..100 each. */
  master: number;
  music: number;
  sfx: number;
  vox: number;
}

export interface Settings {
  /** Desktop control preset (§17.1 Commander default, §17.2 Classic RTS). */
  preset: ControlPreset;
  /** 'auto' = detect per §17.0; otherwise forced. */
  layout: 'auto' | Layout;
  /** §18.1: the HUD scale slider goes one step smaller or bigger. */
  hudScaleStep: -1 | 0 | 1;
  /** Edge-pan speed 0 (off) .. 10; also scales arrow-key panning. */
  edgePanSpeed: number;
  /** Pointer travel (CSS px) before a press becomes a drag/box. */
  dragThresholdPx: number;
  /** Long-press threshold (§17.3: 0.35 s). */
  longPressMs: number;
  /** Double-tap / double-click window. */
  doubleTapMs: number;
  /** Phone: commander auto-targets the nearest enemy when idle (§17.4, default on). */
  autoTarget: boolean;
  /** Phone: mine with double-tap instead of tap (§17.4). */
  doubleTapToMine: boolean;
  /** Touch commander flight: follow camera (default) or floating joystick (§17.3). */
  touchFlight: 'follow' | 'joystick';
  /** Desktop/tablet: camera follows the commander at match start (F toggles). */
  cameraFollowDefault: boolean;
  /** Mirror the phone layout (§17.4). */
  leftHanded: boolean;
  confirmBeforeSell: boolean;
  /** Orders buy the materials they lack at your Exchange (§8.8, D-ECON-13); the controller tells the match. */
  autoBuy: boolean;
  /** Ability keys (§17.5 "smart cast"): 'release' = held down they show where it would go, let go they let it go there (D-CLIENT-56). */
  castOn: 'press' | 'release';
  /** Hold-vs-toggle for modifiers (Shift queue, etc.). */
  modifierMode: 'hold' | 'toggle';
  /** Rebinding overrides: action id → KeyboardEvent.code. Action ids are defined by the input module. */
  bindings: Record<string, string>;
  reduceShake: boolean;
  reduceFlashing: boolean;
  colorblind: 'off' | 'deuteranopia' | 'protanopia' | 'tritanopia';
  /** Pattern markers on team colours (§18.9). */
  patternMarkers: boolean;
  subtitles: boolean;
  /** §13.10: full kill feed toggle. */
  fullKillFeed: boolean;
  /** §21.7 mobile: 30 fps battery saver. */
  batterySaver: boolean;
  showFps: boolean;
  volume: VolumeSettings;
  playerName: string;
}

export const DEFAULT_SETTINGS: Settings = {
  preset: 'commander',
  layout: 'auto',
  hudScaleStep: 0,
  edgePanSpeed: 5,
  dragThresholdPx: 6,
  longPressMs: 350,
  doubleTapMs: 300,
  autoTarget: true,
  doubleTapToMine: false,
  touchFlight: 'follow',
  cameraFollowDefault: true,
  leftHanded: false,
  confirmBeforeSell: false,
  autoBuy: false,
  castOn: 'release',
  modifierMode: 'hold',
  bindings: {},
  reduceShake: false,
  reduceFlashing: false,
  colorblind: 'off',
  patternMarkers: false,
  subtitles: true,
  fullKillFeed: false,
  batterySaver: false,
  showFps: false,
  volume: { master: 80, music: 60, sfx: 80, vox: 80 },
  playerName: 'Commander',
};

export const SETTINGS_KEY = 'fallpoint.settings.v1';

/** Minimal Storage subset (localStorage, or a Map-backed fake in tests). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStore(): KeyValueStore | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // privacy mode / sandboxed iframe
  }
}

/** Merge a stored (possibly partial / outdated) object over the defaults, dropping wrong types. */
export function mergeSettings(stored: unknown): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS, volume: { ...DEFAULT_SETTINGS.volume }, bindings: {} };
  if (!stored || typeof stored !== 'object') return out;
  const s = stored as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const v = s[k];
    if (v === undefined) continue;
    const def = DEFAULT_SETTINGS[k];
    if (k === 'volume' && v && typeof v === 'object') {
      for (const vk of Object.keys(out.volume) as (keyof VolumeSettings)[]) {
        const n = (v as Record<string, unknown>)[vk];
        if (typeof n === 'number' && n >= 0 && n <= 100) out.volume[vk] = n;
      }
    } else if (k === 'bindings' && v && typeof v === 'object') {
      for (const [a, code] of Object.entries(v as Record<string, unknown>)) if (typeof code === 'string') out.bindings[a] = code;
    } else if (typeof v === typeof def) {
      (out as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export function loadSettings(store: KeyValueStore | null = defaultStore()): Settings {
  if (!store) return mergeSettings(null);
  try {
    const raw = store.getItem(SETTINGS_KEY);
    return mergeSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return mergeSettings(null);
  }
}

export function saveSettings(s: Settings, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // quota / privacy mode: settings stay in memory for this session
  }
}
