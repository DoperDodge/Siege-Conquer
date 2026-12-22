// Black bars across the top and the bottom of the screen with a dithered row on their inner edge: the landing (§4.4) and
// the last explosion (§3.3) play between them. They slide in from the edges of the screen, which on a phone lie outside
// the HUD's canvas (under the notch and the home indicator).
import { P, paletteRGB } from '@fallpoint/shared/data/palette';
import { Container, Graphics, Sprite } from 'pixi.js';
import type { HudCanvas } from './layout';
import { ditherTexture } from './textures';

/** The bars' inner edges (HUD px) when they are `h` of `barH` px in: the first row of the view, and the first after it. */
export function letterboxEdges(c: HudCanvas, h: number, barH: number): { top: number; bottom: number } {
  const { full } = c;
  const left = 1 - h / Math.max(1, barH);
  return { top: h + Math.round(full.y * left), bottom: c.H - h + Math.round((full.y + full.h - c.H) * left) };
}

export class Letterbox {
  readonly view = new Container();
  private readonly bars = new Graphics();
  private readonly edgeTop = new Sprite();
  private readonly edgeBottom = new Sprite();
  private key = '';

  constructor() {
    for (const c of [this.view, this.bars, this.edgeTop, this.edgeBottom]) c.eventMode = 'none';
    this.view.addChild(this.bars, this.edgeTop, this.edgeBottom);
    this.view.visible = false;
  }

  /** Show the bars `h` of `barH` HUD px in; 0 hides them. */
  set(canvas: HudCanvas, h: number, barH: number): void {
    this.view.visible = h > 0;
    if (h <= 0) return;
    const { full } = canvas;
    const { top, bottom } = letterboxEdges(canvas, h, barH);
    const key = `${full.x},${full.y},${full.w},${full.h},${top},${bottom}`;
    if (key === this.key) return;
    this.key = key;
    const ink = paletteRGB(P.ink);
    this.bars.clear();
    this.bars.rect(full.x, full.y, full.w, top - full.y).fill(ink);
    this.bars.rect(full.x, bottom, full.w, full.y + full.h - bottom).fill(ink);
    this.edgeTop.texture = this.edgeBottom.texture = ditherTexture(full.w, 1, P.ink);
    this.edgeTop.position.set(full.x, top);
    this.edgeBottom.position.set(full.x, bottom - 1);
  }
}
