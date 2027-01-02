// Local AI bots for offline skirmish (§24, §26 M1 "Sandbox vs. a simple AI"). The bots themselves live in
// packages/shared/src/ai (the same code the server and the balance lab run): attachBots hooks one bot per
// `isBot` player into the sim's tick, and every command they issue goes through normal validation.
import type { Sim } from '@fallpoint/shared';
import { attachBots } from '@fallpoint/shared/ai/runner';

export function botRunnerAvailable(): boolean {
  return true;
}

/** Attach AI bots to a local sim. Returns a detach function. */
export function attachLocalBots(sim: Sim): () => void {
  return attachBots(sim).detach;
}
