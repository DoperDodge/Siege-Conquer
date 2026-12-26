// The art the game draws keeps the rules of the guide (§19.1–§19.3): the same lint as the command line, on every sheet.
import '@fallpoint/shared';
import { atlasJSON, frameName, generateArt, packSheets, toRGBA } from '@fallpoint/shared/art/index';
import { describe, expect, it } from 'vitest';
import { lintAtlas } from '../lint';

describe('generated art', () => {
  const art = generateArt();

  it('is on the palette, on the canvases of the guide, complete, and shows whose it is', () => {
    const packed = packSheets(art.sheets);
    const pages = packed.pages.map((p) => ({ w: p.w, h: p.h, rgba: toRGBA(p) }));
    const json = atlasJSON(packed, pages.map((_, i) => `page ${i}`), (f) => frameName(f.sheet.key, f.frame.anim, f.frame.dir, f.frame.frame));
    const { issues, sheets } = lintAtlas(json, pages);
    expect(issues.filter((i) => i.severity === 'error').map((i) => `${i.where}: ${i.message}`)).toEqual([]);
    expect(sheets).toBe(art.sheets.length);
  });

  it('fits its canvases: nothing is cut off at an edge', () => {
    expect(art.sheets.filter((s) => s.meta?.clipped).map((s) => s.key)).toEqual([]);
  });
});
