// App shell: main menu → skirmish setup → match, and settings (§18.8). URL hooks (?skirmish=1...,
// ?bench=N) jump straight into a match for testing.
import { useCallback, useMemo, useState } from 'react';
import { loadSettings, saveSettings, type Settings } from '../game/settings';
import { loadSkirmishSetup, randomSeed, saveSkirmishSetup, skirmishToConfig, type SkirmishSetup, type UrlLaunch } from '../game/skirmish';
import type { LocalMatchConfig } from '../net/protocol';
import { MainMenu } from './MainMenu';
import { MatchScreen } from './MatchScreen';
import { ScaleContext, useMenuScale } from './pixel';
import { SettingsScreen } from './SettingsScreen';
import { SkirmishScreen } from './SkirmishScreen';

type Screen = { k: 'main' } | { k: 'skirmish' } | { k: 'settings'; back: 'main' } | { k: 'match'; config: LocalMatchConfig; bench: number; id: number };

let matchSeq = 0;

function initialScreen(launch: UrlLaunch, setup: SkirmishSetup): Screen {
  if (launch.bench > 0) {
    const cfg = skirmishToConfig({ ...setup, mapId: launch.setup.mapId ?? 'sandbox', bots: 1, ...launch.setup }, launch.seed ?? 1);
    return { k: 'match', config: cfg, bench: launch.bench, id: ++matchSeq };
  }
  if (launch.skirmish) {
    return { k: 'match', config: skirmishToConfig({ ...setup, ...launch.setup }, launch.seed ?? randomSeed()), bench: 0, id: ++matchSeq };
  }
  return { k: 'main' };
}

export function App({ launch }: { launch: UrlLaunch }) {
  const scale = useMenuScale();
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [setup, setSetup] = useState<SkirmishSetup>(() => ({ ...loadSkirmishSetup(), playerName: loadSettings().playerName }));
  const [screen, setScreen] = useState<Screen>(() => initialScreen(launch, setup));

  const changeSettings = useCallback((s: Settings) => {
    setSettings(s);
    saveSettings(s);
  }, []);
  const changeSetup = useCallback((s: SkirmishSetup) => {
    setSetup(s);
    saveSkirmishSetup(s);
  }, []);
  const quitToMenu = useCallback(() => {
    if (launch.skirmish || launch.bench) history.replaceState(null, '', location.pathname);
    setScreen({ k: 'main' });
  }, [launch]);

  const body = useMemo(() => {
    switch (screen.k) {
      case 'main':
        return <MainMenu onSkirmish={() => setScreen({ k: 'skirmish' })} onSettings={() => setScreen({ k: 'settings', back: 'main' })} />;
      case 'skirmish':
        return (
          <SkirmishScreen
            setup={setup}
            onChange={changeSetup}
            onBack={() => setScreen({ k: 'main' })}
            onStart={() => setScreen({ k: 'match', config: skirmishToConfig(setup, randomSeed()), bench: 0, id: ++matchSeq })}
          />
        );
      case 'settings':
        return <SettingsScreen settings={settings} onChange={changeSettings} onBack={() => setScreen({ k: 'main' })} />;
      case 'match':
        return <MatchScreen key={screen.id} config={screen.config} bench={screen.bench} settings={settings} onSettingsChange={changeSettings} onQuit={quitToMenu} noWorker={launch.noWorker} speed={launch.speed} />;
    }
  }, [screen, setup, settings, changeSetup, changeSettings, quitToMenu, launch]);

  return (
    <ScaleContext.Provider value={scale}>
      <div className="fp-root" style={{ ['--px' as string]: `${scale}px` }}>
        {body}
      </div>
    </ScaleContext.Provider>
  );
}
