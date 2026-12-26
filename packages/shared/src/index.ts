// @fallpoint/shared public entry. Importing this registers all content (maps, factions).
export * from './math/fixed';
export * from './math/trig';
export * from './math/prng';
export * from './math/hash';

export * from './data/types';
export * from './data/constants';
export * from './data/damage';
export * from './data/terrain';
export * from './data/weapons';
export * from './data/structures';
export * from './data/units';
export * from './data/relics';
export * from './data/contraband';
export * from './data/registry';
export { FACTIONS, FACTION_IDS } from './data/factions';
export * from './data/maps';

export * from './sim/types';
export * from './sim/settings';
export * from './sim/commands';
export * from './sim/world';
export * from './sim/resources';
export * from './sim/damage';
export * from './sim/traits';
export * from './sim/tech';
export * from './sim/spatial';
export * from './sim/sim';
export { defineCommand, ownedUnits } from './sim/systems/apply';

export * from './mapgen/generate';
export * from './sim/dropzone';
export { decodeTimelapse } from './sim/royale/stats';
export { relaunchDescending } from './sim/royale/relaunch';
