// What the loading screen says (LOADING, §3): who is in, whom the start waits for, and a tip. Pure functions.
import { FACTIONS } from '@fallpoint/shared';
import { EXILE, RELAUNCH, SURGE } from '@fallpoint/shared/data/constants';
import type { MatchInfo } from '@fallpoint/shared/net/view';
import { cachesOn } from '@fallpoint/shared/sim/royale/caches';
import { surgesOn } from '@fallpoint/shared/sim/royale/surge';
import { voteOn } from '@fallpoint/shared/sim/royale/vote';
import { brExtrasEnabled } from '@fallpoint/shared/sim/settings';
import { clock, colorHex } from './lobbyText';

export interface LoadingRow {
  id: number;
  name: string;
  faction: string;
  color: string;
  /** "Team 2"; empty in a free-for-all. */
  team: string;
  you: boolean;
  state: 'bot' | 'ready' | 'loading';
}

/** Everybody in the match, teammates together. `waiting`: the players whose screens aren't built yet. */
export function loadingRows(info: MatchInfo, waiting: readonly number[]): LoadingRow[] {
  const teams = info.settings.teams !== 'ffa';
  return [...info.players]
    .sort((a, b) => (teams ? a.team - b.team : 0) || a.id - b.id)
    .map((p) => ({
      id: p.id,
      name: p.name,
      faction: FACTIONS[p.faction]?.name ?? p.faction,
      color: colorHex(p.color),
      team: teams ? `Team ${p.team + 1}` : '',
      you: p.id === info.you,
      state: p.isBot ? 'bot' : waiting.includes(p.id) ? 'loading' : 'ready',
    }));
}

export function loadingStatus(info: MatchInfo, waiting: readonly number[]): string {
  if (waiting.includes(info.you)) return 'Loading the map';
  if (waiting.length > 1) return `Waiting for ${waiting.length} players`;
  const last = info.players.find((p) => p.id === waiting[0]);
  return last ? `Waiting for ${last.name}` : 'Here we go';
}

export interface Tip {
  text: (info: MatchInfo) => string;
  /** Only where the match's rules make it true. */
  when?: (info: MatchInfo) => boolean;
}

export const TIPS: readonly Tip[] = [
  { text: () => 'Landing spots are secret. If two want the same one, whoever locked in first gets it.', when: (i) => !i.settings.skipDrop && i.settings.dropIntel === 'hidden' },
  { text: (i) => `Players can't hurt each other for the first ${clock(i.settings.graceSec)}. Scout, build, and get your turrets up.`, when: (i) => i.settings.graceSec > 0 },
  { text: () => 'Gold pays for everything. Put your first Refinery right next to a vein.' },
  { text: () => 'Gold too far away? A Core Tower brings your build area closer to it.' },
  { text: () => 'Your commander builds twice as fast as a drone. Stay close to what you need first.' },
  { text: () => 'A move order keeps going. An attack-move stops to fight what it meets.' },
  { text: () => 'Shells and rockets tear down buildings. Bullets barely scratch them.' },
  { text: () => 'A Locator Array finds enemy Cores. A Signal Jammer near yours can make it miss.' },
  { text: (i) => `Destroy a Core and a fifth of its cash is yours at once.${brExtrasEnabled(i.settings) ? ' The vault in the ruins holds even more.' : ''}` },
  { text: () => 'Orbital Caches are announced to everybody. Come early, or come armed.', when: (i) => cachesOn(i.settings) },
  { text: () => 'Out of the match? You still have a say: vote where the next Orbital Cache lands.', when: (i) => voteOn(i.settings) },
  { text: () => `Power surge! One Derrick pays ${SURGE.payMult} times as much for ${clock(SURGE.lastSec)}. Send an Engineer, and tanks to keep it.`, when: (i) => surgesOn(i.settings) },
  { text: () => 'Smoke on the horizon is a big fight. Show up when both sides are worn out.', when: (i) => i.settings.battleSmoke && brExtrasEnabled(i.settings) },
  { text: () => `Core lost? Your commander has ${EXILE.durationSec} seconds to reach a Derelict Core and start over. Once.`, when: (i) => i.settings.exileProtocol },
  { text: () => `From ${clock(RELAUNCH.availableSec)} on your Core can take off and land somewhere safer.`, when: (i) => i.players[i.you]?.faction !== 'iron_caravan' },
];

/** One of the tips that are true in this match, the same for everybody in it. */
export function loadingTip(info: MatchInfo): string {
  const fit = TIPS.filter((t) => t.when?.(info) ?? true);
  return fit[info.seed % fit.length].text(info);
}
