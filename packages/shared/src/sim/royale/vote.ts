// The Afterlife Vote (docs/IDEAS.md #2, D-BR-34): shortly before a wave of Orbital Caches is announced, those who are out
// of the match choose between a few landing zones. The wave's first cache comes down in the one with the most votes.
// Everybody sees the zones and how the vote stands, so nothing hidden gets out and the living can get ready.
import { CACHES } from '../../data/constants';
import { secToTicks } from '../../math/fixed';
import type { LobbySettings } from '../settings';
import { defineCommand } from '../systems/apply';
import type { World } from '../types';
import { emit } from '../world';
import { cachesOn, clearOfCores, pickCacheSpots, type LandingSpot } from './caches';

/** There are votes in this lobby (the setting, and only where there are caches). */
export function voteOn(settings: LobbySettings): boolean {
  return settings.afterlifeVote && cachesOn(settings);
}

defineCommand('vote', (world, pid, cmd) => {
  const v = world.vote;
  if (v && !world.players[pid].alive && v.spots[cmd.zone]) v.by[pid] = cmd.zone;
});

/** How many have voted for each zone. */
export function voteTally(v: NonNullable<World['vote']>): number[] {
  const n = v.spots.map(() => 0);
  for (const pid in v.by) n[v.by[pid]]++;
  return n;
}

function open(world: World, until: number): void {
  if (!world.players.some((p) => !p.alive && !p.isBot && p.connected && !p.abandoned)) return;
  const spots = pickCacheSpots(world, CACHES.vote.zones);
  if (spots.length < 2) return;
  world.vote = { until, spots, by: {} };
  emit(world, { t: 'vote', zone: -1, votes: 0 });
}

function close(world: World): LandingSpot | null {
  const v = world.vote!;
  world.vote = null;
  const tally = voteTally(v);
  // A Core may have come down close to one since (§13.8).
  const left = tally.map((_, zone) => zone).filter((zone) => clearOfCores(world, v.spots[zone]));
  if (!left.length) return null;
  const votes = Math.max(...left.map((zone) => tally[zone]));
  const zone = world.rng.caches.pick(left.filter((z) => tally[z] === votes));
  emit(world, { t: 'vote', zone, votes });
  return v.spots[zone];
}

/** Open the vote on the next wave, and close it in the tick that wave is announced. Returns the zone chosen, if any. */
export function voteTick(world: World): LandingSpot | null {
  const next = world.timers.cacheNext;
  if (next === undefined || !voteOn(world.settings)) return null;
  if (world.tick === next - secToTicks(CACHES.vote.sec)) open(world, next);
  return world.vote && world.tick >= next ? close(world) : null;
}
