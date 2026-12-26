// What the end of the match puts over the canvas (§3.3, ClientState.finale): a press anywhere skips the last explosion
// (the canvas draws that part, hud/finale.ts), then the post-match screen, which can be put away to look around the map.
// It stays mounted meanwhile, so it comes back with the same tab, player and moment. News about a rematch shows over both.
import { useEffect, useState, type ReactNode } from 'react';
import type { GameClient } from '../game/client';
import { FINALE } from '../game/finale';
import { Button, C, PixelText, useArtView } from './pixel';
import { resultsMode } from './results/layout';

/** Keys that are part of a chord, not a press of their own. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

export interface EndNews {
  text: string;
  bad?: boolean;
  /** Shown for as long as it is given; anything else only for a while. */
  lasting?: boolean;
}

const NEWS_MS = 8000;

function News({ news }: { news: EndNews }) {
  const { w } = useArtView();
  const [old, setOld] = useState(false);
  const { lasting } = news;
  useEffect(() => {
    if (lasting) return;
    const t = setTimeout(() => setOld(true), NEWS_MS);
    return () => clearTimeout(t);
  }, [lasting]);
  if (old) return null;
  return (
    <span className="fp-endnews">
      <PixelText text={news.text} color={news.bad ? C.bad : C.accent} maxW={Math.min(w, 300) - 40} />
    </span>
  );
}

export function EndScreens({ client, results, news }: { client: GameClient; results: (shown: boolean) => ReactNode; news: EndNews | null }) {
  const view = useArtView();
  const f = client.state.finale;
  if (!f) return null;
  const back = () => client.intents.emit({ t: 'PostMatch', show: 'results' });
  if (f.stage !== 'cut') {
    const low = f.stage === 'results' && resultsMode(view) === 'landscape'; // the buttons are on the right there
    return (
      <>
        {results(f.stage === 'results')}
        {f.stage === 'look' && (
          <div className="fp-lookbar">
            <Button label="Back to results" onClick={back} primary />
          </div>
        )}
        <div className={`fp-endbar${low ? ' fp-endlow' : ''}`} role="status">
          {news && <News key={news.text} news={news} />}
        </div>
      </>
    );
  }
  // Presses left over from the fight skip nothing.
  const skip = () => {
    if (performance.now() - f.t0 >= FINALE.skipAt) back();
  };
  return (
    <button
      type="button"
      className="fp-skip"
      aria-label="Skip to the results"
      autoFocus
      onClick={skip}
      onKeyDown={(e) => {
        if (MODIFIERS.has(e.key)) return;
        e.preventDefault();
        if (!e.repeat) skip();
      }}
    />
  );
}
