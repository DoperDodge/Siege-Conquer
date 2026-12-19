import type { RelicDef } from './types';

/** Relics (§13.3). Effects are implemented in sim/systems by id. */
export const RELICS: RelicDef[] = [
  { id: 'orbital_strike', name: 'Orbital Strike Beacon', desc: '1,500 damage, radius 3, anywhere you have vision.', targeting: 'point' },
  { id: 'cloak_field', name: 'Cloak Field', desc: 'Your structures within radius 10 of a point become invisible for 90 s.', targeting: 'point' },
  { id: 'chrono_battery', name: 'Chrono Battery', desc: 'Main Grid satisfaction locked at 100% for 60 s, batteries filled.', targeting: 'none' },
  { id: 'prototype_walker', name: 'Prototype Walker', desc: "Spawns your faction's T3 unit at your commander.", targeting: 'none' },
  { id: 'phase_scanner', name: 'Phase Scanner', desc: 'Your next Locator pulse is near-exact (E = 2).', targeting: 'none' },
  { id: 'nanite_cloud', name: 'Nanite Cloud', desc: 'All your structures heal 30% over 10 s.', targeting: 'none' },
  { id: 'signal_scrambler', name: 'Signal Scrambler', desc: "Pick a player you've pinged: their Locator is offline for 5 min.", targeting: 'player' },
  { id: 'gold_seeder', name: 'Gold Seeder', desc: 'Creates a 16-tile gold vein with a Vein Heart on explored land.', targeting: 'point' },
  { id: 'mercenary_contract', name: 'Mercenary Contract', desc: '6 neutral mercs fight for you for 3 min.', targeting: 'none' },
  { id: 'emergency_thrusters', name: 'Emergency Thrusters', desc: 'Free Core Relaunch with 5 s prep.', targeting: 'point' },
];

export const RELIC_IDS = RELICS.map((r) => r.id);
export function relicDef(id: string): RelicDef | undefined {
  return RELICS.find((r) => r.id === id);
}
