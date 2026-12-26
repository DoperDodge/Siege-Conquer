// The end of the match in the HUD (§3.3, D-CLIENT-35): the pixel-art title, the gold coins, and the overlay taking the
// place of the normal HUD.
import { FONT_7x9, countOpaque, countWhere, measureLine } from '@fallpoint/shared/art/index';
import { P, PLAYER_RAMPS } from '@fallpoint/shared/data/palette';
import type { ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import type { Container, Sprite } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { FINALE, resultsAt } from '../../game/finale';
import { COINS_AT_MS, COINS_STOP_MS, GOLD_SHADES, TITLE_DROP_MS, TITLE_MAX_SCALE, coinAt, coinCount, rampShades, titleImage, titleScale, titleY } from '../finale';
import { finaleLayout, hudCanvas, type FinaleLayout } from '../layout';
import type { PixelText } from '../text';
import { COIN_FRAMES } from '../textures';
import { setup } from './helpers';

/** HUD canvases of the devices we check: PC, iPad, iPhone 13 both ways, a small Android both ways. */
const CANVASES = [
  [640, 360],
  [682, 512],
  [450, 205],
  [234, 398],
  [533, 240],
  [240, 533],
] as const;

describe('title', () => {
  it('uses the biggest whole scale that fits, at most 3', () => {
    expect(titleScale('VICTORY', 640)).toBe(TITLE_MAX_SCALE);
    expect(titleScale('VICTORY', 222)).toBe(3); // iPhone 13, portrait
    expect(titleScale('ABCDEFGHIJKLMNOP WINS', 628)).toBe(3);
    expect(titleScale('ABCDEFGHIJKLMNOP WINS', 438)).toBe(2);
    expect(titleScale('ABCDEFGHIJKLMNOP WINS', 222)).toBe(1);
    for (const [W] of CANVASES) {
      for (const text of ['VICTORY', 'ADA WINS', 'ABCDEFGHIJKLMNOP WINS']) expect(titleImage(text, titleScale(text, W - 12), GOLD_SHADES).w).toBeLessThanOrEqual(W - 12);
    }
  });

  it('is shaded letters on a side, all inside an ink outline', () => {
    const img = titleImage('VICTORY', 3, GOLD_SHADES);
    expect([img.w, img.h]).toEqual([measureLine('VICTORY', FONT_7x9) * 3 + 2, 9 * 3 + 3 + 2]);
    for (const c of [P.white, P.paleYellow, P.yellow, P.amber, P.rust, P.ink]) expect(countWhere(img, (q) => q === c)).toBeGreaterThan(20);
    // Nothing but ink next to nothing: every edge is outlined.
    for (let y = 0; y < img.h; y++) {
      for (let x = 0; x < img.w; x++) {
        const c = img.px[y * img.w + x];
        if (c === 255 || c === P.ink) continue;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx;
          const ny = y + dy;
          expect(nx >= 0 && ny >= 0 && nx < img.w && ny < img.h && img.px[ny * img.w + nx] !== 255).toBe(true);
        }
      }
    }
  });

  it('takes any player’s colours, at any scale', () => {
    for (const r of PLAYER_RAMPS) {
      for (const k of [1, 2, 3]) {
        const img = titleImage('ADA WINS', k, rampShades(r.indices));
        expect(countOpaque(img)).toBeGreaterThan(200);
        expect(countWhere(img, (c) => c === r.indices[2])).toBeGreaterThan(10);
      }
    }
  });

  it('drops in from above, a little past its place, and stays there', () => {
    expect(titleY(0, 80, 32)).toBe(-32);
    let max = -32;
    for (let t = 0; t <= TITLE_DROP_MS; t += 10) max = Math.max(max, titleY(t, 80, 32));
    expect(max).toBeGreaterThan(80);
    expect(max).toBeLessThan(100);
    expect(titleY(TITLE_DROP_MS, 80, 32)).toBe(80);
    expect(titleY(1e6, 80, 32)).toBe(80);
  });
});

describe('gold coins', () => {
  const pos = { x: 0, y: 0, frame: 0 };
  const flying = (t: number, W: number, H: number) => {
    let n = 0;
    for (let i = 0; i < coinCount(W, H); i++) if (coinAt(i, t, W, H, pos)) n++;
    return n;
  };

  it('stay on whole pixels, in reach of the screen, and spin through every frame', () => {
    for (const [W, H] of CANVASES) {
      const frames = new Set<number>();
      for (let t = 0; t < COINS_STOP_MS + 5000; t += 50) {
        for (let i = 0; i < coinCount(W, H); i++) {
          const p = coinAt(i, t, W, H, pos);
          if (!p) continue;
          expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
          expect(p.x).toBeGreaterThanOrEqual(-8);
          expect(p.x).toBeLessThanOrEqual(W + 8);
          expect(p.y).toBeGreaterThanOrEqual(-0.12 * H - 8);
          frames.add(p.frame);
        }
      }
      expect([...frames].sort()).toEqual(Array.from({ length: COIN_FRAMES }, (_, k) => k));
    }
  });

  it('burst first, rain on behind the results, then stop', () => {
    for (const [W, H] of CANVASES) {
      expect(flying(COINS_AT_MS - 1, W, H)).toBe(0);
      expect(flying(COINS_AT_MS + 600, W, H)).toBeGreaterThan(5);
      const n = coinCount(W, H);
      for (let t = resultsAt({ blast: { x: 0, y: 0 } }); t < COINS_STOP_MS - 1000; t += 500) expect(flying(t, W, H)).toBeGreaterThan(n * 0.6);
      expect(flying(COINS_STOP_MS + 4100, W, H)).toBe(0);
    }
  });
});

describe('layout', () => {
  it('keeps the feeds between the bars and off each other', () => {
    for (const [W, H] of CANVASES) {
      const l = finaleLayout(hudCanvas(W, H, 1), false);
      expect(l.titleY).toBeGreaterThan(l.barH);
      const feedTop = l.feed.y;
      const feedBottom = l.feed.y + l.feed.maxLines * 9;
      expect(feedBottom).toBeLessThanOrEqual(H - l.barH);
      const chatBottom = l.chat.y + 7;
      expect(chatBottom).toBeLessThanOrEqual(H - l.barH);
      // Side by side on wide canvases, stacked on narrow ones.
      const beside = l.chat.x + l.chat.w! < W - 6 - 160;
      expect(beside || chatBottom < feedTop).toBe(true);
    }
  });
});

describe('the overlay', () => {
  const end = (winner: number) => (v: ViewSnapshot) => {
    v.phase = 'ended';
    v.winnerTeam = winner;
    v.events = [{ t: 'eliminated', player: 1 - winner, by: winner, placement: 2 } as ViewEvent];
    v.you = { ...v.you, placement: winner === 0 ? 1 : 2 };
  };
  function finish(layout: 'desktop' | 'tablet' | 'phone', w: number, h: number, scale: number, winner: number) {
    const s = setup(layout, w, h, 1, scale);
    const v = { ...s.client.view!, tick: 3, events: [] } as ViewSnapshot;
    end(winner)(v);
    s.t.views.emit(v);
    // The controller is what starts the finale: here only the HUD is under test.
    s.state.finale = { t0: s.now(), stage: 'cut', won: winner === 0, winner, blast: null };
    s.frame(0);
    return s;
  }
  /** The overlay's parts, in draw order. */
  const parts = (s: ReturnType<typeof setup>) => {
    const [bars, coins, title, sub, subSmall, hint] = s.hud.finale!.view.children as Container[];
    return { bars, title: title as Sprite, sub: sub as PixelText, subSmall: subSmall as PixelText, hint: hint as PixelText, coins: coins.children.filter((c) => c.visible) as Sprite[] };
  };
  const coins = (s: ReturnType<typeof setup>) => parts(s).coins;

  it('replaces the whole HUD on every device, with nothing left to press', () => {
    for (const [layout, w, h, scale] of [['desktop', 1920, 1080, 3], ['tablet', 2048, 1536, 3], ['phone', 1170, 1992, 5], ['phone', 2250, 1026, 5]] as const) {
      const s = finish(layout, w, h, scale, 0);
      expect(s.hud.layout!.kind).toBe('finale');
      expect(s.hud.finale).not.toBeNull();
      expect([s.hud.phone, s.hud.orbit]).toEqual([null, null]);
      expect(s.hud.regions.any(5, 5)).toBe(false);
      for (let x = 0; x < w; x += 97) for (let y = 0; y < h; y += 89) expect(s.hud.hitTest(x, y)).toBe(false);
      s.hud.destroy();
    }
  });

  it('drops the title between the bars, then clears the view for the results and for looking around', () => {
    const s = finish('desktop', 1920, 1080, 3, 0);
    const l = s.hud.layout as FinaleLayout;
    const { bars, title, sub, hint } = parts(s);
    for (let t = 0; t < FINALE.titleAt + 2000; t += 50) s.frame(50);
    expect(title.visible && bars.visible).toBe(true);
    expect(title.y).toBeGreaterThan(l.barH);
    expect(title.y + title.texture.height).toBeLessThan(l.canvas.H / 2);
    expect(Math.abs(title.x + title.texture.width / 2 - l.canvas.W / 2)).toBeLessThanOrEqual(1);
    expect(sub.text).toBe('LAST CORE STANDING');
    expect(coins(s).length).toBeGreaterThan(5);
    expect([hint.visible, hint.text]).toEqual([true, 'PRESS ANY KEY']);
    for (const stage of ['results', 'look'] as const) {
      s.state.finale!.stage = stage;
      s.frame(50);
      expect([title.visible, sub.visible, bars.visible, hint.visible]).toEqual([false, false, false, false]);
      // The coins fall on behind the results.
      expect(coins(s).length).toBeGreaterThan(5);
    }
    s.hud.destroy();
  });

  it('covers the strips beside a notch with its bars and coins, and keeps the text off them (D-CLIENT-37)', () => {
    const s = finish('phone', 2532, 1026, 5, 0);
    s.state.screen = { ...s.state.screen, safe: { l: 141, t: 0, r: 141, b: 39 } };
    s.frame(2000);
    const l = s.hud.layout as FinaleLayout;
    expect([l.canvas.W, l.canvas.H]).toEqual([450, 197]);
    const { bars, title } = parts(s);
    const b = bars.getLocalBounds();
    expect([b.x, b.y, b.width, b.height]).toEqual([l.canvas.full.x, l.canvas.full.y, l.canvas.full.w, l.canvas.full.h]);
    expect(title.x).toBeGreaterThanOrEqual(0);
    expect(title.x + title.texture.width).toBeLessThanOrEqual(l.canvas.W);
    let left = false;
    let right = false;
    for (let t = 0; t < 4000; t += 50) {
      s.frame(50);
      for (const c of coins(s)) {
        left ||= c.x < 0;
        right ||= c.x > l.canvas.W;
      }
    }
    expect([left, right]).toEqual([true, true]);
    s.hud.destroy();
  });

  it('throws no coins for the losers', () => {
    const s = finish('desktop', 1920, 1080, 3, 1);
    for (let t = 0; t < 4000; t += 100) {
      s.frame(100);
      expect(coins(s).length).toBe(0);
    }
    s.hud.destroy();
  });

  it('survives a resize in the middle of it', () => {
    const s = finish('phone', 1170, 1992, 5, 1);
    s.frame(2000);
    s.state.screen = { ...s.state.screen, w: 2250, h: 1026 };
    s.frame(16);
    expect(s.hud.layout!.canvas.W).toBe(450);
    const { title } = parts(s);
    expect(Math.abs(title.x + title.texture.width / 2 - 225)).toBeLessThanOrEqual(1);
    s.hud.destroy();
  });
});
