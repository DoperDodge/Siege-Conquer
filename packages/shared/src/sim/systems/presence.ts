// Disconnected players (§22.4) and the social commands (chat, pings, camera, control groups).
//
// Presence is part of the deterministic world: the server issues the server-only `presence` command
// when a socket drops or comes back, so LINK LOST, Autopilot, the Caretaker AI and Abandon are
// checksummed, logged with the human commands and replayed exactly after a restore (D-NET-5).
//  - Autopilot (any time disconnected): the commander flies home, hovers by the Core with Assist on and
//    defends itself (commander.ts calls autopilot() each tick).
//  - Caretaker (after settings.caretakerMin): repairs damaged structures and keeps Guardians topped up
//    at the count it found. No attacks, no other spending.
//  - Abandon (FFA, after settings.abandonMin; 0 = never): production stops, plans are cancelled; the Core
//    stays killable and the player counts as alive until it dies. Final: the seat can't be rejoined.

import { NET } from '../../data/net';
import { HALF_TILE, isqrt, SUB_PER_TILE, TICK_RATE } from '../../math/fixed';
import type { Player, Unit, World } from '../types';
import { QUEUE_CATEGORIES } from '../types';
import { emit, queueCategoryFor } from '../world';
import { defineCommand, ownedUnits } from './apply';
import { cancelPlan } from './construction';
import { nearestDerelictCore } from '../royale/exile';

const T = TICK_RATE;
/** Autopilot hover spot: this far below the Core's centre (sub-units). */
const HOVER_OFFSET = 3 * SUB_PER_TILE;
/** Within this distance of the hover spot the commander stops and lets Assist take over. */
const HOVER_SLACK = 2 * SUB_PER_TILE;
/** The Caretaker acts every this many ticks. */
const CARETAKER_EVERY = 20;

export type PresenceState = 'online' | 'offline' | 'caretaker' | 'abandoned';

defineCommand('presence', (world, pid, cmd) => {
  const p = world.players[pid];
  if (p.abandoned || p.isBot || cmd.connected === p.connected) return;
  p.connected = cmd.connected;
  p.disconnectedTick = cmd.connected ? -1 : world.tick;
  if (cmd.connected) p.caretaker = false;
  emit(world, { t: 'presence', player: pid, state: cmd.connected ? 'online' : 'offline' });
});

/** Autopilot for a disconnected player's commander: rewrites the stick input each tick. */
export function autopilot(world: World, p: Player, u: Unit): void {
  const c = p.cmdr;
  c.boost = false;
  c.priority = 0;
  c.mineTile = -1;
  c.fireX = null;
  c.fireY = null;
  c.assist = !p.abandoned;
  c.fx = 0;
  c.fy = 0;
  if (u.fx.assist) return; // Assist is flying it to a plan or a damaged structure
  // An Exile hovers over the nearest Derelict Core, which reboots it (§13.5); otherwise it hovers by the Core.
  const site = p.exile ? nearestDerelictCore(world, u.x, u.y) : null;
  const core = site ?? world.structures.get(p.coreId);
  if (!core) return;
  const dx = core.x - u.x;
  const dy = core.y + (site ? 0 : HOVER_OFFSET) - u.y;
  if (dx * dx + dy * dy <= HOVER_SLACK * HOVER_SLACK) return;
  const len = isqrt(dx * dx + dy * dy) || 1;
  c.fx = Math.trunc((dx * 1024) / len);
  c.fy = Math.trunc((dy * 1024) / len);
}

function startCaretaker(world: World, p: Player): void {
  p.caretaker = true;
  // Guardian maintenance: keep the Guardians alive now (or already maintained) topped up.
  const counts: Record<string, number> = {};
  for (const u of world.units.values()) {
    if (u.owner !== p.id || u.hp <= 0 || u.isCommander) continue;
    if (queueCategoryFor(u.def) === 'guardians') counts[u.def] = (counts[u.def] ?? 0) + 1;
  }
  const q = p.queues.guardians;
  for (const [def, n] of Object.entries(counts)) {
    q.maintain ??= {};
    q.maintain[def] = Math.max(q.maintain[def] ?? 0, n);
  }
  emit(world, { t: 'presence', player: p.id, state: 'caretaker' });
}

function caretakerTick(world: World, p: Player): void {
  for (const s of world.structures.values()) {
    if (s.owner !== p.id || s.state !== 'active' || s.repairing) continue;
    if (s.hp < s.maxHp) s.repairing = true;
  }
}

function abandon(world: World, p: Player): void {
  p.abandoned = true;
  p.caretaker = false;
  for (const cat of QUEUE_CATEGORIES) {
    const q = p.queues[cat];
    q.paused = true;
    delete q.maintain;
  }
  const plans = [...world.structures.values()].filter((s) => s.owner === p.id && (s.state === 'plan' || s.state === 'building'));
  for (const s of plans) cancelPlan(world, s);
  for (const s of world.structures.values()) if (s.owner === p.id) s.repairing = false;
  emit(world, { t: 'presence', player: p.id, state: 'abandoned' });
}

/** Caretaker and Abandon timers (runs every tick while playing). */
export function presence(world: World): void {
  if (world.tick % CARETAKER_EVERY !== 0) return;
  const s = world.settings;
  for (const p of world.players) {
    if (p.connected || p.isBot || !p.alive || p.abandoned) continue;
    const away = world.tick - p.disconnectedTick;
    if (s.teams === 'ffa' && s.abandonMin > 0 && away >= s.abandonMin * 60 * T) {
      abandon(world, p);
      continue;
    }
    if (away < s.caretakerMin * 60 * T) continue;
    if (!p.caretaker) startCaretaker(world, p);
    caretakerTick(world, p);
  }
}

// ------------------------------------------------------------------------------------------ social commands
defineCommand('chat', (world, pid, cmd) => {
  if (typeof cmd.text !== 'string') return;
  const text = cmd.text.slice(0, NET.maxChatChars);
  if (!text) return;
  emit(world, { t: 'chat', from: pid, text, team: !!cmd.team });
});

defineCommand('ping_mark', (world, pid, cmd) => {
  const maxX = world.map.width * SUB_PER_TILE - 1;
  const maxY = world.map.height * SUB_PER_TILE - 1;
  const x = Math.max(0, Math.min(maxX, cmd.x | 0));
  const y = Math.max(0, Math.min(maxY, cmd.y | 0));
  emit(world, { t: 'ping', from: pid, x, y });
});

defineCommand('camera', (world, pid, cmd) => {
  const p = world.players[pid];
  const maxX = world.map.width * SUB_PER_TILE - HALF_TILE;
  const maxY = world.map.height * SUB_PER_TILE - HALF_TILE;
  p.cameraX = Math.max(0, Math.min(maxX, cmd.x | 0));
  p.cameraY = Math.max(0, Math.min(maxY, cmd.y | 0));
});

defineCommand('control_group', (world, pid, cmd) => {
  const p = world.players[pid];
  const i = cmd.index | 0;
  if (i < 0 || i >= p.controlGroups.length || !Array.isArray(cmd.units)) return;
  p.controlGroups[i] = ownedUnits(world, pid, cmd.units.slice(0, NET.maxIdsPerCommand)).map((u) => u.id);
});

/** Drop dead or lost units from control groups (cheap; every second). */
export function pruneControlGroups(world: World): void {
  if (world.tick % T !== 0) return;
  for (const p of world.players) {
    for (let i = 0; i < p.controlGroups.length; i++) {
      const g = p.controlGroups[i];
      if (g.length && g.some((id) => world.units.get(id)?.owner !== p.id)) p.controlGroups[i] = g.filter((id) => world.units.get(id)?.owner === p.id);
    }
  }
}
