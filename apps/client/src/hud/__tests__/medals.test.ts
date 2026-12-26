// A medal on screen (D-CLIENT-44) in the real HUD, on every layout: its picture beside its name and what it was for, in
// the banners' place, on the narrowest phone too.
import { MEDALS, MEDAL_IDS, type MedalId } from '@fallpoint/shared/data/medals';
import { describe, expect, it } from 'vitest';
import { hudScaleFor } from '../../game/layout';
import type { Layout } from '../../game/settings';
import { MEDAL_H, MEDAL_W } from '../../render/medals';
import { overlaps, staticRects, type PhoneLayout } from '../layout';
import { textWidth } from '../text';
import { setup, view } from './helpers';

type Fx = ReturnType<typeof setup>;

const SCREENS: [string, Layout, number, number, number][] = [
  ['desktop', 'desktop', 1280, 720, 1],
  ['tablet', 'tablet', 2732, 2048, 2],
  ['phone landscape', 'phone', 2532, 1170, 3],
  ['phone landscape, in the browser', 'phone', 2250, 987, 3],
  ['phone portrait', 'phone', 1170, 2532, 3],
  ['small phone portrait, in the browser', 'phone', 1125, 1887, 3],
  ['tablet upright', 'tablet', 1640, 2212, 2],
  ['small tablet upright', 'tablet', 1488, 2118, 2],
];

function open(layout: Layout, w: number, h: number, dpr: number): Fx {
  return setup(layout, w, h, dpr, hudScaleFor(layout, w, h, dpr));
}

/** Game controller's part: this medal's turn starts now. */
function award(f: Fx, id: MedalId, player = 0): void {
  f.state.medals = [{ player, id, since: f.now() }];
  f.frame();
}

function shown(f: Fx) {
  const b = f.hud['common']!.banner;
  const { picture, title, sub, plate } = b as unknown as Record<'picture' | 'title' | 'sub' | 'plate', { visible: boolean; x: number; y: number; texture: object; text: string }>;
  return {
    box: b.box && { ...b.box },
    picture: { visible: picture.visible, x: picture.x, y: picture.y, texture: picture.texture },
    title: title.text,
    sub: sub.visible ? sub.text : '',
    titleAt: { x: title.x, y: title.y },
    subX: sub.x,
    plate: plate.visible,
  };
}

describe('a medal on screen', () => {
  for (const [name, layout, w, h, dpr] of SCREENS) {
    it(`${name}: picture, name and reason side by side, all of it in view`, () => {
      const f = open(layout, w, h, dpr);
      const l = f.hud.layout as PhoneLayout;
      for (const id of MEDAL_IDS) {
        award(f, id);
        f.frame(1000); // it has come to rest
        const s = shown(f);
        expect([s.title, s.sub]).toEqual([MEDALS[id].name.toUpperCase(), MEDALS[id].why.toUpperCase()]);
        const box = s.box!;
        const { clearArea: clear } = l;
        expect(box.x >= clear.x && box.x + box.w <= clear.x + clear.w && box.y >= clear.y, `${id} ${JSON.stringify(box)}`).toBe(true);
        for (const r of staticRects(l)) expect(overlaps(box, r)).toBe(false);
        expect(Math.abs(box.x + box.w / 2 - l.banner.cx)).toBeLessThanOrEqual(1);
        expect([s.picture.visible, s.picture.x, s.picture.y]).toEqual([true, box.x, box.y]);
        expect(box.h).toBe(MEDAL_H);
        // Both lines start beside it and end inside the box.
        expect(s.titleAt).toEqual({ x: s.subX, y: box.y });
        expect(s.subX).toBeGreaterThan(box.x + MEDAL_W);
        expect(s.subX + Math.max(textWidth(s.title, 'header'), textWidth(s.sub))).toBe(box.x + box.w);
      }
    });
  }

  it('of somebody you watch: whose it is instead of what for', () => {
    const f = open('desktop', 1280, 720, 1);
    const v = view(3);
    v.you = { ...v.you, pid: 1, alive: false, spectate: { placement: 2, behind: 0, until: 0, options: [{ player: 1, behind: 0 }] } } as never;
    f.t.views.emit(v);
    award(f, 'ace', 1);
    expect([shown(f).title, shown(f).sub]).toEqual(['ACE', 'FOE']);
  });

  it('makes way for a banner, without leaving its picture or its place behind', () => {
    const f = open('desktop', 1280, 720, 1);
    award(f, 'massacre');
    f.state.banners.push({ text: 'Weapons free', time: f.now(), until: f.now() + 1000 });
    f.state.medals[0].since = -1;
    f.frame();
    const s = shown(f);
    expect([s.title, s.sub, s.picture.visible]).toEqual(['WEAPONS FREE', '', false]);
    expect(s.box!.w).toBe(textWidth('WEAPONS FREE', 'header'));
    expect(s.titleAt.x).toBe(s.box!.x + (s.box!.w >> 1));
    f.advance(1000);
    award(f, 'massacre');
    expect([shown(f).title, shown(f).picture.visible]).toEqual(['MASSACRE', true]);
    f.state.medals = [];
    f.frame();
    expect(shown(f).box).toBeNull();
    expect(f.hud['common']!.banner.view.visible).toBe(false);
  });

  it('phones: keeps off an open card, without its reason where that needs the room', () => {
    let brief = 0;
    for (const [name, layout, w, h, dpr] of SCREENS) {
      if (layout !== 'phone') continue;
      const f = open(layout, w, h, dpr);
      f.client.intents.emit({ t: 'Select', id: 50 });
      f.frame();
      const card = f.hud.phone!.card!;
      for (const id of MEDAL_IDS) {
        // The Core has no card to open just then.
        if (id === 'back_from_the_dead') continue;
        award(f, id);
        f.frame(1000);
        const s = shown(f);
        const box = s.box!;
        expect([overlaps(box, card), s.plate], `${name} ${id}`).toEqual([false, false]);
        expect([s.picture.x, s.picture.y]).toEqual([box.x, box.y]);
        expect(s.titleAt.x + textWidth(s.title, 'header')).toBeLessThanOrEqual(box.x + box.w);
        if (s.sub) continue;
        // Its name alone sits beside the middle of the picture.
        brief++;
        expect(s.titleAt.y).toBe(box.y + 5);
        expect(box.w).toBe(s.titleAt.x - box.x + textWidth(s.title, 'header'));
      }
      f.client.intents.emit({ t: 'Select', id: null });
      award(f, 'ace');
      expect(shown(f).sub).toBe(MEDALS.ace.why.toUpperCase());
    }
    expect(brief).toBeGreaterThan(0);
  });

  it('drops in and glints once, and does neither with Reduce flashing on', () => {
    const f = open('desktop', 1280, 720, 1);
    const watch = () => {
      award(f, 'conqueror');
      const y = new Set<number>();
      const looks: object[] = [];
      for (let t = 0; t < 1500; t += 16) {
        const p = shown(f).picture;
        y.add(p.y - shown(f).box!.y);
        if (looks[looks.length - 1] !== p.texture) looks.push(p.texture);
        f.frame();
      }
      return { y: [...y], looks };
    };
    const lively = watch();
    expect(lively.y[0]).toBeLessThan(0);
    expect(lively.y[lively.y.length - 1]).toBe(0);
    expect(lively.y).toEqual([...lively.y].sort((a, b) => a - b));
    expect(lively.looks.length).toBeGreaterThan(5);
    expect(lively.looks[lively.looks.length - 1]).toBe(lively.looks[0]);
    f.state.settings = { ...f.state.settings, reduceFlashing: true };
    const calm = watch();
    expect(calm.y).toEqual([0]);
    expect(calm.looks).toHaveLength(1);
  });
});
