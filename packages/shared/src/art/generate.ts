// Placeholder art generator entry point (§19.6): builds every sprite sheet from the data registries so gameplay
// never waits on art. Deterministic: every sheet is seeded by its def id / terrain id, and drawing uses only
// integer trig tables and IEEE basic arithmetic, so browser, worker and node produce identical pixels.

import { allStructureDefs, allUnitDefs } from '../data/registry';
import type { StructureDef, UnitDef } from '../data/types';
import { unitSheets } from './units';
import { structureSheets } from './structures';
import { fxSheets } from './effects';
import { terrainSheets } from './terrain';
import { cameoSheet, iconSheets, powerCameoSheet } from './ui';
import type { ArtSet, SpriteSheet } from './types';

export interface GenerateOptions {
  units?: boolean;
  structures?: boolean;
  terrain?: boolean;
  fx?: boolean;
  icons?: boolean;
  cameos?: boolean;
  /** Restrict to these unit / structure def ids (others skipped). */
  only?: ReadonlySet<string>;
  /** Override the def lists (tests); defaults to the registry contents at call time. */
  unitDefs?: readonly UnitDef[];
  structureDefs?: readonly StructureDef[];
}

/** True for defs that get a sidebar cameo (§18.3: one per buildable). */
export function isBuildableUnit(d: UnitDef): boolean {
  return d.archetype !== 'commander' && !(d.flags ?? []).some((f) => f === 'commander' || f === 'neutral' || f === 'summon');
}
export function isBuildableStructure(d: StructureDef): boolean {
  return !d.hidden;
}

export function generateArt(opts: GenerateOptions = {}): ArtSet {
  const o = { units: true, structures: true, terrain: true, fx: true, icons: true, cameos: true, ...opts };
  const sheets: SpriteSheet[] = [];
  const want = (id: string) => !o.only || o.only.has(id);
  if (o.terrain) sheets.push(...terrainSheets());
  if (o.units) {
    for (const d of o.unitDefs ?? allUnitDefs()) {
      if (!want(d.id)) continue;
      const s = unitSheets(d);
      sheets.push(...s);
      if (o.cameos && isBuildableUnit(d)) sheets.push(cameoSheet(d.id, d.name, s));
    }
  }
  if (o.structures) {
    // The SPC tab's powers draw their cameos from the structures that grant them (D-CLIENT-32).
    const powerFrom: Record<string, { id: 'sweep' | 'relaunch'; name: string }> = { comms_array: { id: 'sweep', name: 'Sweep' }, core: { id: 'relaunch', name: 'Relaunch' } };
    for (const d of o.structureDefs ?? allStructureDefs()) {
      if (!want(d.id)) continue;
      const s = structureSheets(d);
      sheets.push(...s);
      if (o.cameos && isBuildableStructure(d)) sheets.push(cameoSheet(d.id, d.name, s));
      const power = powerFrom[d.id];
      if (o.cameos && power) sheets.push(powerCameoSheet(power.id, power.name, s));
    }
  }
  if (o.fx) sheets.push(...fxSheets());
  if (o.icons) sheets.push(...iconSheets());
  return toArtSet(sheets);
}

export function toArtSet(sheets: SpriteSheet[]): ArtSet {
  const byKey = new Map<string, SpriteSheet>();
  for (const s of sheets) {
    if (byKey.has(s.key)) throw new Error(`Duplicate sprite key: ${s.key}`);
    byKey.set(s.key, s);
  }
  return { sheets, byKey };
}
