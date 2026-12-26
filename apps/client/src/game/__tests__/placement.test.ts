// Dragging a line of buildings (§9.1) and what an Energy Barrier emitter tells you (§10.1, D-CLIENT-42).
import '@fallpoint/shared';
import { SUB_PER_TILE } from '@fallpoint/shared';
import type { StructureView, ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { setup } from '../../input/__tests__/helpers';
import { barrierTrouble } from '../barriers';
import { lineOrigins } from '../placement';

describe('lineOrigins', () => {
  const xs = (def: string, x1: number, diagonal = false) => lineOrigins(def, 0, 10, 10, x1, 11, diagonal).map((p) => p.tx);

  it('puts walls next to each other along the longer axis', () => {
    expect(xs('copper_wall', 13)).toEqual([10, 11, 12, 13]);
    expect(lineOrigins('copper_wall', 0, 10, 10, 11, 7)).toEqual([10, 9, 8, 7].map((ty) => ({ tx: 10, ty })));
  });

  it('puts Energy Barrier emitters as far apart as a beam reaches, evenly, with one at each end', () => {
    expect(xs('energy_barrier', 10)).toEqual([10]);
    expect(xs('energy_barrier', 11)).toEqual([10]); // neighbours hold no beam
    expect(xs('energy_barrier', 12)).toEqual([10, 12]);
    expect(xs('energy_barrier', 17)).toEqual([10, 17]); // six free tiles
    expect(xs('energy_barrier', 18)).toEqual([10, 14, 18]);
    expect(xs('energy_barrier', 30)).toEqual([10, 17, 23, 30]);
    expect(xs('energy_barrier', 0)).toEqual([10, 5, 0]);
    expect(lineOrigins('energy_barrier', 0, 10, 10, 12, 20)).toEqual([10, 15, 20].map((ty) => ({ tx: 10, ty })));
    expect(xs('energy_barrier', 17, true)).toEqual([10, 17]); // a beam never runs diagonally
  });
});

describe('barrierTrouble: why your emitter holds no beam', () => {
  const post = (id: number, tx: number, o: Partial<StructureView> = {}) => (v: ViewSnapshot) => {
    v.structures.push({ ...v.structures.find((s) => s.def === 'barracks' && s.owner === 0)!, id, def: 'energy_barrier', tx, ty: 30, w: 1, h: 1, ...o });
  };
  function trouble(id: number, ...edits: ((v: ViewSnapshot) => void)[]) {
    const f = setup();
    const v = { ...f.client.view!, tick: 3, you: { ...f.client.view!.you } } as ViewSnapshot;
    v.structures = v.structures.slice();
    for (const e of edits) e(v);
    f.transport.views.emit(v);
    return barrierTrouble(f.client, f.client.structures.get(id)!);
  }
  const held = (v: ViewSnapshot) => {
    v.you.beams = [{ owner: 0, x0: 30.5 * SUB_PER_TILE, y0: 30.5 * SUB_PER_TILE, x1: 34.5 * SUB_PER_TILE, y1: 30.5 * SUB_PER_TILE, since: 0 }];
  };

  it('is quiet while it holds one, and for everything else', () => {
    expect(trouble(80, post(80, 30), post(81, 34), held)).toBeNull();
    expect(trouble(81, post(80, 30), post(81, 34), held)).toBeNull();
    expect(trouble(80, post(80, 30, { state: 'building' }))).toBeNull();
    expect(trouble(80, post(80, 30, { owner: 1 }))).toBeNull();
    expect(trouble(51)).toBeNull();
  });

  it('tells a missing partner from a beam that is down', () => {
    expect(trouble(80, post(80, 30))).toBe('alone');
    expect(trouble(80, post(80, 30), post(81, 38))).toBe('alone');
    expect(trouble(80, post(80, 30), post(81, 34))).toBe('down');
  });
});
