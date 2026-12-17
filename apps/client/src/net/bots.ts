// Local AI bots for offline skirmish (§24, §26 M1 "Sandbox vs. a simple AI").
//
// The bot runner lives in packages/shared/src/ai/runner.ts (written by the AI agent). It is picked up
// through an eager import.meta.glob, which resolves to an empty object when the file doesn't exist,
// so the client builds either way. The runner is expected to export
//   attachBots(sim: Sim): (() => void) | { detach(): void } | void
// (hooking itself into the sim for every `isBot` player). If the module is missing or exports
// something else, bots are a no-op and a warning is logged.
// TODO(integrator): once ai/runner.ts lands, confirm the attachBots signature and remove the guesswork.
import type { Sim } from '@fallpoint/shared';

type BotRunnerModule = { attachBots?: (sim: Sim, ...rest: unknown[]) => unknown };

const runners = import.meta.glob<BotRunnerModule>('../../../../packages/shared/src/ai/runner.ts', { eager: true });

export function botRunnerAvailable(): boolean {
  return Object.values(runners).some((m) => typeof m.attachBots === 'function');
}

/** Attach AI bots to a local sim. Returns a detach function (no-op when no runner is available). */
export function attachLocalBots(sim: Sim): () => void {
  const mod = Object.values(runners)[0];
  if (!mod || typeof mod.attachBots !== 'function') {
    if (sim.world.players.some((p) => p.isBot)) console.warn('[bots] packages/shared/src/ai/runner.ts not available yet: bots will idle.');
    return () => {};
  }
  const r = mod.attachBots(sim);
  if (typeof r === 'function') return r as () => void;
  if (r && typeof (r as { detach?: unknown }).detach === 'function') return () => (r as { detach(): void }).detach();
  return () => {};
}
