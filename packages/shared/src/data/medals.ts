// Medals (docs/IDEAS.md #3, D-BR-31): deeds worth a cheer. They change nothing in a match, and each player can earn
// each of them once per match.
export const MEDAL_RULES = {
  /** Two Cores this close together. */
  doubleSec: 120,
  conquerorCores: 3,
  /**
   * What the victim had `agoSec` before the Core fell (cash, materials and army; by the time it falls, nobody has an
   * army left) in % of what the victor had then, and at least this much ($).
   */
  giant: { agoSec: 300, pct: 125, minWorth: 5_000 },
  /** Fewer units than this lost since the player's last Core, or since the start. */
  untouchableUnits: 10,
  massacre: { kills: 20, sec: 10 },
  /** One unit. */
  legendKills: 15,
  /** The Core was below `underPct` % of its HP and is back above `safePct` %. */
  closeCall: { underPct: 20, safePct: 50 },
} as const;

/** The greatest first: when one deed earns several, everybody else hears about the first of them only. */
export const MEDAL_IDS = [
  'conqueror',
  'double_kill',
  'payback',
  'giant_slayer',
  'untouchable',
  'bounty_hunter',
  'base_breaker',
  'back_from_the_dead',
  'close_call',
  'massacre',
  'ace',
  'living_legend',
  'grave_robber',
  'highwayman',
  'first_blood',
] as const;
export type MedalId = (typeof MEDAL_IDS)[number];

export interface MedalDef {
  name: string;
  /** What for, said so that it fits you and anybody else. Up to 31 characters: beside the medal on an upright phone. */
  why: string;
  /**
   * Everybody hears about it at once: it follows from something the kill feed tells them anyway, or (first blood) says
   * no more than that somebody is fighting. The others are the player's own business until the results: "their Core
   * almost fell" would be an invitation.
   */
  open: boolean;
  metal: 'gold' | 'silver' | 'bronze';
}

const R = MEDAL_RULES;

export const MEDALS: Record<MedalId, MedalDef> = {
  conqueror: { name: 'Conqueror', why: 'Destroyed three Cores', open: true, metal: 'gold' },
  double_kill: { name: 'Double kill', why: `Two Cores within ${R.doubleSec / 60} minutes`, open: true, metal: 'gold' },
  payback: { name: 'Payback', why: 'Revenge for a lost Core', open: true, metal: 'gold' },
  giant_slayer: { name: 'Giant slayer', why: 'Broke an enemy who was ahead', open: true, metal: 'gold' },
  untouchable: { name: 'Untouchable', why: `A Core for under ${R.untouchableUnits} units`, open: true, metal: 'gold' },
  bounty_hunter: { name: 'Bounty hunter', why: "Broke the Most Wanted's Core", open: true, metal: 'silver' },
  base_breaker: { name: 'Base breaker', why: 'Destroyed an enemy Core', open: true, metal: 'silver' },
  back_from_the_dead: { name: 'Back from the dead', why: 'Rebooted a Core out of Exile', open: false, metal: 'gold' },
  close_call: { name: 'Close call', why: `Saved a Core from under ${R.closeCall.underPct}%`, open: false, metal: 'silver' },
  massacre: { name: 'Massacre', why: `Destroyed ${R.massacre.kills} units in ${R.massacre.sec} s`, open: false, metal: 'silver' },
  ace: { name: 'Ace', why: 'Shot down an enemy commander', open: false, metal: 'silver' },
  living_legend: { name: 'Living legend', why: `One unit, ${R.legendKills} kills`, open: false, metal: 'silver' },
  grave_robber: { name: 'Grave robber', why: 'Took a Vault others fought for', open: false, metal: 'bronze' },
  highwayman: { name: 'Highwayman', why: 'Shot down a supply bundle', open: false, metal: 'bronze' },
  first_blood: { name: 'First blood', why: 'The first kill of the match', open: true, metal: 'bronze' },
};
