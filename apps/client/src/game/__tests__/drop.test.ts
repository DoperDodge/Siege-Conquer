// Orbital View helpers (§4.1–§4.3): the client's landable mask is the server's landing rule, clicks snap to the
// nearest centre the server accepts, RANDOM SPOT only picks valid ground, and the pick shown merges local and server.
import '@fallpoint/shared';
import { CORE_SIZE, Sim, defaultSettings } from '@fallpoint/shared';
import { buildMatchInfo, type DropView, type MatchInfo } from '@fallpoint/shared/net/index';
import { isLandable } from '@fallpoint/shared/sim/systems/matchflow';
import { describe, expect, it } from 'vitest';
import { centreTileAt, dropMask, nearestPick, orbitPhase, pickValid, randomPick, shownPick } from '../drop';

const HALF = CORE_SIZE / 2;

function bowl(): { sim: Sim; info: MatchInfo } {
  const sim = new Sim({
    seed: 7,
    mapId: 'scrapyard_bowl',
    settings: defaultSettings({ mapId: 'scrapyard_bowl' }),
    players: [0, 1].map((id) => ({ id, name: `P${id}`, faction: 'plunder' as const, team: id, color: id })),
  });
  expect(sim.world.phase).toBe('drop');
  return { sim, info: buildMatchInfo(sim.world, 0) };
}

/** Every valid Core centre, scanning rows. */
function validCentres(info: MatchInfo): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let cy = 0; cy <= info.mapH; cy++) for (let cx = 0; cx <= info.mapW; cx++) if (pickValid(info, cx, cy)) out.push({ x: cx, y: cy });
  return out;
}

const drop = (o: Partial<DropView> = {}): DropView => ({ endTick: 600, pick: null, locked: false, pins: [], land: null, ...o });

describe('landable mask (§4.2)', () => {
  it('matches the server rule for every Core centre on Scrapyard Bowl', () => {
    const { sim, info } = bowl();
    const W = info.mapW;
    const H = info.mapH;
    const wrong: string[] = [];
    let valid = 0;
    for (let cy = 0; cy <= H; cy++) {
      for (let cx = 0; cx <= W; cx++) {
        const tx = cx - HALF;
        const ty = cy - HALF;
        const server = tx >= 0 && ty >= 0 && tx + CORE_SIZE <= W && ty + CORE_SIZE <= H && isLandable(sim.world, tx, ty);
        if (pickValid(info, cx, cy) !== server) wrong.push(`${cx},${cy}`);
        if (server) valid++;
      }
    }
    expect(wrong).toEqual([]);
    // Plenty of room on a 96×96 map, but not all of it (edges, cliffs, rubble, neutral sites).
    expect(valid).toBeGreaterThan(500);
    expect(valid).toBeLessThan(W * H * 0.8);
  });

  it('is cached per MatchInfo and null for a map this build does not know', () => {
    const { info } = bowl();
    expect(dropMask(info)).toBe(dropMask(info));
    const unknown = { ...info, mapId: 'not_a_map' };
    expect(dropMask(unknown)).toBeNull();
    expect(pickValid(unknown, 40, 40)).toBe(false);
    expect(nearestPick(unknown, 40, 40)).toBeNull();
    expect(randomPick(unknown)).toBeNull();
  });
});

describe('picks', () => {
  it('keeps a valid centre and snaps anything else to the nearest valid one', () => {
    const { info } = bowl();
    const all = validCentres(info);
    const v = all[Math.floor(all.length / 3)];
    expect(nearestPick(info, v.x, v.y)).toEqual(v);
    for (const [x, y] of [
      [0, 0],
      [info.mapW, info.mapH],
      [info.mapW / 2, info.mapH / 2],
      [3, 60],
      [17, 77],
      [-20, 500],
    ]) {
      const p = nearestPick(info, x, y)!;
      expect(p).not.toBeNull();
      expect(pickValid(info, p.x, p.y)).toBe(true);
      // Nothing valid is strictly nearer to the (clamped) click.
      const qx = Math.max(0, Math.min(info.mapW - 1, x));
      const qy = Math.max(0, Math.min(info.mapH - 1, y));
      const d = (a: { x: number; y: number }) => (a.x - qx) ** 2 + (a.y - qy) ** 2;
      expect(Math.min(...all.map(d))).toBe(d(p));
    }
  });

  it('RANDOM SPOT lands on valid ground, uniformly over the valid centres', () => {
    const { info } = bowl();
    const all = validCentres(info);
    // The mask is scanned by top-left tile (rows), i.e. in the same order as the centres.
    expect(randomPick(info, () => 0)).toEqual(all[0]);
    expect(randomPick(info, () => 0.999999)).toEqual(all[all.length - 1]);
    for (const r of [0.1, 0.37, 0.5, 0.81]) {
      const p = randomPick(info, () => r)!;
      expect(pickValid(info, p.x, p.y)).toBe(true);
      expect(p).toEqual(all[Math.floor(r * all.length)]);
    }
  });

  it('turns a world point into the nearest tile corner (the Core centre)', () => {
    expect(centreTileAt(0, 0)).toEqual({ x: 0, y: 0 });
    expect(centreTileAt(7.9, 8.1)).toEqual({ x: 0, y: 1 });
    expect(centreTileAt(100 * 16 + 3, 50 * 16 - 3)).toEqual({ x: 100, y: 50 });
  });
});

describe('phase and pick state', () => {
  it('is the Orbital View only in the drop and landing phases, with drop state', () => {
    expect(orbitPhase(null)).toBeNull();
    expect(orbitPhase(undefined)).toBeNull();
    expect(orbitPhase({ phase: 'drop', you: { drop: null } })).toBeNull();
    expect(orbitPhase({ phase: 'drop', you: { drop: drop() } })).toBe('drop');
    expect(orbitPhase({ phase: 'landing', you: { drop: drop() } })).toBe('landing');
    expect(orbitPhase({ phase: 'grace', you: { drop: drop() } })).toBeNull();
  });

  it('shows the pick we sent, else the server’s, locked when either says so', () => {
    expect(shownPick(null, undefined)).toBeNull();
    expect(shownPick(null, drop())).toBeNull();
    expect(shownPick(null, drop({ pick: { x: 3, y: 4 }, locked: true }))).toEqual({ x: 3, y: 4, locked: true });
    expect(shownPick({ x: 1, y: 2, locked: false }, drop({ pick: { x: 3, y: 4 }, locked: true }))).toEqual({ x: 1, y: 2, locked: true });
    expect(shownPick({ x: 1, y: 2, locked: true }, null)).toEqual({ x: 1, y: 2, locked: true });
    const out = { x: 0, y: 0, locked: false };
    expect(shownPick({ x: 5, y: 6, locked: false }, drop(), out)).toBe(out);
    expect(out).toEqual({ x: 5, y: 6, locked: false });
  });
});
