// STUB renderer (written by the client-core module so the match loop runs end to end).
// The renderer module replaces these internals (native-resolution render target, chunked tile
// layer, sprites, dithered fog shader... §21.7) but MUST keep the factory signature:
//   createRenderer(app: Application, client: GameClient): Renderer   (see game/contracts.ts)
// This stub draws flat palette colours: 1 texel per tile scaled ×16, rectangles for entities.
import { ORE_COLOR, PX_PER_TILE, TERRAIN } from '@fallpoint/shared';
import { PLAYER_RAMPS, NEUTRAL_RAMP, paletteRGB } from '@fallpoint/shared/data/palette';
import { FOG_EXPLORED, FOG_SHROUD, PLACE_BLOCKED, PLACE_NO_GRID, UF } from '@fallpoint/shared/net/index';
import { Container, Graphics, Sprite, Texture, type Application } from 'pixi.js';
import type { GameClient } from '../game/client';
import type { Renderer } from '../game/contracts';
import { effectiveScale } from '../game/layout';

function rampColor(client: GameClient, owner: number, shade = 2): number {
  const p = owner >= 0 ? client.player(owner) : undefined;
  const ramp = p ? PLAYER_RAMPS[p.color % PLAYER_RAMPS.length] : NEUTRAL_RAMP;
  return paletteRGB(ramp.indices[shade]);
}

export function createRenderer(app: Application, client: GameClient): Renderer {
  const st = client.state;
  const world = new Container();
  app.stage.addChild(world);
  const terrainCanvas = document.createElement('canvas');
  const fogCanvas = document.createElement('canvas');
  let terrainTex: Texture | null = null;
  let fogTex: Texture | null = null;
  const terrainSprite = new Sprite();
  const fogSprite = new Sprite();
  const structs = new Graphics();
  const units = new Graphics();
  const overlay = new Graphics();
  world.addChild(terrainSprite, structs, units, fogSprite, overlay);
  let terrainVersion = -1;
  let fogVersion = -1;
  let screenW = app.renderer.width;
  let screenH = app.renderer.height;
  const p = { x: 0, y: 0 };

  const paintTerrain = () => {
    const info = client.info!;
    terrainCanvas.width = info.mapW;
    terrainCanvas.height = info.mapH;
    const ctx = terrainCanvas.getContext('2d')!;
    const img = ctx.createImageData(info.mapW, info.mapH);
    for (let i = 0; i < info.terrain.length; i++) {
      const ore = info.ore[i];
      const rgb = ore && info.oreAmount[i] ? paletteRGB(ORE_COLOR[ore] || 18) : paletteRGB(TERRAIN[info.terrain[i]]?.color ?? 0);
      img.data[i * 4] = rgb >> 16;
      img.data[i * 4 + 1] = (rgb >> 8) & 255;
      img.data[i * 4 + 2] = rgb & 255;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    if (!terrainTex) {
      terrainTex = Texture.from(terrainCanvas);
      terrainSprite.texture = terrainTex;
    } else terrainTex.source.update();
    terrainSprite.scale.set(PX_PER_TILE);
  };

  const paintFog = () => {
    const info = client.info!;
    const fog = client.fog!;
    // 2 texels per tile so fogged tiles get an on/off checker (no alpha gradients, §19.1 rule 8).
    fogCanvas.width = info.mapW * 2;
    fogCanvas.height = info.mapH * 2;
    const ctx = fogCanvas.getContext('2d')!;
    const img = ctx.createImageData(fogCanvas.width, fogCanvas.height);
    const W2 = fogCanvas.width;
    for (let y = 0; y < fogCanvas.height; y++) {
      for (let x = 0; x < W2; x++) {
        const f = fog[(y >> 1) * info.mapW + (x >> 1)];
        const a = f === FOG_SHROUD ? 255 : f === FOG_EXPLORED && ((x + y) & 1) === 0 ? 255 : 0;
        img.data[(y * W2 + x) * 4 + 3] = a; // black (rgb 0) is fine for a stub; real fog uses the palette LUT
        img.data[(y * W2 + x) * 4] = 0x2e;
        img.data[(y * W2 + x) * 4 + 1] = 0x22;
        img.data[(y * W2 + x) * 4 + 2] = 0x2f;
      }
    }
    ctx.putImageData(img, 0, 0);
    if (!fogTex) {
      fogTex = Texture.from(fogCanvas);
      fogSprite.texture = fogTex;
    } else fogTex.source.update();
    fogSprite.scale.set(PX_PER_TILE / 2);
  };

  const scale = () => effectiveScale(st.camera.zoom, st.hudScale);

  const r: Renderer = {
    update(now) {
      if (!client.ready) return;
      if (client.terrainVersion !== terrainVersion) {
        terrainVersion = client.terrainVersion;
        client.takeDirtyTiles();
        paintTerrain();
      }
      if (client.fogVersion !== fogVersion && client.fog) {
        fogVersion = client.fogVersion;
        paintFog();
      }
      const s = scale();
      world.scale.set(s);
      world.position.set(Math.round(screenW / 2 - st.camera.x * s), Math.round(screenH / 2 - st.camera.y * s));
      const v = client.view!;
      structs.clear();
      for (const sv of v.structures) {
        const c = rampColor(client, sv.owner, sv.state === 'plan' ? 0 : 2);
        structs.rect(sv.tx * 16 + 1, sv.ty * 16 + 1, sv.w * 16 - 2, sv.h * 16 - 2).fill(c);
        if (st.selection.has(sv.id)) structs.rect(sv.tx * 16, sv.ty * 16, sv.w * 16, sv.h * 16).stroke({ width: 1, color: 0xffffff, alignment: 1 });
      }
      for (const g of v.ghosts) structs.rect(g.tx * 16 + 2, g.ty * 16 + 2, g.w * 16 - 4, g.h * 16 - 4).fill(rampColor(client, g.owner, 0));
      units.clear();
      if (st.bench > 0) {
        const t = now / 1000;
        for (let i = 0; i < st.bench; i++) {
          const x = Math.round(st.camera.x + Math.cos(i * 1.7 + t * (0.2 + (i % 7) * 0.05)) * (40 + (i % 50) * 6));
          const y = Math.round(st.camera.y + Math.sin(i * 2.3 + t * (0.2 + (i % 5) * 0.05)) * (30 + (i % 40) * 5));
          units.rect(x - 3, y - 3, 6, 6).fill(paletteRGB(PLAYER_RAMPS[i % 12].indices[2]));
        }
      }
      for (const u of v.units) {
        if (u.flags & UF.INSIDE) continue;
        if (!client.interpolatedPos(u.id, now, p)) continue;
        const size = u.flags & UF.COMMANDER ? 10 : u.flags & UF.AIR ? 8 : 6;
        const h = size >> 1;
        units.rect(p.x - h, p.y - h, size, size).fill(rampColor(client, u.owner, u.flags & UF.COMMANDER ? 3 : 2));
        if (st.selection.has(u.id)) units.rect(p.x - h - 1, p.y - h - 1, size + 2, size + 2).stroke({ width: 1, color: 0xffffff, alignment: 1 });
      }
      for (const pr of v.projectiles) {
        if (client.interpolatedProjectilePos(pr.id, now, p)) units.rect(p.x, p.y, 1, 1).fill(0xfbff86);
      }
      overlay.clear();
      const pl = st.placement;
      const previews = pl ? (pl.linePreview.length ? pl.linePreview : pl.preview ? [pl.preview] : []) : [];
      for (const pv of previews) {
        for (let y = 0; y < pv.h; y++) {
          for (let x = 0; x < pv.w; x++) {
            const t = pv.tiles[y * pv.w + x];
            const c = t === PLACE_BLOCKED ? 0xe83b3b : t === PLACE_NO_GRID ? 0xf9c22b : 0xffffff;
            overlay.rect((pv.tx + x) * 16 + 1, (pv.ty + y) * 16 + 1, 14, 14).stroke({ width: 1, color: c, alignment: 1 });
          }
        }
      }
      for (const g of pl?.ghosts ?? []) overlay.rect(g.tx * 16, g.ty * 16, 16, 16).stroke({ width: 1, color: 0x8ff8e2, alignment: 1 });
      for (const m of st.markers) overlay.rect(Math.round(m.x) - 2, Math.round(m.y) - 2, 4, 4).stroke({ width: 1, color: m.kind === 'attack' ? 0xe83b3b : 0x1ebc73, alignment: 1 });
    },
    resize(w, h) {
      screenW = w;
      screenH = h;
    },
    screenToWorld(sx, sy) {
      const s = scale();
      return { x: st.camera.x + (sx - screenW / 2) / s, y: st.camera.y + (sy - screenH / 2) / s };
    },
    worldToScreen(wx, wy) {
      const s = scale();
      return { x: Math.round((wx - st.camera.x) * s + screenW / 2), y: Math.round((wy - st.camera.y) * s + screenH / 2) };
    },
    nativeSize() {
      const s = scale();
      return { w: Math.ceil(screenW / s), h: Math.ceil(screenH / s), scale: s };
    },
    destroy() {
      world.destroy({ children: true });
      terrainTex?.destroy(true);
      fogTex?.destroy(true);
    },
  };
  return r;
}
