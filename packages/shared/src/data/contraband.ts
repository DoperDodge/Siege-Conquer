// What a Black Market sells on the side (§15.1). The ship carries it and uses it like an ability of its own.
import type { AbilityDef } from './types';

export interface ContrabandDef extends AbilityDef {
  name: string;
  desc: string;
  brief: string;
  /** In $. */
  price: number;
}

export const CONTRABAND: ContrabandDef[] = [
  {
    id: 'smoke_bomb', name: 'Smoke Bomb', price: 300, desc: 'A cloud of radius 4 that nobody on the ground sees through, for 12 s.', brief: 'Blocks the sight for {sec}s',
    cooldownSec: 0, targeting: 'point', range: 12, params: { radius: 4, sec: 12 },
  },
  {
    id: 'sticky_mine', name: 'Sticky Mine', price: 400, desc: 'Sticks to an enemy vehicle and takes 400 HP off it 5 s later.', brief: '{damage} damage after {fuseSec}s',
    cooldownSec: 0, targeting: 'unit', on: ['ground_vehicles'], range: 6, hostile: true, params: { damage: 400, fuseSec: 5 },
  },
  {
    id: 'informant', name: 'Bribed Informant', price: 1500, desc: 'Tells you roughly where one enemy Core is. You can\'t pick whose.', brief: 'Finds one enemy Core',
    cooldownSec: 0, targeting: 'none', hostile: true, params: { errorPct: 70 },
  },
];

/** Pieces a ship can carry. */
export const CONTRABAND_MAX_HELD = 3;
/** What a Black Market gives for a held Relic, in $. */
export const FENCE_PRICE = 2000;

export function contrabandDef(id: string): ContrabandDef | undefined {
  return CONTRABAND.find((c) => c.id === id);
}
