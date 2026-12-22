// Adds up match reports into the balance lab's tables (§25.3): win rates per faction and level, match length,
// income and army curves, unit usage and how often each battle-royale system was used.
import { clock, playerName, ROYALE_KEYS, type MatchReport, type PlayerReport, type RoyaleKey } from './match';

export interface GroupRow {
  key: string;
  players: number;
  wins: number;
  /** Average placement (matches cut off count their survivors as 1st). */
  place: number;
  /** Average cash earned ($) and army value ($) at the asked minutes, over the players still in the match then. */
  earned: number[];
  army: number[];
}

export interface Summary {
  matches: number;
  ended: number;
  /** Match length of the finished matches, in seconds: shortest, median, longest. */
  length: [number, number, number];
  minutes: number[];
  factions: GroupRow[];
  levels: GroupRow[];
  /** Per match: how many of each appeared, and how often players used each system. */
  appeared: Record<keyof MatchReport['appeared'], number>;
  royale: Record<RoyaleKey, number>;
  /** Units fielded per match by common role, most used first. */
  units: [string, number][];
  /** When the nth structure of a role stood (median seconds) and how many players built it: "refinery 2" → [130, 7]. */
  built: [string, number, number][];
  worstTickMs: number;
}

/** Structures whose build times are worth a look, and how many of each. */
const TIMED: Record<string, number> = { refinery: 3, barracks: 1, exchange: 1, war_factory: 2, core_tower: 2, comms_array: 1, locator_array: 1, tech_lab: 1, repair_depot: 1, spark: 1 };

const avg = (list: number[]): number => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

export function median(list: number[]): number {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** A curve's value at a minute mark, if the player was still in the match then. */
function at(p: PlayerReport, curve: number[], minute: number): number | null {
  if (p.outSec >= 0 && p.outSec < minute * 60) return null;
  return curve[minute - 1] ?? null;
}

function group(reports: MatchReport[], keyOf: (p: PlayerReport) => string, minutes: number[]): GroupRow[] {
  const by = new Map<string, { p: PlayerReport; won: boolean }[]>();
  for (const r of reports) {
    r.players.forEach((p, id) => {
      const k = keyOf(p);
      let list = by.get(k);
      if (!list) by.set(k, (list = []));
      list.push({ p, won: r.winner === id });
    });
  }
  return [...by]
    .map(([key, list]) => ({
      key,
      players: list.length,
      wins: list.filter((e) => e.won).length,
      place: avg(list.map((e) => e.p.placement || 1)),
      earned: minutes.map((m) => avg(list.map((e) => at(e.p, e.p.earned, m)).filter((v) => v !== null))),
      army: minutes.map((m) => avg(list.map((e) => at(e.p, e.p.army, m)).filter((v) => v !== null))),
    }))
    .sort((a, b) => b.wins / b.players - a.wins / a.players || (a.key < b.key ? -1 : 1));
}

export function summarize(reports: MatchReport[], minutes: number[] = [5, 10, 15, 20]): Summary {
  const n = Math.max(1, reports.length);
  const lengths = reports.filter((r) => r.ended).map((r) => r.sec);
  const appeared = { caches: 0, vaults: 0, smoke: 0, sites: 0 };
  const royale = Object.fromEntries(ROYALE_KEYS.map((k) => [k, 0])) as Record<RoyaleKey, number>;
  const units = new Map<string, number>();
  const built = new Map<string, number[]>();
  for (const r of reports) {
    for (const k of Object.keys(appeared) as (keyof typeof appeared)[]) appeared[k] += r.appeared[k] / n;
    for (const p of r.players) {
      for (const k of ROYALE_KEYS) royale[k] += p.royale[k] / n;
      for (const [u, c] of Object.entries(p.units)) units.set(u, (units.get(u) ?? 0) + c / n);
      for (const [role, at] of Object.entries(p.built)) {
        for (let i = 0; i < Math.min(at.length, TIMED[role] ?? 0); i++) {
          const k = i ? `${role} ${i + 1}` : role;
          built.set(k, [...(built.get(k) ?? []), at[i]]);
        }
      }
    }
  }
  return {
    matches: reports.length,
    ended: lengths.length,
    length: lengths.length ? [Math.min(...lengths), median(lengths), Math.max(...lengths)] : [0, 0, 0],
    minutes,
    factions: group(reports, (p) => p.faction, minutes),
    levels: group(reports, (p) => p.level, minutes),
    appeared,
    royale,
    units: [...units].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
    built: [...built].map(([k, at]) => [k, Math.round(median(at)), at.length] as [string, number, number]).sort((a, b) => a[1] - b[1]),
    worstTickMs: Math.max(0, ...reports.map((r) => r.worstTickMs)),
  };
}

const cell = (s: string | number, w: number): string => String(s).padStart(w);
const k$ = (v: number): string => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`);

function table(title: string, rows: GroupRow[], minutes: number[]): string[] {
  const head = `${title.padEnd(12)}${cell('played', 7)}${cell('wins', 6)}${cell('win %', 7)}${cell('place', 7)}  | earned $ at ${minutes.map((m) => cell(`${m}:00`, 7)).join('')}  | army $ at ${minutes.map((m) => cell(`${m}:00`, 7)).join('')}`;
  return [
    head,
    ...rows.map(
      (r) =>
        `${r.key.padEnd(12)}${cell(r.players, 7)}${cell(r.wins, 6)}${cell(((100 * r.wins) / r.players).toFixed(0), 7)}${cell(r.place.toFixed(2), 7)}  | ${' '.repeat(12)}${r.earned.map((v) => cell(k$(v), 7)).join('')}  | ${' '.repeat(10)}${r.army.map((v) => cell(k$(v), 7)).join('')}`,
    ),
  ];
}

/** The summary as plain text for a terminal. */
export function printSummary(s: Summary): string {
  const f = (v: number) => v.toFixed(1);
  return [
    `${s.ended} of ${s.matches} matches ended; length ${clock(s.length[1])} median (${clock(s.length[0])} to ${clock(s.length[2])}); slowest tick ${s.worstTickMs.toFixed(0)} ms`,
    '',
    ...table('faction', s.factions, s.minutes),
    ...(s.levels.length > 1 ? ['', ...table('level', s.levels, s.minutes)] : []),
    '',
    `per match: ${f(s.appeared.caches)} caches (${f(s.royale.cache)} taken), ${f(s.appeared.vaults)} vaults (${f(s.royale.vault)} taken), ${f(s.appeared.sites)} relic sites cleared, ${f(s.royale.relic)} ground relics taken, ${f(s.royale.relic_used)} relics used,`,
    `           ${f(s.royale.locator_pulse)} Locator pulses, ${f(s.royale.capture)} captures, ${f(s.royale.salvage)} salvages, ${f(s.royale.relaunch)} relaunches, ${f(s.royale.exile)} exiles (${f(s.royale.reboot)} rebooted), ${f(s.appeared.smoke)} smoke markers`,
    `built (median, players): ${s.built.map(([k, at, c]) => `${k} ${clock(at)} (${c})`).join(', ')}`,
    `units per match: ${s.units.map(([u, c]) => `${u} ${c.toFixed(0)}`).join(', ')}`,
  ].join('\n');
}

/** One match as text: its result line, a line per player, and (with `log`) its notable moments. */
export function printMatch(r: MatchReport, log: boolean): string {
  const out = [`seed ${r.spec.seed}: ${r.ended ? `${playerName(r.winner)} (${r.players[r.winner]?.faction ?? '-'}) wins at ${clock(r.sec)}` : `cut off at ${clock(r.sec)}`} — ${(r.ms / 1000).toFixed(1)} s`];
  if (log) out.push(...r.log.map((l) => `  ${l}`));
  r.players.forEach((p, id) => {
    const used = ROYALE_KEYS.filter((k) => p.royale[k]).map((k) => `${k} ${p.royale[k]}`);
    out.push(
      `  #${p.placement || '-'} ${playerName(id).padEnd(6)}${p.faction.padEnd(12)}${p.level.padEnd(7)} earned $${k$(p.earned[p.earned.length - 1] ?? 0).padEnd(7)} kills ${String(p.kills).padEnd(4)} lost ${String(p.unitsLost).padEnd(4)} structures ${p.structuresKilled}/${p.structuresLost}, ${p.commands} orders${used.length ? `; ${used.join(', ')}` : ''}`,
    );
  });
  return out.join('\n');
}
