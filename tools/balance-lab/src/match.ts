// One headless bot match for the balance lab (§25.3): plays it as fast as the machine allows and reports what
// happened — who won and when, income and army curves, what the bots built and which battle-royale systems they
// used. The report is plain data, so matches can run in child processes.
import { allMapDefs, defaultSettings, Sim, TICK_RATE, type FactionId, type SimEvent, type World } from '@fallpoint/shared';
import { attachBots } from '@fallpoint/shared/ai/runner';
import type { BotLevel } from '@fallpoint/shared/data/ai';
import { structureRole, unitRole } from '@fallpoint/shared/data/registry';
import type { GameMode } from '@fallpoint/shared/sim/settings';
import { worths } from '@fallpoint/shared/sim/royale/wanted';

export interface MatchSpec {
  map: string;
  seed: number;
  mode: GameMode;
  /** One entry per player. */
  factions: FactionId[];
  levels: BotLevel[];
  /** Give up after this many minutes on the match clock. */
  maxMin: number;
  /** Play the drop phase (bots pick their spots) instead of auto-placing the Cores. */
  drop: boolean;
}

/** What a player did with the battle-royale layer (counts). */
export const ROYALE_KEYS = [
  'locator_pulse',
  'cache',
  'relic',
  'vault',
  'relic_used',
  'capture',
  'salvage',
  'relaunch',
  'exile',
  'reboot',
] as const;
export type RoyaleKey = (typeof ROYALE_KEYS)[number];

export interface PlayerReport {
  faction: FactionId;
  level: BotLevel;
  /** 1 = won; 0 = still alive when the match was cut off. */
  placement: number;
  /** Match clock when they were eliminated (−1 = never). */
  outSec: number;
  by: number;
  kills: number;
  unitsLost: number;
  structuresKilled: number;
  structuresLost: number;
  commands: number;
  /** Cash earned so far ($) and army value ($) at every full minute of the match clock. */
  earned: number[];
  army: number[];
  /** Units fielded, by common role. */
  units: Record<string, number>;
  /** Match seconds at which each structure of a role first stood, by role. */
  built: Record<string, number[]>;
  royale: Record<RoyaleKey, number>;
}

export interface MatchReport {
  spec: MatchSpec;
  ended: boolean;
  /** Match clock at the end. */
  sec: number;
  /** Winning player (free-for-all), −1 = none. */
  winner: number;
  players: PlayerReport[];
  /** Battle-royale things that appeared on the map: caches, vaults, Battle Smoke markers, cleared Relic Sites. */
  appeared: { caches: number; vaults: number; smoke: number; sites: number };
  /** One line per notable moment. */
  log: string[];
  /** Wall-clock ms for the whole match, and its slowest tick. */
  ms: number;
  worstTickMs: number;
}

const NAMES = ['Red', 'Blue', 'Green', 'Gold', 'Pink', 'Teal', 'Lime', 'Grey', 'Navy', 'Plum', 'Mint', 'Rust'];
export const playerName = (pid: number): string => (pid >= 0 ? (NAMES[pid] ?? `P${pid}`) : '-');

export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const emptyRoyale = (): Record<RoyaleKey, number> => Object.fromEntries(ROYALE_KEYS.map((k) => [k, 0])) as Record<RoyaleKey, number>;

/** fx events that count as using a battle-royale system. */
const FX_KEYS: Record<string, RoyaleKey> = {
  locator_pulse: 'locator_pulse',
  capture: 'capture',
  salvage: 'salvage',
  core_launch: 'relaunch',
  core_reboot: 'reboot',
};

export function mapIds(): string[] {
  return allMapDefs().map((m) => m.id);
}

/**
 * Who sits where in match `i` of a series: the next `n` factions of the list, from its start again at the end. Once that
 * comes back to where it began it moves on by one seat, so in the long run each faction gets every corner.
 */
export function lineup(factions: readonly FactionId[], n: number, i: number): FactionId[] {
  let round = 1; // matches until the list starts at seat 0 again
  while ((round * n) % factions.length) round++;
  const first = i * n + Math.floor(i / round);
  return Array.from({ length: n }, (_, s) => factions[(first + s) % factions.length]);
}

export function playMatch(spec: MatchSpec): MatchReport {
  const n = spec.factions.length;
  const sim = new Sim({
    seed: spec.seed,
    mapId: spec.map,
    settings: defaultSettings({ mode: spec.mode, mapId: spec.map, maxPlayers: n, skipDrop: !spec.drop }),
    players: spec.factions.map((faction, id) => ({ id, name: playerName(id), faction, team: id, color: id, isBot: true, botLevel: spec.levels[id] ?? 'normal' })),
  });
  attachBots(sim);
  const w = sim.world;
  const players: PlayerReport[] = w.players.map((p) => ({
    faction: p.faction,
    level: p.botLevel,
    placement: 0,
    outSec: -1,
    by: -1,
    kills: 0,
    unitsLost: 0,
    structuresKilled: 0,
    structuresLost: 0,
    commands: 0,
    earned: [],
    army: [],
    units: {},
    built: {},
    royale: emptyRoyale(),
  }));
  const report: MatchReport = {
    spec,
    ended: false,
    sec: 0,
    winner: -1,
    players,
    appeared: { caches: 0, vaults: 0, smoke: 0, sites: 0 },
    log: [],
    ms: 0,
    worstTickMs: 0,
  };
  const sec = (tick = w.tick) => (tick - w.touchdownTick) / TICK_RATE;
  const note = (s: string) => report.log.push(`${clock(sec()).padStart(6)} ${s}`);
  /** Pickups on the ground, so a "pickup" effect can be traced back to what was taken. */
  const ground = new Map<number, { kind: string; roll?: string; x: number; y: number }>();
  const units = new Set<number>();
  const built = new Set<number>();
  const held = w.players.map(() => [] as string[]);
  const smoke = new Set<number>();
  const t0 = performance.now();

  const onEvent = (e: SimEvent) => {
    if (e.t === 'fx') {
      const pid = e.owner ?? -1;
      if (e.id === 'relic_site_cleared') {
        report.appeared.sites++;
        note('A Relic Site is cleared');
      } else if (e.id === 'pickup' && pid >= 0) {
        for (const [id, pk] of ground) {
          if (w.pickups.has(id) || pk.x !== e.x || pk.y !== e.y) continue;
          ground.delete(id);
          if (pk.kind === 'cache' || pk.kind === 'vault' || pk.kind === 'relic') {
            players[pid].royale[pk.kind]++;
            note(`${playerName(pid)} takes a ${pk.kind}${pk.roll ? ` (${pk.roll})` : ''}`);
          }
          break;
        }
      } else if (FX_KEYS[e.id] && pid >= 0) {
        players[pid].royale[FX_KEYS[e.id]]++;
        if (e.id !== 'locator_pulse' && e.id !== 'salvage') note(`${playerName(pid)}: ${FX_KEYS[e.id]}`);
      }
    } else if (e.t === 'kill' && e.what === 'exile') {
      players[e.victim].royale.exile++;
      note(`${playerName(e.victim)} is an Exile (Core destroyed by ${playerName(e.killer)})`);
    } else if (e.t === 'eliminated') {
      players[e.player].outSec = sec();
      players[e.player].by = e.by;
      note(`${playerName(e.player)} is out, #${e.placement} (by ${playerName(e.by)})`);
    }
  };

  const limit = spec.maxMin * 60;
  while (w.phase !== 'ended' && sec() < limit) {
    const a = performance.now();
    sim.step();
    report.worstTickMs = Math.max(report.worstTickMs, performance.now() - a);
    for (const e of w.events) onEvent(e);
    for (const pk of w.pickups.values()) {
      if (ground.has(pk.id)) continue;
      ground.set(pk.id, { kind: pk.kind, roll: pk.roll, x: pk.x, y: pk.y });
      if (pk.kind === 'cache') report.appeared.caches++;
      if (pk.kind === 'vault') report.appeared.vaults++;
    }
    for (const m of w.smokeMarkers) {
      if (smoke.has(m.untilTick * 512 + (m.cx & 511))) continue;
      smoke.add(m.untilTick * 512 + (m.cx & 511));
      report.appeared.smoke++;
    }
    if (w.tick % TICK_RATE === 0) sample(w);
  }

  function sample(world: World): void {
    for (const u of world.units.values()) {
      if (u.owner < 0 || u.isCommander || units.has(u.id)) continue;
      units.add(u.id);
      const r = players[u.owner].units;
      const role = unitRole(u.def);
      r[role] = (r[role] ?? 0) + 1;
    }
    for (const q of world.structures.values()) {
      if (q.owner < 0 || q.state !== 'active' || built.has(q.id)) continue;
      built.add(q.id);
      (players[q.owner].built[structureRole(q.def)] ??= []).push(Math.round(sec()));
    }
    for (const p of world.players) {
      // A relic that left its slot was used: they can't be dropped.
      const now = [...p.relics];
      for (const r of held[p.id]) {
        const i = now.indexOf(r);
        if (i >= 0) now.splice(i, 1);
        else {
          players[p.id].royale.relic_used++;
          note(`${playerName(p.id)} uses ${r}`);
        }
      }
      held[p.id] = [...p.relics];
    }
    const s = sec();
    if (s < 60 || s % 60 !== 0) return;
    const value = worths(world);
    for (const p of world.players) {
      players[p.id].earned.push(Math.floor(p.stats.cashEarned / 1000));
      players[p.id].army.push(Math.floor(value[p.id].army / 1000));
    }
  }

  report.ended = w.phase === 'ended';
  report.sec = Math.floor(sec());
  report.winner = report.ended ? (w.players.find((p) => p.team === w.winnerTeam)?.id ?? -1) : -1;
  for (const p of w.players) {
    const r = players[p.id];
    r.placement = p.placement;
    r.kills = p.stats.kills;
    r.unitsLost = p.stats.unitsLost;
    r.structuresKilled = p.stats.structuresKilled;
    r.structuresLost = p.stats.structuresLost;
    r.commands = p.stats.commands;
  }
  report.ms = Math.round(performance.now() - t0);
  return report;
}
