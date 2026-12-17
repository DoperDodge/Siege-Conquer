// STUB HUD (written by the client-core module so the match loop runs end to end).
// The HUD module replaces these internals (C&C sidebar, phone build panel, top bar, selection panel,
// §18) but MUST keep the factory signature:
//   createHud(app: Application, client: GameClient): Hud   (see game/contracts.ts)
// This stub shows one line of bitmap text (§19.1 rule 11) at hudScale: cash, supply, phase, fps.
import { FONT_5x7, forEachTextPixel, measureText } from '@fallpoint/shared/art/font';
import { Sprite, Texture, type Application } from 'pixi.js';
import type { GameClient } from '../game/client';
import type { Hud } from '../game/contracts';

export function createHud(app: Application, client: GameClient): Hud {
  const st = client.state;
  const canvas = document.createElement('canvas');
  const sprite = new Sprite();
  app.stage.addChild(sprite);
  let tex: Texture | null = null;
  let lastText = '';
  let lastUpdate = 0;

  const draw = (text: string) => {
    const m = measureText(text, FONT_5x7);
    canvas.width = m.w + 4;
    canvas.height = FONT_5x7.lineH + 2;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#2e222f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#c7dcd0';
    forEachTextPixel(text, 2, 1, FONT_5x7, (x, y) => ctx.fillRect(x, y, 1, 1));
    if (!tex) {
      tex = Texture.from(canvas);
      sprite.texture = tex;
    } else {
      tex.source.resize(canvas.width, canvas.height);
      tex.source.update();
    }
  };

  const fmtClock = (sec: number) => `${sec < 0 ? '-' : ''}${Math.floor(Math.abs(sec) / 60)}:${String(Math.abs(sec) % 60).padStart(2, '0')}`;

  return {
    update(now) {
      sprite.scale.set(st.hudScale);
      sprite.position.set(st.hudScale * 2, st.hudScale * 2);
      if (now - lastUpdate < 200) return;
      lastUpdate = now;
      const v = client.view;
      if (!v) return;
      const y = v.you;
      const text = `${fmtClock(v.matchSec)} ${v.phase.toUpperCase()}  $${Math.floor(y.cash / 1000)}  CU ${Math.floor(y.materials.copper / 1000)}  SUP ${y.supply.used}/${y.supply.cap}${st.paused ? '  PAUSED' : ''}${st.speed > 1 ? `  ${st.speed}X` : ''}  ${st.perf.fps} FPS`;
      if (text !== lastText) {
        lastText = text;
        draw(text);
      }
    },
    resize() {},
    hitTest(sx, sy) {
      return sx >= sprite.x && sy >= sprite.y && sx < sprite.x + sprite.width && sy < sprite.y + sprite.height;
    },
    destroy() {
      sprite.destroy();
      tex?.destroy(true);
    },
  };
}
