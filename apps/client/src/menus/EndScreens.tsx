// What the end of the match puts over the canvas (§3.3, ClientState.finale): a press anywhere skips the last explosion
// (the canvas draws that part, hud/finale.ts), then the post-match screen, which can be put away to look around the map.
import type { ReactNode } from 'react';
import type { GameClient } from '../game/client';
import { FINALE } from '../game/finale';
import { Button } from './pixel';

/** Keys that are part of a chord, not a press of their own. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

export function EndScreens({ client, results }: { client: GameClient; results: ReactNode }) {
  const f = client.state.finale;
  if (!f) return null;
  if (f.stage === 'results') return results;
  const back = () => client.intents.emit({ t: 'PostMatch', show: 'results' });
  if (f.stage === 'look') {
    return (
      <div className="fp-lookbar">
        <Button label="Back to results" onClick={back} primary />
      </div>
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
