// The deterministic simulation (§21.3). Same code runs on the server, in offline skirmish (browser
// worker), in the balance lab and in tests.

import { Checksum } from '../math/hash';
import type { Command } from './commands';
import './factions';
import { rebuildSpatial } from './spatial';
import { applyCommands } from './systems/apply';
import { barriers } from './systems/barriers';
import { behavior } from './systems/behavior';
import { combat } from './systems/combat';
import { commander } from './systems/commander';
import { construction } from './systems/construction';
import { deaths } from './systems/deaths';
import { economy } from './systems/economy';
import { mapEvents } from './systems/mapevents';
import { matchflow } from './systems/matchflow';
import { movement } from './systems/movement';
import { pathing } from './systems/pathing';
import { presence, pruneControlGroups } from './systems/presence';
import { production } from './systems/production';
import { royale } from './systems/royale';
import { vision } from './systems/vision';
import { updateTech } from './tech';
import { traitsTick } from './traits';
import type { SimEvent, World } from './types';
import { createWorld, type MatchInit } from './world';
import { MATERIALS } from '../data/constants';

export const CHECKSUM_EVERY = 100;

/** Called at the start of every step, before commands are applied (bots, scripted scenarios). */
export type TickHook = (world: World, sim: Sim) => void;

export class Sim {
  readonly world: World;
  private hooks: TickHook[] = [];

  constructor(init: MatchInit) {
    this.world = createWorld(init);
    matchflow(this.world); // initial setup (drop phase or auto-placed cores)
  }

  /** Wrap a world restored from a snapshot (server persistence, §22.4); no setup runs. */
  static fromWorld(world: World): Sim {
    const sim = Object.create(Sim.prototype) as Sim;
    (sim as { world: World }).world = world;
    sim.hooks = [];
    return sim;
  }

  /** Queue a command from a player for the next tick. */
  command(player: number, cmd: Command): void {
    this.world.pending.push([player, cmd]);
  }

  /**
   * Run `fn` at the start of every step, before this tick's commands are applied. Whatever it queues
   * with command() lands this tick. Hooks run in registration order. Returns an unsubscribe function.
   */
  onTick(fn: TickHook): () => void {
    this.hooks = [...this.hooks, fn];
    return () => {
      this.hooks = this.hooks.filter((h) => h !== fn);
    };
  }

  /** Advance one tick (50 ms of game time). Returns the events emitted this tick. */
  step(): SimEvent[] {
    for (const h of this.hooks) h(this.world, this);
    stepWorld(this.world);
    return this.world.events;
  }

  checksum(): number {
    return computeChecksum(this.world);
  }
}

/** One simulation tick, in the §21.3 system order. */
export function stepWorld(world: World): void {
  world.events = [];
  world.tick++;
  if (world.phase === 'ended') {
    applyCommands(world);
    return;
  }
  const playing = world.phase === 'grace' || world.phase === 'live';
  // Derived tech/caps first, so commands this tick see structures finished last tick.
  if (playing) updateTech(world);
  applyCommands(world); // 1
  if (playing) {
    presence(world); // disconnected players: Caretaker, Abandon (§22.4)
    pruneControlGroups(world);
    production(world); // 2a
    construction(world); // 2b
    economy(world); // 3
    commander(world);
    behavior(world); // 4
    pathing(world); // 5
    movement(world); // 6
    rebuildSpatial(world);
    traitsTick(world);
    combat(world); // 7
    deaths(world); // 8
    royale(world); // 9
    mapEvents(world);
  }
  matchflow(world); // phase transitions, elimination, victory
  if (playing) barriers(world); // Energy Barrier beams, from what stands and has power now
  if (world.tick % 2 === 0 || !playing) vision(world); // 10 (every 2nd tick)
}

/** Checksum of key state (§21.3), used by determinism tests, replays and desync dumps. */
export function computeChecksum(world: World): number {
  const c = new Checksum();
  c.add(world.tick).add(world.nextId).addString(world.phase);
  for (const p of world.players) {
    c.add(p.id).add(p.cash).add(p.supplyUsed).addBool(p.alive).add(p.coreTier);
    for (const m of MATERIALS) c.add(p.materials[m]);
  }
  for (const u of world.units.values()) {
    c.add(u.id).add(u.x).add(u.y).add(u.hp).add(u.facing).add(u.owner);
  }
  for (const s of world.structures.values()) {
    c.add(s.id).add(s.hp).add(s.progress).add(s.owner).addString(s.state);
  }
  c.add(world.projectiles.length);
  for (const pr of world.projectiles) c.add(pr.x).add(pr.y);
  for (const pk of world.pickups.values()) c.add(pk.id).add(pk.cash);
  return c.value();
}
