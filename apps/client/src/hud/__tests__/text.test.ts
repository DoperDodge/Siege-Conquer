// How lines are broken on cards and tooltips.
import { allUnitDefs, allStructureDefs, CONTRABAND, RELICS } from '@fallpoint/shared';
import { describe, expect, it } from 'vitest';
import { textWidth, wrapWidth } from '../text';

describe('wrapWidth', () => {
  it('breaks between words, as late as it can', () => {
    expect(wrapWidth('one two three', textWidth('one two'))).toEqual(['one two', 'three']);
    expect(wrapWidth('a\nb', 100)).toEqual(['a', 'b']);
  });

  it('keeps a number and its unit on one line', () => {
    const w = textWidth('speed for 6');
    expect(wrapWidth('halves its speed for 6 s.', w)).toEqual(['halves its', 'speed for', '6 s.']);
    expect(wrapWidth('they fight for 3 min', textWidth('they fight for 3'))).toEqual(['they fight for', '3 min']);
    // Only after a number: this isn't one.
    expect(wrapWidth('take a min', textWidth('take a'))).toEqual(['take a', 'min']);
  });

  it('no description leaves a unit alone at the start of a line, however narrow the card', () => {
    const all = [...allUnitDefs(), ...allStructureDefs(), ...CONTRABAND, ...RELICS].flatMap((d) => [d.desc, ...('abilities' in d ? d.abilities.map((a) => a.desc) : [])]);
    const texts = all.filter((d): d is string => !!d);
    expect(texts.length).toBeGreaterThan(80);
    for (const t of texts) for (const w of [120, 128, 134, 140, 150]) for (const line of wrapWidth(t, w)) expect(line, t).not.toMatch(/^(s|min)\b/);
  });
});
