// HUD integration in node (no rendering): createHud on a fake Application/canvas + a GameClient fed
// synthetic snapshots (helpers.ts). Checks the contract (hitTest true over panels, false over the game view, layout
// switches), and that pointer gestures on HUD buttons emit the right intents.
import '@fallpoint/shared';
import { CAMEO_NAME } from '@fallpoint/shared/art/index';
import { rampById } from '@fallpoint/shared/data/palette';
import { structureDef } from '@fallpoint/shared';
import { SF, STATUS_BITS, UF, type PrivateState, type StructureView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import type { GameClient } from '../../game/client';
import { hudScaleFor, screenHudScale } from '../../game/layout';
import { fitWords, pickPlan } from '../actions';
import { CameoCell, buildableTooltip, type CameoGrid } from '../cameos';
import { emptyCameo, type CameoModel } from '../model';
import { INK } from '../panel';
import { fitSegments, flowSegments, textWidth } from '../text';
import { STATUS_CHIPS } from '../textures';
import { HudImpl } from '../index';
import { CAMEO_W, TABS, overlaps, relicMenu, type DesktopLayout, type OrbitLayout, type PhoneLayout, type Rect } from '../layout';
import { PX, region, setup, struct, texts, unit, view } from './helpers';

describe('HUD contract', () => {
  it('builds the desktop HUD on the stage at the integer hudScale', () => {
    const { hud, app } = setup();
    expect(app.stage.children).toContain(hud.root);
    expect(hud.root.scale.x).toBe(2);
    expect(hud.layout!.kind).toBe('desktop');
    expect(hud.regions.size).toBeGreaterThan(40);
  });

  it('hitTest is true over panels / buttons and false over the game view', () => {
    const { hud, phys } = setup();
    const l = hud.layout as DesktopLayout;
    const sb = phys(l.sidebar.rect);
    expect(hud.hitTest(sb.x, sb.y)).toBe(true);
    const menu = phys(l.controls.menu);
    expect(hud.hitTest(menu.x, menu.y)).toBe(true);
    const g1 = phys(l.groups[0]);
    expect(hud.hitTest(g1.x, g1.y)).toBe(true);
    expect(hud.hitTest(640, 360)).toBe(false); // middle of the game view
    // Nothing selected: the selection panel is hidden, so its area is game view.
    const sel = phys(l.selection);
    expect(hud.hitTest(sel.x, sel.y)).toBe(false);
  });

  it('shows the selection panel (and blocks the pointer there) once something is selected', () => {
    const { hud, client, frame, phys } = setup();
    client.intents.emit({ t: 'Select', id: 50 });
    frame();
    const l = hud.layout as DesktopLayout;
    const sel = phys(l.selection);
    expect(hud.hitTest(sel.x, sel.y)).toBe(true);
  });

  it('rebuilds for the phone layout and back without leaking regions or listeners', () => {
    const { hud, state, frame, canvas, phys } = setup();
    const desktopRegions = hud.regions.size;
    const listeners = canvas.listenerCount;
    state.layout = 'phone';
    frame();
    expect(hud.layout!.kind).toBe('phone');
    expect(hud.phone).not.toBeNull();
    const l = hud.layout as PhoneLayout;
    const bp = phys(l.buildPanel);
    expect(hud.hitTest(bp.x, bp.y)).toBe(true);
    expect(hud.hitTest(640, 200)).toBe(false);
    state.layout = 'desktop';
    frame();
    expect(hud.regions.size).toBe(desktopRegions);
    expect(canvas.listenerCount).toBe(listeners);
  });

  it('a notch moves everything in, live; popups and side panels still cover the strips (D-CLIENT-37)', () => {
    const s = setup('phone', 2532, 1026, 3, 5);
    const { hud, state, frame, client, canvas } = s;
    const before = hud.layout as PhoneLayout;
    // The phone was turned round: the same size, only the strips are new.
    state.screen = { ...state.screen, safe: { l: 141, t: 0, r: 141, b: 39 } };
    state.hudScale = screenHudScale('phone', state.screen);
    expect(state.hudScale).toBe(5);
    frame();
    const l = hud.layout as PhoneLayout;
    expect([before.canvas.W, l.canvas.W, l.canvas.H]).toEqual([506, 450, 197]);
    expect([hud.root.position.x, hud.root.position.y]).toEqual([141, 0]);
    // The build panel's place moved with it; the strips show the world and are free to press.
    const panel = s.phys(l.buildPanel);
    expect(hud.hitTest(panel.x, panel.y)).toBe(true);
    for (const [x, y] of [[70, 500], [2460, 800], [1200, 1015]]) expect(hud.hitTest(x, y)).toBe(false);
    s.history.length = 0;
    s.click(l.menu);
    expect(s.history).toEqual([{ t: 'Menu' }]);
    client.intents.emit({ t: 'Menu', open: false });
    // The full map is a modal popup: a press on a strip closes it too.
    s.click(l.minimap);
    expect(hud.hitTest(70, 500)).toBe(true);
    canvas.fire('pointerdown', 70 / 3, 500 / 3);
    canvas.fire('pointerup', 70 / 3, 500 / 3);
    frame();
    expect(hud.hitTest(70, 500)).toBe(false);
    hud.destroy();

    const t = setup('tablet', 2732, 2048, 2, 4);
    t.state.screen = { ...t.state.screen, safe: { l: 0, t: 48, r: 0, b: 26 } };
    t.frame();
    const side = (t.hud.layout as DesktopLayout).sidebar.rect;
    const x = t.phys(side).x;
    for (const y of [2, 1000, 2046]) expect(t.hud.hitTest(x, y)).toBe(true);
    expect(t.hud.hitTest(1000, 2)).toBe(false);
    t.hud.destroy();
  });

  it('destroy removes the root and the canvas listeners', () => {
    const { hud, app, canvas } = setup();
    hud.destroy();
    expect(app.stage.children).not.toContain(hud.root);
    expect(canvas.listenerCount).toBe(0);
  });
});

describe('HUD interactions → intents', () => {
  it('structure cameo press starts placement; unit cameo tap queues; Shift queues 5', () => {
    const { hud, state, history, click, frame } = setup();
    const l = hud.layout as DesktopLayout;
    const g = l.sidebar.grid;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }); // CMD tab, first cameo = barracks
    expect(history.some((i) => i.t === 'Build' && i.id === 'barracks')).toBe(true);
    expect(state.placement?.defId).toBe('barracks');
    expect(state.mode).toBe('place');
    // Disabled cameo: no Build.
    history.length = 0;
    click({ x: g.x + g.cellW + g.gap, y: g.y, w: g.cellW, h: g.cellH });
    expect(history.filter((i) => i.t === 'Build')).toHaveLength(0);
    // INF tab → rifleman.
    click(l.sidebar.tabs[4]);
    expect(state.sidebar.tab).toBe('INF');
    frame();
    history.length = 0;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH });
    expect(history).toContainEqual({ t: 'Build', id: 'rifleman', count: 1 });
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { shiftKey: true });
    expect(history).toContainEqual({ t: 'Build', id: 'rifleman', count: 5 });
    // Right click cancels one.
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { button: 2 });
    expect(history).toContainEqual({ t: 'Build', id: 'rifleman', cancel: true });
  });

  it('tabs, sidebar buttons, clock controls and the radar emit their intents', () => {
    const { hud, state, history, click } = setup();
    const l = hud.layout as DesktopLayout;
    click(l.sidebar.tabs[2]);
    expect(history).toContainEqual({ t: 'SidebarTab', tab: 'PWR' });
    click(l.sidebar.buttons[1]);
    expect(state.mode).toBe('sell');
    click(l.sidebar.buttons[2]);
    expect(history).toContainEqual({ t: 'ToggleOverlay', overlay: 'grid' });
    click(l.controls.speeds[2]);
    expect(history).toContainEqual({ t: 'Speed', speed: 4 });
    click(l.controls.pause);
    expect(history).toContainEqual({ t: 'Pause' });
    click(l.controls.menu);
    expect(history).toContainEqual({ t: 'Menu' });
    history.length = 0;
    click(l.sidebar.radar);
    const pan = history.find((i) => i.t === 'PanTo');
    expect(pan).toBeDefined();
  });

  it('tablet: a structure cameo dragged onto the map is left to the input module (D-CLIENT-22)', () => {
    const { hud, history, canvas, at, state } = setup('tablet', 1366, 1024, 1);
    const l = hud.layout as DesktopLayout;
    expect(l.kind).toBe('tablet');
    const g = l.sidebar.grid;
    const p = at({ x: g.x, y: g.y, w: g.cellW, h: g.cellH });
    canvas.fire('pointerdown', p.x, p.y, { pointerType: 'touch' });
    expect(state.placement?.defId).toBe('barracks');
    canvas.fire('pointermove', p.x - 60, p.y, { pointerType: 'touch' });
    canvas.fire('pointermove', 400, 500, { pointerType: 'touch' });
    canvas.fire('pointerup', 400, 500, { pointerType: 'touch' });
    // The HUD neither places nor cancels: input's CameoDrag places at the lifted ghost (input/__tests__/frame.test.ts).
    expect(history.some((i) => i.t === 'PlacePlan')).toBe(false);
    expect(state.placement?.defId).toBe('barracks');
  });

  it('control groups: tap recalls, double-tap centres, long-press assigns', () => {
    const { hud, history, canvas, at, frame, advance } = setup();
    const l = hud.layout as DesktopLayout;
    const p = at(l.groups[2]);
    canvas.fire('pointerdown', p.x, p.y);
    canvas.fire('pointerup', p.x, p.y);
    expect(history).toContainEqual({ t: 'ControlGroup', index: 3, op: 'recall' });
    canvas.fire('pointerdown', p.x, p.y);
    canvas.fire('pointerup', p.x, p.y);
    expect(history).toContainEqual({ t: 'ControlGroup', index: 3, op: 'center' });
    // Long-press: held past Settings.longPressMs (the HUD polls each frame).
    advance(1000);
    canvas.fire('pointerdown', p.x, p.y, { pointerType: 'touch' });
    advance(400);
    frame(0);
    expect(history).toContainEqual({ t: 'ControlGroup', index: 3, op: 'assign' });
    canvas.fire('pointerup', p.x, p.y, { pointerType: 'touch' });
  });

  it('a disabled cameo is dithered but its name stays readable, in grey, as under the clock wipe, in white', () => {
    const { hud } = setup();
    const cells = hud['desktop']!.sidebar.grid['cells'];
    const names = cells.slice(0, 2).map((c) => ({ dim: c['dim'].visible, name: c['name'].visible, strip: c['nameBg'].visible, text: c['name'].text }));
    expect(names).toEqual([
      { dim: false, name: false, strip: false, text: 'Barracks' },
      { dim: true, name: true, strip: true, text: 'Refinery' },
    ]);
    // Over the cameo's own strip, in the same place as the baked name.
    const [bg, name] = [cells[1]['nameBg'], cells[1]['name']];
    expect([bg.x, bg.y, bg.width, bg.height]).toEqual([CAMEO_NAME.x, CAMEO_NAME.y, CAMEO_NAME.w, CAMEO_NAME.h]);
    expect(name.textW).toBeLessThanOrEqual(CAMEO_W - 4);
    expect([name.x, name.y]).toEqual([CAMEO_W >> 1, CAMEO_NAME.y + 1]);
    // While it is being made the clock wipe covers the cameo: the name shows over it, in white.
    const cell = new CameoCell();
    cell.setDef('rifleman', 'Rifleman', rampById(0));
    const m = emptyCameo();
    const look = (o: Partial<CameoModel>) => {
      cell.apply({ ...m, ...o }, false, false);
      return { shown: cell['name'].visible, color: cell['name']['color'] };
    };
    expect(look({}).shown).toBe(false);
    expect(look({ producing: true, progress: 400 })).toEqual({ shown: true, color: INK.white });
    expect(look({ disabled: true })).toEqual({ shown: true, color: INK.off });
    expect(look({ producing: true, progress: 400, disabled: true })).toEqual({ shown: true, color: INK.off });
  });

  it('touch long-press on a disabled cameo opens the info card; any press dismisses it', () => {
    const { hud, state, canvas, at, frame, advance } = setup();
    const l = hud.layout as DesktopLayout;
    const g = l.sidebar.grid;
    const p = at({ x: g.x + g.cellW + g.gap, y: g.y, w: g.cellW, h: g.cellH }); // refinery (disabled)
    canvas.fire('pointerdown', p.x, p.y, { pointerType: 'touch' });
    advance(400);
    frame(0);
    canvas.fire('pointerup', p.x, p.y, { pointerType: 'touch' });
    expect(state.infoCard?.defId).toBe('refinery');
    frame();
    canvas.fire('pointerdown', 300, 300, { pointerType: 'touch' });
    expect(state.infoCard).toBeNull();
  });

  it('phone: tap a cameo then OK; clusters emit their intents', () => {
    const { hud, state, history, click, frame, phys } = setup('phone', 2556, 1179, 3);
    const l = hud.layout as PhoneLayout;
    expect(l.kind).toBe('phone');
    const g = l.grid;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { pointerType: 'touch' });
    expect(state.placement).toMatchObject({ defId: 'barracks', confirm: true });
    click(l.clusters.rot, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'Rotate', dir: 1 });
    click(l.clusters.diag, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'ToggleDiagonal' });
    click(l.clusters.pause, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'QueuePause', cat: 'plans', paused: true });
    click(l.clusters.x, { pointerType: 'touch' });
    expect(history).toContainEqual({ t: 'CancelPlans' });
    expect(state.placement).toBeNull();
    click(l.clusters.units, { pointerType: 'touch' });
    expect(state.mode).toBe('command');
    frame();
    // Command mode shows the compact command card.
    const card = phys(l.command);
    expect(hud.hitTest(card.x, card.y)).toBe(true);
    click(l.clusters.brk, { pointerType: 'touch' });
    expect(state.mode).toBe('sell');
  });

  it('phone: minimap opens the full map (modal), tapping it jumps and closes', () => {
    const { hud, history, click, frame, phys } = setup('phone', 2556, 1179, 3);
    const l = hud.layout as PhoneLayout;
    click(l.minimap, { pointerType: 'touch' });
    frame();
    // The modal scrim blocks the whole screen while the full map is open.
    expect(hud.hitTest(10, 600)).toBe(true);
    history.length = 0;
    click(l.fullMap, { pointerType: 'touch' });
    expect(history.some((i) => i.t === 'PanTo')).toBe(true);
    frame();
    const mid = phys({ x: 300, y: 150, w: 0, h: 0 });
    expect(hud.hitTest(mid.x, mid.y)).toBe(false);
  });
});

describe('the scoreboard', () => {
  it('says how much of the map is yours (§13.1)', () => {
    const s = setup('desktop', 1920, 1080, 1, 3);
    s.state.overlays.scoreboard = true;
    const control = (tiles: number, n: number) => {
      const v = view(n);
      v.you.buildable = new Uint8Array(64 * 64).fill(1, 0, tiles);
      v.you.buildableVersion = n;
      s.t.views.emit(v);
      s.advance(600);
      s.frame();
      return texts(s).find((t) => t.text.includes('MAP CONTROL'));
    };
    expect(control(0, 10)!.text).toContain('MAP CONTROL 0%');
    expect(control(200, 11)!.text).toContain('MAP CONTROL 4.8%');
    const { text, r } = control(1000, 12)!;
    expect(text).toContain('MAP CONTROL 24%');
    // It all fits on the panel.
    const box = region(s, 'scoreboard');
    expect(r.x).toBeGreaterThanOrEqual(box.x + 5);
    expect(r.x + r.w).toBeLessThanOrEqual(box.x + box.w - 5);
    expect(r.y + r.h).toBeLessThanOrEqual(box.y + box.h - 3);
    s.hud.destroy();
  });
});

describe('phone: the whole map on screen (§18.6, D-CLIENT-46)', () => {
  const TOUCH = { pointerType: 'touch' };
  const GONE = ['build-panel', ...TABS.map((t) => `cat-${t}`), 'phone-cameos', 'scroll-up', 'scroll-down', 'minimap', 'category-tabs'];
  /** An iPhone 13 mini in Safari. */
  const SHAPES: [string, number, number][] = [
    ['lying down', 2250, 987],
    ['upright', 1125, 1887],
  ];

  function open(w: number, h: number) {
    const f = setup('phone', w, h, 3, hudScaleFor('phone', w, h, 3));
    /** The parts that take a touch now. */
    const shown = () => f.hud.regions['list'].filter((r) => r.active).map((r) => r.name).sort();
    const drawn = () => {
      const p = f.hud.phone!;
      return [p['minimap'].view, p['panel'].view, p['tabsBg'].view, p['tabsJoin'], p.grid.view, p['infoBg'], p['info']].map((v) => v.visible);
    };
    const map = (on: boolean) => {
      f.client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on });
      f.ctl.update(f.now(), 16); // where the map is on screen
      f.frame();
      return f.hud.layout as PhoneLayout;
    };
    return { ...f, shown, drawn, map };
  }

  for (const [name, w, h] of SHAPES) {
    it(`${name}: the build panel and the minimap make way for it, and a button leads back`, () => {
      const f = open(w, h);
      const usual = f.shown();
      const seen = f.drawn();
      // (Upright the tabs go on above the panel and have a panel of their own there.)
      expect(GONE.filter((n) => !usual.includes(n))).toEqual(name === 'upright' ? [] : ['category-tabs']);
      const l = f.map(true);
      expect(l.map).toBe(true);
      expect(f.shown()).toEqual([...usual.filter((n) => !GONE.includes(n)), 'map-close'].sort());
      expect(f.drawn()).toEqual(seen.map(() => false));
      // Nothing takes a touch on the map.
      const a = l.clearArea;
      for (let y = a.y; y < a.y + a.h; y += 5) for (let x = a.x; x < a.x + a.w; x += 5) expect(f.hud.regions.any(x, y), `${x},${y}`).toBe(false);
      f.click(l.close!, TOUCH);
      expect(f.history).toContainEqual({ t: 'ToggleOverlay', overlay: 'tactical', on: false });
      expect(f.state.camera.zoom).toBeGreaterThan(0);
      expect((f.hud.layout as PhoneLayout).map).toBe(false);
      expect([f.shown(), f.drawn()]).toEqual([usual, seen]);
    });

    it(`${name}: the count of the units you command leaves the map free, and is over their card in the match`, () => {
      const f = open(w, h);
      const count = () => {
        const t = f.hud.phone!['cardCount'];
        return { text: t.text.replace('\n', ' '), x: t['align'] === 'right' ? t.x - t.textW : t.x, y: t.y, w: t.textW, h: t.textH };
      };
      for (const leftHanded of [false, true]) {
        f.state.settings = { ...f.state.settings, leftHanded };
        for (const [id, says] of [[2, '1 UNIT'], [null, 'COMMAND MODE']] as const) {
          f.client.intents.emit({ t: 'Select', id });
          if (!id) f.client.intents.emit({ t: 'SetMode', mode: 'command' });
          const l = f.map(true);
          const c = count();
          expect(c.text).toBe(says);
          expect([overlaps(c, l.clearArea), overlaps(c, l.command)], `${leftHanded} ${says}`).toEqual([false, false]);
          const m = f.map(false);
          const o = count();
          expect([o.text, o.h, o.y + o.h <= m.command.y, o.x >= m.command.x, o.x + o.w <= m.command.x + m.command.w]).toEqual([says, 7, true, true, true]);
          f.client.intents.emit({ t: 'SetMode', mode: 'normal' });
        }
      }
    });

    it(`${name}: the buttons and cards work from their places beside it`, () => {
      const f = open(w, h);
      const l = f.map(true);
      f.click(l.clusters.units, TOUCH);
      expect(f.state.mode).toBe('command');
      const card = f.hud.phone!['cardRect']!;
      expect([card.x, card.y]).toEqual([l.command.x, l.command.y]);
      f.click(l.clusters.units, TOUCH);
      f.client.intents.emit({ t: 'Select', id: 50 });
      f.frame();
      const s = f.hud.phone!.card!;
      const c = l.cardArea;
      expect([s.x >= c.x, s.y >= c.y, s.x + s.w <= c.x + c.w, s.y + s.h]).toEqual([true, true, true, l.cardAnchor.y + l.cardAnchor.h]);
      f.client.intents.emit({ t: 'Select', id: null });
      // Aiming: the card, and no tabs before, while or after.
      f.client.view!.you.relics = ['orbital_strike'];
      f.client.intents.emit({ t: 'Relic', slot: 0 });
      f.frame();
      expect(f.state.mode).toBe('aim');
      expect(f.shown().filter((n) => GONE.includes(n))).toEqual([]);
      f.client.intents.emit({ t: 'Cancel' });
      f.frame();
      expect(f.shown().filter((n) => GONE.includes(n))).toEqual([]);
    });
  }

  let tick = 2;
  /** Your Core at `core` and Barracks at the other places: the selected Core's card, and the ids of the buildings it hides. */
  function baseCard(f: ReturnType<typeof open>, core: [number, number], ...others: [number, number][]) {
    const v = view(++tick);
    v.structures = [struct(50, 0, 'core', ...core, 4, 4), ...others.map(([x, y], i) => struct(60 + i, 0, 'barracks', x, y, 2, 3))];
    f.t.views.emit(v);
    if (!f.state.selection.size) f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    const card = f.hud.phone!.card!;
    const { ox, oy, scale } = f.hud.layout!.canvas;
    const { x, y, k } = f.state.camera.map!;
    const seen = (s: StructureView): Rect => ({ x: (x + s.tx * k - ox) / scale, y: (y + s.ty * k - oy) / scale, w: (s.w * k) / scale, h: (s.h * k) / scale });
    return { card, hides: v.structures.filter((s) => overlaps(card, seen(s))).map((s) => s.id) };
  }
  const deselect = (f: ReturnType<typeof open>) => f.client.intents.emit({ t: 'Select', id: null });

  for (const [name, w, h] of SHAPES) {
    it(`${name}: a building’s card leaves the building in sight, then as many of your others as it can`, () => {
      const f = open(w, h);
      const { cardArea: a } = f.map(true);
      const base: [number, number][] = [[20, 61], [24, 61], [40, 61]];
      // At the bottom, like everywhere, while it hides nothing there.
      const usual = baseCard(f, [30, 30]);
      expect([usual.card.y + usual.card.h, usual.hides]).toEqual([a.y + a.h, []]);
      deselect(f);
      const low = baseCard(f, [30, 60]);
      expect([low.card.y, low.hides]).toEqual([a.y, []]);
      deselect(f);
      const beside = baseCard(f, [30, 30], ...base);
      expect([beside.card.y, beside.hides]).toEqual([a.y, []]);
      deselect(f);
      const far = baseCard(f, [30, 1], ...base);
      expect([far.card.y + far.card.h, far.hides]).toEqual([a.y + a.h, [60, 61, 62]]);
    });

    it(`${name}: it stays where it opened while the building is selected; at the usual zoom it is always at the bottom`, () => {
      const f = open(w, h);
      const usual = f.hud.layout as PhoneLayout;
      const { cardArea: a } = f.map(true);
      expect(baseCard(f, [30, 30]).card.y).toBeGreaterThan(a.y);
      expect(baseCard(f, [30, 30], [20, 61]).card.y).toBeGreaterThan(a.y);
      deselect(f);
      expect(baseCard(f, [30, 30], [20, 61]).card.y).toBe(a.y);
      expect(baseCard(f, [30, 30]).card.y).toBe(a.y);
      f.map(false);
      expect(f.hud.phone!.card!.y + f.hud.phone!.card!.h).toBe(usual.command.y + usual.command.h);
    });

    it(`${name}: with it at the top, the strip, the alerts and the lines start under it`, () => {
      const f = open(w, h);
      const l = f.map(true);
      const { card } = baseCard(f, [30, 60]);
      const at = () => ['alerts', 'chat', 'feed', 'status'].map((k) => (f.hud['common'] as unknown as Record<string, { anchor: { y: number } }>)[k].anchor.y);
      f.frame();
      expect(Math.min(...at())).toBeGreaterThan(card.y + card.h);
      deselect(f);
      f.frame();
      f.frame();
      expect(at()).toEqual([l.alerts.y, l.chat.y, l.feed.y, l.status.y]);
    });

    it(`${name}: the full map has a button that opens it`, () => {
      const f = open(w, h);
      const l = f.hud.layout as PhoneLayout;
      expect(f.shown()).not.toContain('full-map-open');
      f.click(l.minimap, TOUCH);
      expect(f.shown()).toContain('full-map-open');
      expect(f.hud.ctx.buttons.find((b) => b.region.name === 'full-map-open')!['label']!.text).toBe('TACTICAL');
      f.click(l.fullOpen, TOUCH);
      expect(f.state.camera.zoom).toBe(0);
      expect((f.hud.layout as PhoneLayout).map).toBe(true);
      expect(f.shown().filter((n) => /scrim|full-map/.test(n))).toEqual([]);
    });
  }

  it('closes the full map, which it is now; the relic menu stays open', () => {
    const f = open(2250, 987);
    const l = f.hud.layout as PhoneLayout;
    f.click(l.minimap, TOUCH);
    expect(f.shown()).toEqual(expect.arrayContaining(['scrim', 'full-map', 'full-map-close']));
    f.map(true);
    expect(f.shown().filter((n) => /scrim|full-map/.test(n))).toEqual([]);
    f.map(false);
    expect(f.shown().filter((n) => /scrim|full-map/.test(n))).toEqual([]);
    f.click(l.relic, TOUCH);
    const m = f.map(true);
    expect(f.shown()).toContain('relic-menu');
    expect(f.hud.phone!['relicBg'].region).toMatchObject(relicMenu(m, 2).rect);
  });

  it('a PC and an iPad keep their HUD as it is', () => {
    for (const [layout, w, h] of [['desktop', 1920, 1080], ['tablet', 2360, 1640]] as const) {
      const f = setup(layout, w, h, layout === 'tablet' ? 2 : 1);
      const l = f.hud.layout;
      f.client.intents.emit({ t: 'ToggleOverlay', overlay: 'tactical', on: true });
      f.frame();
      expect(f.state.camera.zoom).toBe(0);
      expect(f.hud.layout).toBe(l);
    }
  });
});

describe('Orbital View HUD (§4.1, §4.4)', () => {
  function dropView(tick: number, phase: 'drop' | 'landing', drop: Record<string, unknown>): ViewSnapshot {
    const v = view(tick);
    return { ...v, phase, units: [], structures: [], you: { ...v.you, coreId: 0, commanderId: 0, drop: { endTick: 600, pick: null, locked: false, pins: [], land: null, ...drop } } } as unknown as ViewSnapshot;
  }

  for (const [layout, w, h] of [['desktop', 1280, 720], ['phone', 844, 390], ['phone', 390, 844]] as const) {
    it(`${layout} ${w}×${h}: drop panel, RANDOM SPOT / LOCK IN, landing letterbox, then the match HUD again`, () => {
      const { hud, t, frame, click, history, phys, canvas } = setup(layout, w, h);
      const before = hud.layout!.kind;
      const regions = hud.regions.size;
      const listeners = canvas.listenerCount;
      t.views.emit(dropView(3, 'drop', {}));
      frame();
      expect(hud.layout!.kind).toBe('orbit');
      expect(hud.orbit).not.toBeNull();
      const l = hud.layout as OrbitLayout;
      expect(l.side).toBe(w > h);
      expect(l.touch).toBe(layout !== 'desktop');
      const p = phys(l.panel);
      expect(hud.hitTest(p.x, p.y)).toBe(true);
      const m = phys(l.map);
      expect(hud.hitTest(m.x, m.y)).toBe(false); // the map is the renderer's: clicks go to the input module
      // LOCK IN needs a pick first.
      click(l.lock);
      expect(history.filter((i) => i.t === 'DropLock')).toHaveLength(0);
      click(l.random);
      expect(history.filter((i) => i.t === 'DropRandom')).toHaveLength(1);
      t.views.emit(dropView(4, 'drop', { pick: { x: 20, y: 20 } }));
      frame();
      click(l.lock);
      expect(history.filter((i) => i.t === 'DropLock')).toHaveLength(1);
      // Locked: both buttons stop answering.
      t.views.emit(dropView(5, 'drop', { pick: { x: 20, y: 20 }, locked: true }));
      frame();
      click(l.lock);
      click(l.random);
      expect(history.filter((i) => i.t === 'DropLock' || i.t === 'DropRandom')).toHaveLength(2);
      // Landing: the panel goes, nothing on screen takes the pointer but the clock controls.
      t.views.emit(dropView(6, 'landing', { endTick: 680, pick: { x: 20, y: 20 }, locked: true, land: { tx: 18, ty: 18, rerouted: true, startTick: 600, impactTick: 650 } }));
      frame();
      expect(hud.layout!.kind).toBe('orbit');
      expect(hud.hitTest(p.x, p.y)).toBe(false);
      // Touchdown: the match HUD comes back, with no leaked regions or listeners.
      t.views.emit(view(7));
      frame();
      expect(hud.layout!.kind).toBe(before);
      expect(hud.orbit).toBeNull();
      expect(hud.regions.size).toBe(regions);
      expect(canvas.listenerCount).toBe(listeners);
    });
  }
});

describe('aim strip and player picker (D-CLIENT-29)', () => {
  const button = (hud: HudImpl, name: string) => {
    const b = hud.ctx.buttons.find((x) => x.region.name === name);
    if (!b) throw new Error(`no button ${name}`);
    return b;
  };
  const relics = (client: GameClient, ids: string[], pings: PrivateState['pings'] = []) => {
    const you = client.view!.you;
    you.relics = ids;
    you.pings = pings;
  };

  it('desktop: a relic button starts aiming, the strip shows it over the view, its ✗ cancels', () => {
    const { client, state, hud, click, frame, phys } = setup('desktop');
    relics(client, ['orbital_strike']);
    frame();
    const l = hud.layout as DesktopLayout;
    click(l.relics[0]);
    expect(state.mode).toBe('aim');
    frame();
    const x = button(hud, 'aim-cancel');
    expect(x.visible).toBe(true);
    expect(button(hud, 'aim-use').visible).toBe(false); // the mouse clicks the map instead
    // The strip sits above the commander / relic buttons, inside its layout rect, and takes the pointer.
    expect(x.rect.x).toBeGreaterThanOrEqual(l.aim.x);
    expect(x.rect.y + x.rect.h).toBeLessThanOrEqual(l.aim.y + l.aim.h);
    expect(l.aim.y + l.aim.h).toBeLessThanOrEqual(l.cmdr[0].y);
    const strip = phys({ x: l.aim.x + 4, y: l.aim.y + l.aim.h - 4, w: 0, h: 0 });
    expect(hud.hitTest(strip.x, strip.y)).toBe(true);
    click(x.rect);
    expect(state.mode).toBe('normal');
    expect(state.aim).toBeNull();
    frame();
    expect(x.visible).toBe(false);
    expect(hud.hitTest(strip.x, strip.y)).toBe(false);
  });

  it('iPad upright: the strip has room for its text over the control groups, and the chat stands on it (D-CLIENT-50)', () => {
    const { client, state, hud, click, frame } = setup('tablet', 1640, 2212, 2, 3);
    relics(client, ['orbital_strike']);
    frame();
    const l = hud.layout as DesktopLayout;
    const common = hud['common']!;
    const chatY = () => (common.chat as unknown as { anchor: { y: number } }).anchor.y;
    expect(chatY()).toBe(l.chat.y);
    click(l.relics[0], { pointerType: 'touch' });
    frame();
    const strip = { ...common.aim.rect! };
    expect(strip.y + strip.h).toBeLessThan(l.groups[0].y);
    expect(chatY() + 7).toBeLessThan(strip.y);
    const [x, use] = [button(hud, 'aim-cancel'), button(hud, 'aim-use')];
    expect(use.rect.x - (x.rect.x + x.rect.w)).toBeGreaterThanOrEqual(24 * 6);
    click(x.rect, { pointerType: 'touch' });
    frame();
    expect([state.mode, common.aim.rect, chatY()]).toEqual(['normal', null, l.chat.y]);
  });

  it('phone: RELIC → slot aims at the view centre; the card covers the build panel; USE fires', () => {
    const { t, client, state, hud, click, frame } = setup('phone', 2556, 1179, 3);
    relics(client, ['orbital_strike']);
    frame();
    const l = hud.layout as PhoneLayout;
    click(l.relic, { pointerType: 'touch' });
    frame();
    click(button(hud, 'relic-slot-0').rect, { pointerType: 'touch' });
    expect(state.mode).toBe('aim');
    expect(state.aim!.at).toEqual({ x: state.camera.x, y: state.camera.y });
    frame();
    const use = button(hud, 'aim-use');
    const cancel = button(hud, 'aim-cancel');
    expect(use.visible && cancel.visible).toBe(true);
    // Both inside the build panel's place; USE on the thumb's (outer, right) side.
    for (const r of [use.rect, cancel.rect]) {
      expect(r.x).toBeGreaterThanOrEqual(l.buildPanel.x);
      expect(r.x + r.w).toBeLessThanOrEqual(l.buildPanel.x + l.buildPanel.w);
      expect(r.y + r.h).toBeLessThanOrEqual(l.buildPanel.y + l.buildPanel.h);
      expect(r.h).toBeGreaterThanOrEqual(28);
    }
    expect(use.rect.x).toBeGreaterThan(cancel.rect.x);
    // The card takes taps meant for the cameos under it.
    const g = l.grid;
    click({ x: g.x, y: g.y, w: g.cellW, h: g.cellH }, { pointerType: 'touch' });
    expect(state.placement).toBeNull();
    click(use.rect, { pointerType: 'touch' });
    expect(t.sent.filter((c) => c.t === 'relic_use')).toEqual([{ t: 'relic_use', slot: 0, x: Math.round(state.camera.x * PX), y: Math.round(state.camera.y * PX) }]);
    expect(state.mode).toBe('normal');
    frame();
    expect(use.visible).toBe(false);
  });

  it('the Signal Scrambler picker lists pinged enemies; a row fires at that player, ✗ closes it', () => {
    const { t, client, state, hud, click, frame } = setup('desktop');
    relics(client, ['signal_scrambler'], [{ target: 1, x: 0, y: 0, r: 1, tick: 1 }]);
    frame();
    const l = hud.layout as DesktopLayout;
    click(l.relics[0]);
    expect(state.picker).toEqual({ slot: 0, relic: 'signal_scrambler' });
    frame();
    const row = button(hud, 'picker-0');
    expect(row.visible).toBe(true);
    expect(button(hud, 'picker-1').visible).toBe(false);
    click(row.rect);
    expect(t.sent.at(-1)).toEqual({ t: 'relic_use', slot: 0, player: 1 });
    expect(state.picker).toBeNull();
    frame();
    expect(row.visible).toBe(false);
    // With no pings: an empty list and the ✗.
    relics(client, ['signal_scrambler'], []);
    click(l.relics[0]);
    frame();
    expect(button(hud, 'picker-0').visible).toBe(false);
    const x = button(hud, 'picker-close');
    expect(x.visible).toBe(true);
    click(x.rect);
    expect(state.picker).toBeNull();
    expect(state.menuOpen).toBe(false);
  });
});

describe('a line in several colours', () => {
  const line = [{ text: 'HP 900/900', color: 8 }, { text: '  LOW POWER', color: 12 }, { text: '  STALLED', color: 3 }];
  const text = (l: { text: string }[]) => l.map((s) => s.text).join('');

  it('is cut as one line, each piece keeping its colour', () => {
    expect(fitSegments(line, 1000)).toEqual(line);
    const w = textWidth('HP 900/900  LOW POWER');
    const cut = fitSegments(line, w);
    expect(textWidth(text(cut))).toBeLessThanOrEqual(w);
    expect(cut.map((s) => s.color)).toEqual([8, 12]);
    expect(cut[0]).toEqual(line[0]);
    expect(cut[1].text).toMatch(/^ {2}LOW.*\.$/);
  });

  it('or goes on in a second one, with whole pieces', () => {
    expect(flowSegments(line, 1000)).toEqual([line, []]);
    const w = textWidth('HP 900/900  LOW POWER');
    expect(flowSegments(line, w)).toEqual([line.slice(0, 2), [{ text: 'STALLED', color: 3 }]]);
    expect(flowSegments(line, w - 1)).toEqual([line.slice(0, 1), [{ text: 'LOW POWER', color: 12 }, line[2]]]);
    // What is too long by itself is cut where it stands.
    expect(flowSegments(line, 30)[0]).toEqual(fitSegments(line.slice(0, 1), 30));
    expect(flowSegments(line, 30)[1]).toHaveLength(2);
  });
});

describe('structure card text and layout (D-CLIENT-31)', () => {
  it('fitWords cuts at a word, never leaving a number without its unit, a label without its number, or a connecting word', () => {
    expect(fitWords('+30% FIRE RATE, 0.5 WATER/S', 120)).toBe('+30% FIRE RATE.');
    expect(fitWords('+30% FIRE RATE, 0.5 WATER/S', 150)).toBe('+30% FIRE RATE, 0.5 WATER/S');
    expect(fitWords('T2: 12,000 HP, SUPPLY 120, 6 DRONES', 120)).toBe('T2: 12,000 HP.');
    expect(fitWords('T2: 12,000 HP, SUPPLY 120, 6 DRONES', 150)).toBe('T2: 12,000 HP, SUPPLY 120.');
    expect(fitWords('BUILD A PUMP OR WATER EXTRACTOR', 90)).toBe('BUILD A PUMP.');
    expect(fitWords('NOT CRAFTING WHILE SHUT DOWN', 120)).toBe('NOT CRAFTING.');
    expect(fitWords('REVEAL ANY EXPLORED SPOT FOR 8 S', 150)).toBe('REVEAL ANY EXPLORED SPOT.');
    // One word always stays; a single long word is cut mid-word.
    expect(fitWords('NEEDS $800', 40)).toBe('NEEDS.');
    expect(fitWords('SUPERCALIFRAGILISTIC', 60)).toBe('SUPERCALIF.');
    for (const w of [30, 60, 90, 120]) for (const t of ['+30% FIRE RATE, 0.5 WATER/S', 'HIGH GETS SCARCE INPUTS FIRST', 'TARGET: VEHICLES FIRST']) expect(textWidth(fitWords(t, w))).toBeLessThanOrEqual(w);
  });

  it('pickPlan: one column while it fits, two without the title in a short landscape area, never fewer rows than fit', () => {
    const rows = [
      { line: 'COOLANT OFF', brief: '+30% FIRE RATE, 0.5 WATER/S' },
      { line: 'TARGET: MIXED', brief: 'NEXT: STRONGEST' },
      { line: 'SHUT DOWN', brief: 'NOT CRAFTING WHILE SHUT DOWN' },
      { line: 'PRIORITY: MIXED', brief: 'HIGH GETS SCARCE INPUTS FIRST' },
    ];
    const need = Math.max(...rows.flatMap((r) => [textWidth(r.line), textWidth(r.brief)]));
    const title = textWidth('4 STRUCTURES');
    const plan = (w: number, h: number, n = 4) => pickPlan(rows.slice(0, n), need, { x: 0, y: 0, w, h }, n, title);
    // iPhone 13 landscape (360 × 56): all four, as two columns without the title.
    const short = plan(360, 56);
    expect([short.shown, short.mode.cols, short.mode.title, short.h <= 56]).toEqual([4, 2, false, true]);
    // A taller landscape area keeps the title.
    const mid = plan(360, 100);
    expect([mid.shown, mid.mode.cols, mid.mode.title, mid.h <= 100]).toEqual([4, 2, true, true]);
    // Portrait: one column with the brief wrapped.
    const tall = plan(230, 139);
    expect([tall.shown, tall.mode.cols, tall.mode.maxLines, tall.h <= 139]).toEqual([4, 1, 3, true]);
    // Two rows in the short area: one column, no title (as for the Comms Array).
    const two = plan(360, 56, 2);
    expect([two.shown, two.mode.cols, two.mode.title]).toEqual([2, 1, false]);
  });

  it('a setting whose line does not fit drops the name already on its button', () => {
    const rows = [
      { line: 'COOLANT OFF', short: 'OFF', brief: '' },
      { line: 'TARGET: MIXED', short: 'MIXED', brief: '' },
      { line: 'SHUT DOWN', short: 'OFF', brief: '' },
      { line: 'PRIORITY: NORMAL', short: 'NORMAL', brief: '' },
    ];
    const heads = (w: number) => pickPlan(rows, textWidth('PRIORITY: NORMAL'), { x: 0, y: 0, w, h: 60 }, 4, 40).cells.map((c) => c.lines[0]);
    expect(heads(360)).toEqual(rows.map((r) => r.line));
    // Two columns with just the room for the first line in each.
    expect(heads(2 * (68 + textWidth('COOLANT OFF')) + 12)).toEqual(['COOLANT OFF', 'MIXED', 'SHUT DOWN', 'NORMAL']);
    expect(heads(2 * (68 + textWidth('NORMAL')) + 12)).toEqual(['OFF', 'MIXED', 'OFF', 'NORMAL']);
  });
});

describe('selection actions in the HUD (D-CLIENT-30)', () => {
  const button = (hud: HudImpl, name: string) => {
    const b = hud.ctx.buttons.find((x) => x.region.name === name);
    if (!b) throw new Error(`no button ${name}`);
    return b;
  };
  type Fx = ReturnType<typeof setup>;
  /** A fresh snapshot (so the panels rebuild) with `edit` applied. */
  let tick = 10;
  const push = (f: Fx, edit: (v: ViewSnapshot) => void) => {
    const v = view(++tick);
    edit(v);
    f.t.views.emit(v);
    f.frame();
  };
  const SKY = 70;
  /** A Skylifter with two riflemen aboard, and an empty one. */
  const transports = (v: ViewSnapshot) => {
    v.units.push(unit(SKY, 0, 'skylifter', 16, 16), unit(71, 0, 'skylifter', 18, 16));
    for (const id of [72, 73]) v.units.push({ ...unit(id, 0, 'rifleman', 16, 16), flags: UF.OWN | UF.INSIDE, inside: SKY });
  };
  const lab = (v: ViewSnapshot) => v.structures.push(struct(61, 0, 'tech_lab', 30, 4, 3, 3));

  it('desktop: a loaded transport gets UNLOAD (U) after the orders; an empty one shows it disabled', () => {
    const f = setup('desktop');
    push(f, transports);
    f.client.intents.emit({ t: 'Select', id: SKY });
    f.frame();
    const un = button(f.hud, 'order-unload');
    expect(un.visible).toBe(true);
    expect(un.disabled).toBe(false);
    expect(un.rect.x).toBeGreaterThan(button(f.hud, 'order-patrol').rect.x);
    f.click(un.rect);
    expect(f.t.sent.filter((c) => c.t === 'unload')).toEqual([{ t: 'unload', unit: SKY, x: (16 * 16 + 8) * PX, y: (16 * 16 + 8) * PX }]);
    f.client.intents.emit({ t: 'Select', id: 71 });
    f.frame();
    expect(un.visible && un.disabled).toBe(true);
    f.client.intents.emit({ t: 'Select', id: 2 });
    f.frame();
    expect(un.visible).toBe(false);
  });

  it('desktop: the Core offers UPGRADE in place of SELL: requirement, then upgrade, progress and cancel', () => {
    const f = setup('desktop');
    f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    const up = button(f.hud, 'sel-action-0');
    expect(up.visible).toBe(true);
    expect(button(f.hud, 'sel-sell').visible).toBe(false);
    expect(button(f.hud, 'sel-repair').visible).toBe(true);
    expect(up.disabled).toBe(true); // no Tech Lab yet
    f.click(up.rect);
    expect(f.t.sent.filter((c) => c.t === 'upgrade')).toEqual([]);
    push(f, lab);
    expect(up.disabled).toBe(false);
    f.click(up.rect);
    expect(f.t.sent.filter((c) => c.t === 'upgrade')).toEqual([{ t: 'upgrade', upgrade: 'core' }]);
    push(f, (v) => {
      lab(v);
      v.you.coreUpgrade = { toTier: 2, progress: 300 };
    });
    expect(up.disabled).toBe(false);
    f.click(up.rect);
    expect(f.t.sent.filter((c) => c.t === 'upgrade').at(-1)).toEqual({ t: 'upgrade', upgrade: 'core_cancel' });
  });

  it('desktop: a turret toggles Coolant, a drill Water Boost', () => {
    const f = setup('desktop');
    push(f, (v) => v.structures.push(struct(62, 0, 'spark', 30, 10, 1, 1), struct(63, 0, 'mechanical_drill', 32, 10, 2, 2)));
    f.client.intents.emit({ t: 'Select', id: 62 });
    f.frame();
    const a = button(f.hud, 'sel-action-0');
    expect(a.visible && !a.active).toBe(true);
    f.click(a.rect);
    f.client.intents.emit({ t: 'Select', id: 63 });
    f.frame();
    f.click(button(f.hud, 'sel-action-0').rect);
    expect(f.t.sent.filter((c) => c.t === 'config')).toEqual([
      { t: 'config', ids: [62], key: 'coolant', value: true },
      { t: 'config', ids: [63], key: 'waterBoost', value: true },
    ]);
  });

  it('desktop: a crafter gets POWER and PRIORITY, a turret TARGET; the detail line shows each setting (D-CLIENT-31)', () => {
    const f = setup('desktop');
    const base = (v: ViewSnapshot, o: Partial<StructureView> = {}) => v.structures.push(struct(65, 0, 'silicon_smelter', 30, 10, 2, 2, o), struct(62, 0, 'spark', 34, 10, 1, 1));
    push(f, (v) => base(v));
    f.client.intents.emit({ t: 'Select', id: 65 });
    f.frame();
    const [pw, pr] = [0, 1].map((i) => button(f.hud, `sel-action-${i}`));
    expect([button(f.hud, 'sel-repair').visible, button(f.hud, 'sel-sell').visible, pw.visible, pr.visible]).toEqual([true, true, true, true]);
    expect(pw.active).toBe(true);
    // Every label fits its button.
    for (const b of [pw, pr]) expect(b['label']!.textW).toBeLessThanOrEqual(b.rect.w - 4);
    expect(pr['label']!.text).toBe('PRIORITY');
    const detail = f.hud['desktop']!.selection['detail'];
    expect(detail.text).toBe('POWER ON\nPRIORITY: NORMAL');
    f.click(pw.rect);
    f.click(pr.rect);
    expect(f.t.sent.filter((c) => c.t === 'config')).toEqual([
      { t: 'config', ids: [65], key: 'on', value: false },
      { t: 'config', ids: [65], key: 'priority', value: 2 },
    ]);
    // The next snapshot carries the change: the toggle goes off, the line follows.
    push(f, (v) => base(v, { flags: SF.OWN | SF.OFF, priority: 2 }));
    expect(pw.active).toBe(false);
    expect(detail.text).toBe('SHUT DOWN\nPRIORITY: HIGH');
    f.client.intents.emit({ t: 'Select', id: 62 });
    f.frame();
    const tg = button(f.hud, 'sel-action-1');
    expect(tg['label']!.text).toBe('TARGET');
    expect(detail.text).toBe('COOLANT OFF\nTARGET: NEAREST');
    f.click(tg.rect);
    expect(f.t.sent.filter((c) => c.t === 'config').at(-1)).toEqual({ t: 'config', ids: [62], key: 'targeting', value: 'strongest' });
  });

  it('phone: a crafter card has POWER and PRIORITY rows with their state and what a press does', () => {
    for (const [w, h] of [
      [2556, 1179],
      [1179, 2556],
    ]) {
      const f = setup('phone', w, h, 3);
      push(f, (v) => v.structures.push(struct(65, 0, 'silicon_smelter', 30, 10, 2, 2, { priority: 0 })));
      f.client.intents.emit({ t: 'Select', id: 65 });
      f.frame();
      const sc = f.hud.phone!['structCard'];
      const l = f.hud.layout as PhoneLayout;
      const card = sc.rect!;
      expect(card).not.toBeNull();
      expect(card.y + card.h).toBe(l.command.y + l.command.h);
      const rows = [0, 1].map((i) => button(f.hud, `struct-action-${i}`));
      expect(rows.map((b) => b.visible && !b.disabled)).toEqual([true, true]);
      expect(rows[0].active).toBe(true);
      const text = sc['lines'].slice(0, 2).map((t: { text: string }) => t.text.replace(/\n/g, ' '));
      expect(text).toEqual(['POWER ON SHUT DOWN TO FREE ITS POWER', 'PRIORITY: LOW HIGH GETS SCARCE INPUTS FIRST']);
      f.click(rows[1].rect, { pointerType: 'touch' });
      expect(f.t.sent.filter((c) => c.t === 'config')).toEqual([{ t: 'config', ids: [65], key: 'priority', value: 1 }]);
    }
  });

  /** A Capacitor Bank (80) with so much in it, and so many ticks to go until it can discharge again. */
  const bank = (pu: number, wait = 0) => (v: ViewSnapshot) => {
    v.phase = 'live';
    v.structures.push(struct(80, 0, 'capacitor_bank', 30, 10, 3, 3));
    Object.assign(v.you, { charge: { 80: pu }, abilityReady: wait ? { 80: { discharge: v.tick + wait } } : {} });
  };
  const fired = (f: Fx) => f.t.sent.filter((c) => c.t === 'struct_ability');

  it('desktop: a Capacitor Bank shows its charge and gets DISCHARGE (Z), which wipes while it recharges (§15.5)', () => {
    const f = setup('desktop');
    push(f, bank(12_300));
    f.client.intents.emit({ t: 'Select', id: 80 });
    f.frame();
    const sel = f.hud['desktop']!.selection;
    const b = button(f.hud, 'sel-action-0');
    const reads = () => [sel['info'].text.replace(/^HP [\d,/]+ */, ''), sel['detail'].text, b.disabled, b['cooldownStep']];
    expect(b.visible).toBe(true);
    expect([b['label']!.text, b['hot']!.text]).toEqual(['DISCHARGE', 'Z']);
    expect(reads()).toEqual(['12,300 PU', 'DISCHARGE: READY', false, -1]);
    f.click(b.rect);
    expect(fired(f)).toEqual([{ t: 'struct_ability', id: 80 }]);
    push(f, bank(400, 900));
    expect(reads()).toEqual(['400 PU', 'DISCHARGE: READY IN 0:45', false, 8]);
    const over = b.view.children; // the wipe lies under the text
    expect([b['wipe']!, b['label']!, b['hot']!].map((x) => over.indexOf(x)).every((n, i, all) => n >= 0 && (!i || n > all[0]))).toBe(true);
    f.click(b.rect);
    expect(fired(f)).toHaveLength(1);
    push(f, bank(4900));
    expect(reads()).toEqual(['4,900 PU', 'DISCHARGE: NEEDS 5,000 PU', true, -1]);
    const tip = () => b.region.tooltip!()!;
    expect(tip().title).toBe('DISCHARGE (Z)');
    expect(tip().lines!.map((l) => l.text)).toEqual(['DISCHARGE: NEEDS 5,000 PU', structureDef('capacitor_bank').ability!.desc, 'COOLDOWN 60S']);
    // The letter and the wipe go with it: the Core's button has neither.
    push(f, (v) => {
      bank(400, 900)(v);
      lab(v);
    });
    f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    expect([b['label']!.text, b['hot']!.text, b['cooldownStep']]).toEqual(['UPGRADE', '', -1]);
  });

  it('phone: a Capacitor Bank gets a card with DISCHARGE, how much is in it and what it does', () => {
    for (const [w, h] of [
      [2532, 1170],
      [1170, 1992],
    ]) {
      const f = setup('phone', w, h, 3, hudScaleFor('phone', w, h, 3));
      push(f, bank(12_300));
      f.client.intents.emit({ t: 'Select', id: 80 });
      f.frame();
      const sc = f.hud.phone!['structCard'];
      const b = button(f.hud, 'struct-action-0');
      const says = () => sc['lines'][0].text.replace(/\n/g, ' ');
      expect([b.visible, b.disabled, b['label']!.text, b['cooldownStep']]).toEqual([true, false, 'DISCHARGE', -1]);
      expect(says()).toBe('12,300/20,000 PU EMP WITHIN 8 TILES FOR 5 S');
      f.click(b.rect, { pointerType: 'touch' });
      expect(fired(f)).toEqual([{ t: 'struct_ability', id: 80 }]);
      push(f, bank(400, 900));
      expect([says(), b.disabled, b['cooldownStep']]).toEqual(['400/20,000 PU READY IN 0:45', false, 8]);
      f.click(b.rect, { pointerType: 'touch' });
      expect(fired(f)).toHaveLength(1);
      push(f, bank(4900));
      expect([says(), b.disabled, b['cooldownStep']]).toEqual(['4,900/20,000 PU NEEDS 5,000 PU', true, -1]);
      // It keeps up with what comes in.
      push(f, bank(5000));
      push(f, bank(5100));
      expect(says()).toBe('5,100/20,000 PU EMP WITHIN 8 TILES FOR 5 S');
    }
  });

  it('phone: your Core gets a structure card with a big UPGRADE row; a loaded transport gets the card Unload button', () => {
    const f = setup('phone', 2556, 1179, 3);
    push(f, (v) => {
      lab(v);
      transports(v);
    });
    f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    const row = button(f.hud, 'struct-action-0');
    expect(row.visible).toBe(true);
    expect(row.rect.h).toBeGreaterThanOrEqual(24);
    const card = f.hud.phone!['structCard'].rect!;
    const l = f.hud.layout as PhoneLayout;
    expect(card.y + card.h).toBe(l.command.y + l.command.h);
    f.click(row.rect, { pointerType: 'touch' });
    expect(f.t.sent.filter((c) => c.t === 'upgrade')).toEqual([{ t: 'upgrade', upgrade: 'core' }]);
    // A transport: the compact command card grows a sixth button.
    f.client.intents.emit({ t: 'Select', id: SKY });
    f.frame();
    expect(row.visible).toBe(false);
    const un = button(f.hud, 'card-unload');
    expect(un.visible).toBe(true);
    f.click(un.rect, { pointerType: 'touch' });
    expect(f.t.sent.filter((c) => c.t === 'unload')).toEqual([{ t: 'unload', unit: SKY, x: (16 * 16 + 8) * PX, y: (16 * 16 + 8) * PX }]);
    // The card widened for it: Unload is as wide as the other five.
    const others = ['card-army', 'card-amove', 'card-queue', 'card-stop', 'card-hold'].map((n) => button(f.hud, n).rect.w);
    expect(un.rect.w).toBeGreaterThanOrEqual(Math.min(...others) - 1);
    f.client.intents.emit({ t: 'Select', id: 2 });
    f.frame();
    expect(un.visible).toBe(false);
  });

  it('phone: a group with four settings shows all four rows, even in a short landscape area', () => {
    for (const [w, h] of [
      [2532, 1170],
      [2556, 1179],
      [1179, 2556],
    ]) {
      // The game's own phone scale (the big mobile UI): a short card area in landscape.
      const f = setup('phone', w, h, 3, hudScaleFor('phone', w, h, 3));
      push(f, (v) =>
        v.structures.push(
          struct(65, 0, 'silicon_smelter', 30, 10, 2, 2),
          struct(66, 0, 'foundry', 33, 10, 2, 2, { flags: SF.OWN | SF.OFF }),
          struct(62, 0, 'spark', 36, 10, 1, 1),
          struct(67, 0, 'pulse_laser', 38, 10, 2, 2, { targeting: 'air' }),
        ),
      );
      for (const [i, id] of [65, 66, 62, 67].entries()) f.client.intents.emit({ t: 'Select', id, add: i > 0 });
      f.frame();
      const l = f.hud.layout as PhoneLayout;
      const sc = f.hud.phone!['structCard'];
      const card = sc.rect!;
      const within = (o: Rect, r: Rect) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
      expect(within(l.cardArea, card)).toBe(true);
      const rows = [0, 1, 2, 3].map((i) => button(f.hud, `struct-action-${i}`));
      expect(rows.map((b) => b.visible)).toEqual([true, true, true, true]);
      for (const b of rows) {
        expect(within(card, b.rect)).toBe(true);
        expect(b.rect.h).toBeGreaterThanOrEqual(24);
      }
      for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(overlaps(rows[i].rect, rows[j].rect)).toBe(false);
      const text = sc['lines'].slice(0, 4).map((t: { text: string }) => t.text.split('\n')[0]);
      expect(text).toEqual(['COOLANT OFF', 'TARGET: MIXED', 'SHUT DOWN', 'PRIORITY: NORMAL']);
      // A cut brief ends on a whole word.
      for (const t of sc['lines'].slice(0, 4)) for (const line of t.text.split('\n')) expect(line).not.toMatch(/\d\.$/);
    }
  });

  it('phone: a banner keeps off an open structure card: beside it, above it, or over it on a plate', () => {
    // What an iPhone 13 lying down has between its strips: 450 x 197 HUD px.
    const f = setup('phone', 2250, 987, 3, hudScaleFor('phone', 2250, 987, 3));
    const banner = f.hud['common']!.banner;
    const say = (text: string, sub?: string) => {
      f.state.banners.push({ text, sub, time: f.now(), until: f.now() + 3000 });
      f.frame();
    };
    const plate = () => banner['plate'].visible;
    const l = f.hud.layout as PhoneLayout;
    say('Weapons free');
    const usual = { ...banner.box! };
    expect(Math.abs(usual.x + usual.w / 2 - l.banner.cx)).toBeLessThanOrEqual(1);
    expect(plate()).toBe(false);
    // The Core's card opens under it: it steps aside, still within the clear part of the view.
    f.client.intents.emit({ t: 'Select', id: 50 });
    f.frame();
    const card = f.hud.phone!.card!;
    expect(overlaps(usual, card)).toBe(true);
    const beside = { ...banner.box! };
    expect(overlaps(beside, card)).toBe(false);
    expect(beside.x + beside.w).toBeLessThanOrEqual(l.clearArea.x + l.clearArea.w);
    expect(beside.y).toBe(usual.y);
    expect(plate()).toBe(false);
    // Too wide for the room beside the card: above it. Too high for that as well: over it, on a plate.
    say('A very long banner that says a lot');
    expect(banner.box!.y + banner.box!.h).toBeLessThan(card.y);
    expect(banner.box!.y).toBeGreaterThanOrEqual(l.clearArea.y);
    expect(plate()).toBe(false);
    say('A very long banner that says a lot', 'And more');
    expect(overlaps(banner.box!, card)).toBe(true);
    expect(plate()).toBe(true);
    // The card closes: back to the usual place.
    f.client.intents.emit({ t: 'Select', id: null });
    f.frame();
    expect(plate()).toBe(false);
    say('Weapons free');
    expect(banner.box).toEqual(usual);
  });

  it('phone: narrow and upright, the category tabs go on above the build panel, and make way for the aim card', () => {
    // An iPhone 13 mini in Safari: 225 x 377 HUD px.
    const f = setup('phone', 1125, 1887, 3, hudScaleFor('phone', 1125, 1887, 3));
    const l = f.hud.layout as PhoneLayout;
    expect([l.canvas.W, l.canvas.H, l.grid.cols, l.grid.rows]).toEqual([225, 377, 3, 2]);
    const tabs = TABS.map((t) => button(f.hud, `cat-${t}`));
    expect(tabs.every((b) => b.visible && b.rect.h >= 16)).toBe(true);
    expect(tabs[0].rect.y).toBeLessThan(l.buildPanel.y);
    f.click(tabs[1].rect, { pointerType: 'touch' });
    expect(f.state.sidebar.tab).toBe('IND');
    // Between the tabs the column is panel, not map.
    const gap = f.phys({ x: tabs[0].rect.x + 4, y: tabs[0].rect.y + tabs[0].rect.h, w: 0, h: 1 });
    expect(f.hud.hitTest(gap.x, gap.y)).toBe(true);
    f.client.view!.you.relics = ['orbital_strike'];
    f.client.intents.emit({ t: 'Relic', slot: 0 });
    f.frame();
    expect(f.state.mode).toBe('aim');
    expect(tabs.some((b) => b.visible)).toBe(false);
    expect(f.hud.hitTest(gap.x, gap.y)).toBe(false);
    f.client.intents.emit({ t: 'Cancel' });
    f.frame();
    expect(tabs.every((b) => b.visible)).toBe(true);
  });

  it('phone: a two-option card (Comms Array) stays under the top row and shows each cost and line in full', () => {
    for (const [w, h] of [
      [2556, 1179],
      [1179, 2556],
    ]) {
      const f = setup('phone', w, h, 3);
      push(f, (v) => {
        lab(v);
        v.structures.push(struct(64, 0, 'comms_array', 34, 4, 2, 2));
        v.you.cash = 50_000_000;
        v.you.materials.silicon = 500_000;
      });
      f.client.intents.emit({ t: 'Select', id: 64 });
      f.frame();
      const l = f.hud.layout as PhoneLayout;
      const sc = f.hud.phone!['structCard'];
      const card = sc.rect!;
      expect(card).not.toBeNull();
      const within = (o: Rect, r: Rect) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
      expect(within(l.cardArea, card)).toBe(true);
      for (const r of [l.menu, l.relic, l.minimap]) expect(overlaps(card, r)).toBe(false);
      const rows = [0, 1].map((i) => button(f.hud, `struct-action-${i}`));
      expect(rows.map((b) => b.visible && !b.disabled)).toEqual([true, true]);
      for (const b of rows) expect(within(card, b.rect)).toBe(true);
      // Nothing cut short (a cut would end in '.'): each row reads its cost, then its brief (wrapped where narrow).
      const text = sc['lines'].slice(0, 2).map((t: { text: string }) => t.text.replace(/\n/g, ' '));
      expect(text).toEqual(['$1,000 Si30 REVEAL ANY EXPLORED SPOT FOR 8 S', '$800 SEES STEALTH WITHIN 8 TILES']);
    }
  });
});

describe('SPC powers in the HUD (D-CLIENT-32)', () => {
  type Fx = ReturnType<typeof setup>;
  let tick = 100;
  /** A fresh snapshot with `edit` applied. */
  const push = (f: Fx, edit: (v: ViewSnapshot) => void) => {
    const v = view(++tick);
    edit(v);
    f.t.views.emit(v);
    f.frame();
  };
  /** Sweep researched, with a powered Comms Array. */
  const comms = (v: ViewSnapshot) => {
    v.you.upgrades = ['sweep'];
    v.structures.push(struct(64, 0, 'comms_array', 34, 4, 2, 2));
  };
  const cellRect = (g: { x: number; y: number; cols: number; cellW: number; cellH: number; gap: number }, i: number): Rect => ({
    x: g.x + (i % g.cols) * (g.cellW + g.gap),
    y: g.y + Math.floor(i / g.cols) * (g.cellH + g.gap),
    w: g.cellW,
    h: g.cellH,
  });
  /** The text a cameo shows over its wipe (the % or the clock) and its label (ON HOLD / LAUNCH / IN FLIGHT). */
  const shown = (grid: CameoGrid, i: number) => {
    const cell = grid['cells'][i];
    return { pct: cell['pct'].text as string, label: cell['hold'].visible ? (cell['hold'].text as string) : '', dim: cell['dim'].visible as boolean };
  };

  it('desktop: the SPC tab ends with Sweep and Core Relaunch; a click aims Sweep, again stops; blocked and waiting ones do nothing', () => {
    const f = setup('desktop');
    const l = f.hud.layout as DesktopLayout;
    const grid = f.hud['desktop']!.sidebar.grid;
    // Nothing usable on SPC yet: the tab is muted, Sweep greyed (not researched), Relaunch counting down to 10:00.
    expect(f.hud['desktop']!.sidebar['tabs'][7].muted).toBe(true);
    f.click(l.sidebar.tabs[7]);
    expect(f.state.sidebar.tab).toBe('SPC');
    f.frame();
    expect(grid.items.map((x) => x.id)).toEqual(['sweep', 'relaunch']);
    expect(shown(grid, 0)).toEqual({ pct: '', label: '', dim: true });
    expect(shown(grid, 1)).toEqual({ pct: '9:48', label: '', dim: false }); // 0:12 into the match
    f.history.length = 0;
    f.click(cellRect(l.sidebar.grid, 0));
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.history.filter((i) => i.t === 'Sweep' || i.t === 'Relaunch')).toEqual([]);
    expect(f.state.mode).toBe('normal');
    // Researched, with a working Comms Array: the tab lights up, a click aims, a second click (or RMB) stops.
    push(f, comms);
    expect(f.hud['desktop']!.sidebar['tabs'][7].muted).toBe(false);
    expect(shown(grid, 0).dim).toBe(false);
    f.click(cellRect(l.sidebar.grid, 0));
    expect(f.state.mode).toBe('aim');
    expect(f.state.aim?.kind).toBe('sweep');
    expect(buildableTooltip(grid.items[0])).toMatchObject({ title: 'SWEEP', lines: [{ text: 'FREE TO USE' }, { text: 'HOTKEY S' }, { text: 'PICK A SPOT (RMB / ESC: CANCEL)' }, {}] });
    f.click(cellRect(l.sidebar.grid, 0));
    expect(f.state.mode).toBe('normal');
    f.click(cellRect(l.sidebar.grid, 0));
    f.click(cellRect(l.sidebar.grid, 0), { button: 2 });
    expect(f.state.mode).toBe('normal');
    // Recharging: the clock wipe with the time left, and a click does nothing.
    push(f, (v) => {
      comms(v);
      v.you.sweepReadyTick = v.tick + 20 * 42;
    });
    expect(shown(grid, 0)).toEqual({ pct: '0:42', label: '', dim: false });
    f.click(cellRect(l.sidebar.grid, 0));
    expect(f.state.mode).toBe('normal');
    expect(buildableTooltip(grid.items[0]).lines?.[2]).toMatchObject({ text: 'READY IN 0:42' });
  });

  it('desktop: Core Relaunch aims once it opens, then shows LAUNCH and IN FLIGHT with their clocks', () => {
    const f = setup('desktop');
    const l = f.hud.layout as DesktopLayout;
    const grid = f.hud['desktop']!.sidebar.grid;
    f.click(l.sidebar.tabs[7]);
    const live = (v: ViewSnapshot) => {
      (v as { phase: string }).phase = 'live';
      v.matchSec = 700;
      v.you.cash = 5_000_000;
      v.you.materials.steel = 200_000;
    };
    push(f, live);
    expect(shown(grid, 1)).toEqual({ pct: '', label: '', dim: false });
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.state.aim?.kind).toBe('relaunch');
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.state.mode).toBe('normal');
    // Short of steel: greyed out with the shortfall.
    push(f, (v) => {
      live(v);
      v.you.materials.steel = 0;
    });
    expect(shown(grid, 1).dim).toBe(true);
    expect(grid.items[1]).toMatchObject({ enabled: false, reason: 'NEEDS 150 STEEL' });
    // Under way: the stage and its clock; a click aims a new landing spot (D-BR-16), again stops.
    push(f, (v) => {
      live(v);
      v.you.relaunch = { stage: 'prep', untilTick: v.tick + 20 * 15, ticks: 20 * 20, tx: 30, ty: 30 };
    });
    expect(shown(grid, 1)).toEqual({ pct: '0:15', label: 'LAUNCH', dim: false });
    push(f, (v) => {
      live(v);
      v.you.relaunch = { stage: 'flight', untilTick: v.tick + 20 * 4, ticks: 20 * 10, tx: 30, ty: 30 };
    });
    expect(shown(grid, 1)).toEqual({ pct: '0:04', label: 'IN FLIGHT', dim: false });
    f.click(cellRect(l.sidebar.grid, 1));
    f.frame();
    expect(f.state.aim).toMatchObject({ kind: 'relaunch', moving: true });
    expect(f.hud['common']!.aim['title'].text).toBe('MOVE THE LANDING');
    f.click(cellRect(l.sidebar.grid, 1));
    expect(f.state.mode).toBe('normal');
  });

  it("desktop: after a click, the next cameo's tooltip shows without leaving the grid", () => {
    const f = setup('desktop');
    const l = f.hud.layout as DesktopLayout;
    f.click(l.sidebar.tabs[7]);
    push(f, comms);
    const ptr = f.hud['pointer']!;
    const due = () => ptr.tooltipDue(f.hud['lastNow']) && ptr.hoverRegion?.tooltip?.()?.title;
    const p0 = f.at(cellRect(l.sidebar.grid, 0));
    const p1 = f.at(cellRect(l.sidebar.grid, 1));
    f.canvas.fire('pointermove', p0.x, p0.y);
    f.frame(500);
    expect(due()).toBe('SWEEP');
    // A click hides it while the pointer stays on that cameo...
    f.click(cellRect(l.sidebar.grid, 0));
    f.frame(500);
    expect(due()).toBe(false);
    // ...and the next cameo's shows at once (the hover delay already ran), as on reaching another region.
    f.canvas.fire('pointermove', p1.x, p1.y);
    f.frame(16);
    expect(due()).toBe('CORE RELAUNCH');
  });

  it('phone: SPC → Sweep aims (the USE card covers the panel); a blocked Relaunch tap opens its info card; the info row names it', () => {
    const f = setup('phone', 2556, 1179, 3);
    const l = f.hud.layout as PhoneLayout;
    const grid = f.hud.phone!.grid;
    push(f, comms);
    f.click(l.cats[7], { pointerType: 'touch' });
    expect(f.state.sidebar.tab).toBe('SPC');
    f.frame();
    expect(grid.items.map((x) => x.id)).toEqual(['sweep', 'relaunch']);
    // Waiting for 10:00: a tap shows why (touch has no hover tooltips), and the info row says it.
    f.click(cellRect(l.grid, 1), { pointerType: 'touch' });
    expect(f.state.infoCard?.defId).toBe('relaunch');
    expect(f.hud['common']!.info['spec']({ defId: 'relaunch' })).toMatchObject({ title: 'CORE RELAUNCH', lines: [{ text: '$2,500 St150' }, { text: 'HOTKEY L' }, { text: 'AVAILABLE AT 10:00' }, {}] });
    f.frame();
    expect(f.hud.phone!['info'].text).toBe('CORE RELAUNCH  AVAILABLE AT 10:00');
    const view = f.at({ x: 300, y: 150, w: 0, h: 0 }); // the game view: any press dismisses the card
    f.canvas.fire('pointerdown', view.x, view.y, { pointerType: 'touch' });
    f.canvas.fire('pointerup', view.x, view.y, { pointerType: 'touch' });
    expect(f.state.infoCard).toBeNull();
    f.frame();
    f.click(cellRect(l.grid, 0), { pointerType: 'touch' });
    expect(f.state.mode).toBe('aim');
    expect(f.state.aim?.kind).toBe('sweep');
    expect(f.hud.phone!['info'].text).toBe('SWEEP  READY');
    f.frame();
    expect(f.hud.ctx.buttons.find((b) => b.region.name === 'aim-use')?.visible).toBe(true);
  });
});

describe('the selection panel', () => {
  it('has a chip for every status a unit can have (§11.7)', () => {
    expect(STATUS_BITS.filter((id) => !STATUS_CHIPS[id])).toEqual([]);
  });
});
