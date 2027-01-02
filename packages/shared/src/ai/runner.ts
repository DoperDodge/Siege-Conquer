// Bot runner (§24): attaches one Bot per `isBot` player to a Sim. The same entry point serves offline
// skirmish (client worker), the server (M2), the balance lab and tests. Bots think at the start of each
// step, before commands are applied, so whatever they issue lands that tick like a human's input would.
import type { Sim } from '../sim/sim';
import { Bot } from './bot';

export { Bot } from './bot';

export interface BotHandle {
  bots: Bot[];
  detach(): void;
}

/** Attach bots for every `isBot` player (or the given player ids). Returns a handle with detach(). */
export function attachBots(sim: Sim, only?: number[]): BotHandle {
  const world = sim.world;
  const bots: Bot[] = [];
  for (const p of world.players) {
    if (only ? !only.includes(p.id) : !p.isBot) continue;
    bots.push(new Bot(world, p.id, (c) => sim.command(p.id, c)));
  }
  return attachBotInstances(sim, bots);
}

/**
 * Attach existing Bot instances, e.g. ones restored from a match snapshot (their state serialized with the
 * world they reference, prototypes rehydrated). Each bot's command sink is rebound to this sim.
 */
export function attachBotInstances(sim: Sim, bots: Bot[]): BotHandle {
  for (const b of bots) b.rebind((c) => sim.command(b.pid, c));
  const off = sim.onTick((w) => {
    for (const b of bots) b.tick(w);
  });
  return { bots, detach: off };
}
