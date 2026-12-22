// Balance lab (§25.3): many accelerated headless bot matches, spread over the CPU cores, summed into win rates, match
// length, income and army curves, unit usage and battle-royale use.
//
//   pnpm balance -- --map scrapyard_bowl --matches 8 --level normal
//   pnpm balance -- --seed 3 --matches 1 --log          one match, minute by minute
import { fork } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FACTION_IDS, type FactionId } from '@fallpoint/shared';
import { BOT_LEVELS, type BotLevel } from '@fallpoint/shared/data/ai';
import type { GameMode } from '@fallpoint/shared/sim/settings';
import { mapIds, playMatch, type MatchReport, type MatchSpec } from './match';
import { printMatch, printSummary, summarize } from './summary';

const HELP = `Balance lab: headless bot matches.
  --map <id>         ${mapIds().join(' | ')} (default scrapyard_bowl)
  --matches <n>      how many matches, each with its own seed (default 8)
  --seed <n>         first seed (default 1)
  --players <n>      players per match (default 4)
  --factions <a,b>   factions to draw from; they rotate over the seats from match to match
  --level <a,b>      ${Object.keys(BOT_LEVELS).join(' | ')}; several rotate over the seats (default normal)
  --mode <m>         royale | classic | ... (default royale)
  --max <min>        give up on a match after this many minutes (default 90)
  --drop             play the drop phase instead of auto-placing the Cores
  --jobs <n>         matches at once (default: the number of CPU cores)
  --log              print each match's notable moments
  --json <file>      also write every report as JSON`;

/** Run the specs in child processes, `jobs` at a time; reports come back in the specs' order. */
function runAll(specs: MatchSpec[], jobs: number, onDone: (r: MatchReport) => void): Promise<MatchReport[]> {
  return new Promise((resolve, reject) => {
    const out: MatchReport[] = new Array(specs.length);
    let next = 0;
    let done = 0;
    const file = fileURLToPath(import.meta.url);
    for (let j = 0; j < Math.min(jobs, specs.length); j++) {
      const child = fork(file, ['--worker']);
      let at = -1;
      const feed = () => {
        if (next >= specs.length) {
          child.disconnect();
          return;
        }
        at = next++;
        child.send(specs[at]);
      };
      child.on('message', (r: MatchReport) => {
        out[at] = r;
        done++;
        at = -1;
        onDone(r);
        feed();
        if (done === specs.length) resolve(out);
      });
      child.on('exit', (code) => {
        if (code || at >= 0) reject(new Error(`A match process stopped (exit code ${code}${at >= 0 ? `, seed ${specs[at].seed}` : ''})`));
      });
      feed();
    }
  });
}

async function main(): Promise<void> {
  const { values: v } = parseArgs({
    // "pnpm balance -- --seed 3" hands the bare "--" on.
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      map: { type: 'string', default: 'scrapyard_bowl' },
      matches: { type: 'string', default: '8' },
      seed: { type: 'string', default: '1' },
      players: { type: 'string', default: '4' },
      factions: { type: 'string', default: FACTION_IDS.join(',') },
      level: { type: 'string', default: 'normal' },
      mode: { type: 'string', default: 'royale' },
      max: { type: 'string', default: '90' },
      drop: { type: 'boolean', default: false },
      jobs: { type: 'string', default: String(availableParallelism()) },
      log: { type: 'boolean', default: false },
      json: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (v.help) {
    console.log(HELP);
    return;
  }
  const n = Number(v.players);
  const first = Number(v.seed);
  const factions = v.factions.split(',') as FactionId[];
  const levels = v.level.split(',') as BotLevel[];
  const bad = [...factions.filter((f) => !FACTION_IDS.includes(f)), ...levels.filter((l) => !(l in BOT_LEVELS)), ...(mapIds().includes(v.map) ? [] : [v.map])];
  if (bad.length) throw new Error(`Unknown: ${bad.join(', ')}\n${HELP}`);
  const specs: MatchSpec[] = Array.from({ length: Number(v.matches) }, (_, i) => ({
    map: v.map,
    seed: first + i,
    mode: v.mode as GameMode,
    // Seats rotate, so no faction or level always gets the same corner.
    factions: Array.from({ length: n }, (_, s) => factions[(s + i * n) % factions.length]),
    levels: Array.from({ length: n }, (_, s) => levels[(s + i) % levels.length]),
    maxMin: Number(v.max),
    drop: v.drop,
  }));
  const t0 = performance.now();
  const reports = await runAll(specs, Number(v.jobs), (r) => {
    if (!v.log) console.log(printMatch(r, false).split('\n')[0]);
  });
  if (v.log) for (const r of reports) console.log(printMatch(r, true));
  console.log(`\n${v.map}, ${n} players, ${v.mode}: ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  console.log(printSummary(summarize(reports)));
  if (v.json) writeFileSync(v.json, JSON.stringify(reports));
}

if (process.argv.includes('--worker')) process.on('message', (spec: MatchSpec) => process.send!(playMatch(spec)));
else await main();
