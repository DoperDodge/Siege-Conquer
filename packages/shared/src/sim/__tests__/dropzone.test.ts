// The Orbital View's landing overlay (§4.1) must agree with the server's rule (§4.2) for the whole drop phase.
import { describe, expect, it } from 'vitest';
import '../../index';
import { allMapDefs } from '../../data/registry';
import { coreTopLeft, dropLandableMask } from '../dropzone';
import { Sim } from '../sim';
import { defaultSettings } from '../settings';
import { isLandable } from '../systems/matchflow';

describe('drop landable mask', () => {
  for (const def of allMapDefs()) {
    it(`matches isLandable at the drop phase on ${def.id}`, () => {
      const sim = new Sim({
        seed: 5,
        mapId: def.id,
        settings: defaultSettings({ mapId: def.id, maxPlayers: 2 }),
        players: [0, 1].map((id) => ({ id, name: `P${id}`, faction: 'bulwark' as const, team: id, color: id })),
      });
      const w = sim.world;
      expect(w.phase).toBe('drop');
      expect(w.sites.length).toBeGreaterThan(0);
      const mask = dropLandableMask(def, w.map.terrain, w.sites);
      let valid = 0;
      const wrong: string[] = [];
      for (let ty = 0; ty < w.map.height; ty++) {
        for (let tx = 0; tx < w.map.width; tx++) {
          const want = isLandable(w, tx, ty);
          if (want) valid++;
          if ((mask[ty * w.map.width + tx] === 1) !== want && wrong.length < 5) wrong.push(`${tx},${ty} want ${want}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(valid).toBeGreaterThan(100);
    });
  }

  it('pins are Core centres', () => {
    expect(coreTopLeft(40, 30)).toEqual({ tx: 38, ty: 28 });
  });
});
