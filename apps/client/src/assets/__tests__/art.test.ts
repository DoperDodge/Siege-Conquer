import '@fallpoint/shared';
import { allUnitDefs } from '@fallpoint/shared/data/registry';
import { PLAYER_RAMPS } from '@fallpoint/shared/data/palette';
import { generateArt, unitSpriteKey } from '@fallpoint/shared/art/index';
import { Sprite } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { ArtLibrary, placeSprite, rampOf } from '../art';

const rifle = allUnitDefs().find((d) => d.id === 'rifleman')!;
const tank = allUnitDefs().find((d) => d.id === 'battle_tank')!;
const lib = new ArtLibrary(generateArt({ only: new Set([rifle.id, tank.id]), structures: false, cameos: false }));

describe('ArtLibrary', () => {
  it('resolves every stored frame and bakes team ramps lazily', () => {
    expect(lib.bakedPages).toBe(0);
    const key = unitSpriteKey(tank.id);
    const s = lib.sheet(key)!;
    expect(s.team).toBe(true);
    const anim = Object.keys(s.anims)[0];
    for (let d = 0; d < s.dirs; d++) expect(lib.frame(key, anim, d, 0, PLAYER_RAMPS[0])).not.toBeNull();
    const pagesAfterRed = lib.bakedPages;
    expect(pagesAfterRed).toBeGreaterThan(0);
    lib.frame(key, anim, 0, 0, PLAYER_RAMPS[1]);
    expect(lib.bakedPages).toBeGreaterThan(pagesAfterRed);
    // Same request → cached object.
    expect(lib.frame(key, anim, 3, 0, PLAYER_RAMPS[0])).toBe(lib.frame(key, anim, 3, 0, PLAYER_RAMPS[0]));
  });

  it('mirrors west-facing frames of symmetric sheets instead of rotating', () => {
    const key = unitSpriteKey(tank.id);
    const s = lib.sheet(key)!;
    if (!s.mirror) return;
    const anim = Object.keys(s.anims)[0];
    const west = lib.frame(key, anim, s.dirs / 2, 0)!;
    const east = lib.frame(key, anim, 0, 0)!;
    expect(west.flip).toBe(true);
    expect(east.flip).toBe(false);
    expect(west.ax).toBe(s.w - s.anchor.x);
  });

  it('places the anchor on whole pixels, flipped or not', () => {
    const key = unitSpriteKey(tank.id);
    const s = lib.sheet(key)!;
    const anim = Object.keys(s.anims)[0];
    const sp = new Sprite();
    for (const d of [0, s.dirs / 2]) {
      const f = lib.frame(key, anim, d, 0)!;
      placeSprite(sp, f, 100.4, 50.6);
      // Left edge of the drawn image is anchor − ax in both cases.
      const left = f.flip ? sp.position.x - f.w : sp.position.x;
      expect(left).toBe(100 - f.ax);
      expect(sp.position.y).toBe(51 - f.ay);
      expect(Number.isInteger(sp.position.x)).toBe(true);
    }
  });

  it('wraps frames, falls back to the first animation and returns null for unknown keys', () => {
    const key = unitSpriteKey(rifle.id);
    const s = lib.sheet(key)!;
    const anim = Object.keys(s.anims)[0];
    expect(lib.frame(key, 'no_such_anim', 0, 0)).toBe(lib.frame(key, anim, 0, 0));
    expect(lib.frame(key, anim, 0, s.anims[anim])).toBe(lib.frame(key, anim, 0, 0));
    expect(lib.frame('u/nope', anim, 0, 0)).toBeNull();
  });

  it('builds font glyph textures and maps owners to ramps', () => {
    const f = lib.font('body');
    expect(f.glyph(65).frame.height).toBe(f.atlas.cellH);
    expect(f.glyph(0x1f600)).toBe(f.glyph(63));
    expect(rampOf(undefined).name).toBe('Neutral');
    expect(rampOf(13)).toBe(PLAYER_RAMPS[1]);
  });
});
