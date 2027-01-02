// Infantry on the buildings it holds (§11.9, D-CLIENT-58): who stands where, who fires, and whose colours it all has.
import '@fallpoint/shared';
import { structureDef } from '@fallpoint/shared';
import { buildingPosts, findFrame, structureSpriteKey, unitSpriteKey } from '@fallpoint/shared/art/index';
import { SF, UF, type StructureView, type ViewEvent } from '@fallpoint/shared/net/index';
import { afterAll, describe, expect, it } from 'vitest';
import { CORE, RIFLE_A } from '../../input/__tests__/helpers';
import { EffectsLayer } from '../effects';
import { EntityLayers } from '../entities';
import { artFor, paint, renderSetup, type Painted, type RenderFixture } from './helpers';

const [WALL, TOWER, KEEP] = ['bastion_large_copper_wall', 'keep_tower', 'keep'];
const MEN = ['rifleman', 'rocket_trooper', 'deckhand', 'shieldwall'];
const lib = artFor([...MEN, WALL, TOWER, KEEP], true);
afterAll(() => lib.destroy());

const ID = 70;
/** The building's top left, tiles and px. */
const AT = 30;
const PX = AT * 16;
const sub = (px: number) => px * 256;

/** A figure's colour as painted: its team pixels in the ramp of `owner`. */
const inked = (f: RenderFixture, c: number, owner: number) => (c >= 64 && c < 68 ? f.rc.ramp(owner).indices[c - 64] : c);

/** Who stands at a place of the building and what it does: '<owner>:<def> <anim> <direction>', '' = nobody. */
function whoAt(f: RenderFixture, p: Painted, def: string, i: number): string {
  const { at, hidden } = buildingPosts(def)!;
  const [x0, y0] = [PX + at[i][0] - 6, PX + at[i][1] - 10];
  let [who, best] = ['', 0.95];
  for (const man of MEN) {
    const sheet = lib.sheet(unitSpriteKey(man))!;
    for (const anim of ['idle', 'shoot']) {
      for (let k = 0; k < 8 * sheet.anims[anim]; k++) {
        const { img } = findFrame(sheet, anim, k & 7, k >> 3)!;
        for (const owner of [0, 1, 2]) {
          let [same, all] = [0, 0];
          for (let q = 0; q < img.w * (img.h - hidden); q++) {
            if (img.px[q] === 255) continue;
            all++;
            if (p.at(x0 + (q % img.w), y0 + Math.floor(q / img.w)) === inked(f, img.px[q], owner)) same++;
          }
          if (same / all > best) [who, best] = [`${owner}:${man} ${anim} ${k & 7}`, same / all];
        }
      }
    }
  }
  return who;
}

function scene(def: string, owner = 0) {
  const f = renderSetup(lib);
  const layer = new EntityLayers();
  const { info, view } = f.client;
  const base = view!.units.find((u) => u.id === RIFLE_A)!;
  const [w, h] = structureDef(def).size;
  const building: StructureView = { ...view!.structures.find((s) => s.id === CORE)!, id: ID, def, owner, tx: AT, ty: AT, w, h, state: 'active', hp: 100, maxHp: 100, holder: -1, men: 0 };
  // An ally, Bulwark like the enemy.
  info!.players.push({ ...info!.players[1], id: 2, team: info!.players[0].team, color: 4 });
  /** `ticks` go by, with these men of mine in it (def by id) and whatever else is true of it by then; what is painted at the end. */
  const go = (mine: Record<number, string> = {}, o: Partial<StructureView> = {}, events: ViewEvent[] = [], ticks = 1): Painted => {
    f.push((v) => {
      const inside = Object.entries(mine);
      const men = o.men ?? inside.length;
      v.structures = [...v.structures.filter((s) => s.id !== ID), { ...building, men, flags: men ? SF.MANNED : 0, ...o }];
      v.units = [...v.units.filter((u) => u.id < 80), ...inside.map(([id, d]) => ({ ...base, id: Number(id), def: d, inside: ID, flags: UF.OWN | UF.INSIDE, x: sub(PX + w * 8), y: sub(PX + h * 8) }))];
      v.events = events;
    }, ticks);
    layer.track(f.rc);
    layer.draw(f.rc);
    return paint(layer.ground.container);
  };
  const all = (p: Painted) => buildingPosts(def)!.at.map((_, i) => whoAt(f, p, def, i));
  return {
    f,
    layer,
    go,
    /** Who stands at each place after a tick like that. */
    who: (...a: Parameters<typeof go>) => all(go(...a)),
    /** Somebody in it fires at something `dx`, `dy` tiles from its middle. */
    shot: (weapon: string, dx: number, dy: number, by = 0) => ({ t: 'fx', id: weapon, x: sub(PX + w * 8), y: sub(PX + h * 8), x2: sub(PX + w * 8 + dx * 16), y2: sub(PX + h * 8 + dy * 16), owner: by }) as ViewEvent,
  };
}

describe('who stands on a building', () => {
  it('everybody of yours who is in it, each with its own look, the first at the first place', () => {
    const s = scene(WALL);
    expect(s.who()).toEqual(['', '']);
    expect(s.who({ 81: 'rifleman' })).toEqual(['0:rifleman idle 3', '']);
    expect(s.who({ 81: 'rifleman', 82: 'rocket_trooper' })).toEqual(['0:rifleman idle 3', '0:rocket_trooper idle 1']);
  });

  it('whoever gets out leaves its place to the next one; the others stay where they are', () => {
    const s = scene(WALL);
    s.go({ 81: 'rifleman', 82: 'rocket_trooper' });
    expect(s.who({ 82: 'rocket_trooper' })).toEqual(['', '0:rocket_trooper idle 1']);
    expect(s.who({ 82: 'rocket_trooper', 83: 'deckhand' })).toEqual(['0:deckhand idle 3', '0:rocket_trooper idle 1']);
    expect(s.who()).toEqual(['', '']);
  });

  it('all ten in a Keep show, and the parapets hide their legs', () => {
    const s = scene(KEEP);
    const empty = s.go();
    const full = s.go(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [81 + i, 'rifleman'])));
    const { at, hidden } = buildingPosts(KEEP)!;
    expect(hidden).toBeGreaterThan(0);
    for (const [x, y] of at) {
      const head = [PX + x - 1, PX + y - 7, PX + x + 1, PX + y - 5] as const;
      const legs = [PX + x - 6, PX + y + 2 - hidden, PX + x + 5, PX + y + 1] as const;
      expect(full.region(...head), `${x},${y}`).not.toBe(empty.region(...head));
      expect(full.region(...legs), `${x},${y}`).toBe(empty.region(...legs));
    }
  });

  it('of your side as many as there are: whoever isn\'t yours is basic infantry in the colours of the side', () => {
    const s = scene(WALL, 2);
    expect(s.who({}, { men: 1 })).toEqual(['2:shieldwall idle 3', '']);
    expect(s.who({}, { men: 2 })).toEqual(['2:shieldwall idle 3', '2:shieldwall idle 1']);
    expect(s.who({ 81: 'rifleman' }, { men: 2 })).toEqual(['2:shieldwall idle 3', '0:rifleman idle 1']);
    expect(s.who({ 81: 'rifleman' }, { men: 1 })).toEqual(['', '0:rifleman idle 1']);
  });

  it('of an enemy\'s you see two, however many there are', () => {
    const s = scene(KEEP, 1);
    expect(s.who({}, { flags: SF.MANNED }).filter(Boolean)).toEqual(['1:shieldwall idle 3', '1:shieldwall idle 1']);
    expect(s.who({}, { flags: 0 }).filter(Boolean)).toEqual([]);
    // At the end nothing is a secret any more.
    expect(s.who({}, { flags: SF.MANNED, men: 1 }).filter(Boolean)).toEqual(['1:shieldwall idle 3']);
  });

  it('a new match starts with nobody', () => {
    const s = scene(WALL, 1);
    expect(s.who({}, { flags: SF.MANNED })[0]).toBe('1:shieldwall idle 3');
    s.f.rc.garrisons.reset();
    s.f.client.info!.players[1].faction = 'plunder';
    expect(s.who({}, { flags: SF.MANNED })).toEqual(['1:deckhand idle 3', '1:deckhand idle 1']);
  });

  it('nobody on one that is being taken down or that is gone', () => {
    const s = scene(WALL);
    s.go({ 81: 'rifleman' });
    expect(s.who({ 81: 'rifleman' }, { state: 'selling', progress: 100 })).toEqual(['', '']);
    s.go({ 81: 'rifleman' });
    s.f.push((v) => (v.structures = v.structures.filter((o) => o.id !== ID)));
    s.layer.track(s.f.rc);
    s.layer.draw(s.f.rc);
    expect(whoAt(s.f, paint(s.layer.ground.container), WALL, 0)).toBe('');
  });

  it('one that is nobody\'s has the colours of whoever holds it, and so do the men on it', () => {
    const s = scene(WALL, -1);
    const { img } = findFrame(lib.sheet(structureSpriteKey(WALL, 0))!, 'idle', 0, 0)!;
    const { anchor } = lib.sheet(structureSpriteKey(WALL, 0))!;
    // A pixel of a banner, at the bottom.
    const q = img.px.lastIndexOf(66);
    const banner = (p: Painted) => p.at(PX - anchor.x + (q % img.w), PX - anchor.y + Math.floor(q / img.w));
    expect(banner(s.go())).toBe(s.f.rc.ramp(-1).indices[2]);
    expect(banner(s.go({}, { flags: SF.MANNED, holder: 1 }))).toBe(s.f.rc.ramp(1).indices[2]);
    expect(s.who({}, { flags: SF.MANNED, holder: 1 })).toEqual(['1:shieldwall idle 3', '1:shieldwall idle 1']);
    // Somebody else has taken it over.
    expect(s.who({}, { men: 1, holder: 2 })).toEqual(['2:shieldwall idle 3', '']);
    // The brackets round it too.
    const { marks } = s.f.rc;
    expect(marks.items.slice(0, marks.n).filter((m) => m.id === ID).at(-1)!.owner).toBe(2);
  });
});

describe('who fires out of a building', () => {
  const two = { 81: 'rifleman', 82: 'rifleman' };

  it('turns to its target, shoots, looks there for a while and turns back', () => {
    const s = scene(WALL);
    s.go(two);
    expect(s.who(two, {}, [s.shot('rifle', 8, 0)])).toEqual(['0:rifleman shoot 0', '0:rifleman idle 1']);
    expect(s.who(two, {}, [], 5)).toEqual(['0:rifleman idle 0', '0:rifleman idle 1']);
    expect(s.who(two, {}, [], 30)).toEqual(['0:rifleman idle 0', '0:rifleman idle 1']);
    expect(s.who(two, {}, [], 30)).toEqual(['0:rifleman idle 3', '0:rifleman idle 1']);
  });

  it('is whoever has such a weapon and hasn\'t fired for longest', () => {
    const s = scene(WALL);
    s.go(two);
    expect(s.who(two, {}, [s.shot('rifle', 0, 8), s.shot('rifle', -8, 0)])).toEqual(['0:rifleman shoot 2', '0:rifleman shoot 4']);
    s.go(two, {}, [], 5);
    s.go(two, {}, [s.shot('rifle', 0, 8)]);
    s.go(two, {}, [], 5);
    expect(s.who(two, {}, [s.shot('rifle', 8, 0)])).toEqual(['0:rifleman idle 2', '0:rifleman shoot 0']);
    const mixed = { 83: 'rifleman', 84: 'rocket_trooper' };
    s.go(mixed);
    expect(s.who(mixed, {}, [s.shot('rocket', 8, 0)])).toEqual(['0:rifleman idle 3', '0:rocket_trooper shoot 0']);
  });

  it('of strangers it looks like whoever carries such a weapon, from then on', () => {
    const s = scene(WALL, 1);
    const manned = { flags: SF.MANNED };
    s.go({}, manned);
    expect(s.who({}, manned, [s.shot('rocket', 0, 8, 1)])).toEqual(['1:rocket_trooper shoot 2', '1:shieldwall idle 1']);
    // The next rocket is the same one's; a carbine the other's.
    expect(s.who({}, manned, [s.shot('rocket', 8, 0, 1), s.shot('carbine', 8, 0, 1)])).toEqual(['1:rocket_trooper shoot 0', '1:shieldwall shoot 0']);
    expect(s.who({}, manned, [], 70)).toEqual(['1:rocket_trooper idle 3', '1:shieldwall idle 1']);
  });

  it('has the flash and the tracer start at its gun, not in the middle of the building', () => {
    const s = scene(KEEP);
    const e = new EffectsLayer();
    s.go({ 81: 'rifleman' });
    s.go({ 81: 'rifleman' }, {}, [s.shot('rifle', -9, 0)]);
    e.draw(s.f.rc, [], 0);
    const box = paint(e.layer.container).box()!;
    const [x, y] = buildingPosts(KEEP)!.at[0];
    // Everything lies between the target, which is level with the middle, and whoever fires.
    expect(box.x1).toBeLessThan(PX + x + 2);
    expect(box.y0).toBeLessThan(PX + y - 2);
    expect(box.y0).toBeGreaterThan(PX + y - 14);
  });

  it('nobody turns round for a shot from somewhere else, or for something that is no shot', () => {
    const s = scene(WALL);
    s.go(two);
    const near = [{ x: sub(PX + 8) }, { y: sub(PX + 8) }].map((o) => ({ ...s.shot('rifle', 8, 0), ...o }) as ViewEvent);
    expect(s.who(two, {}, near)).toEqual(['0:rifleman idle 3', '0:rifleman idle 1']);
    // A bolt that hit the wall and jumps on to the next one.
    const enemy = scene(WALL, 1);
    enemy.go({}, { flags: SF.MANNED });
    expect(enemy.who({}, { flags: SF.MANNED }, [enemy.shot('chain', 8, 0)])).toEqual(['1:shieldwall idle 3', '1:shieldwall idle 1']);
  });

  it('nor for one none of yours can have fired: whoever did has just left', () => {
    const s = scene(WALL);
    s.go({ 81: 'rocket_trooper', 82: 'rifleman' });
    expect(s.who({ 82: 'rifleman' }, {}, [s.shot('rocket', 8, 0)])).toEqual(['', '0:rifleman idle 1']);
    expect(s.f.rc.garrisons.shots.size).toBe(0);
  });
});
