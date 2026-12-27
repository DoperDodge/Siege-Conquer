// FALLPOINT art toolkit (§19): palette-indexed images, bitmap fonts, placeholder sprite generator, atlas packing
// and a dependency-free PNG codec. Pure TS, DOM-free (browser, worker, node). Import as
// '@fallpoint/shared/art/index' (the package root index is owned by the sim team).
export * from './types';
export * from './image';
export * from './rng';
export * from './font';
export * from './stack';
export * from './sheet';
export * from './units';
export * from './structures';
export { buildingPosts } from './factions';
export type { Posts } from './parts';
export * from './effects';
export * from './terrain';
export * from './ui';
export * from './generate';
export * from './pack';
export * from './png';
