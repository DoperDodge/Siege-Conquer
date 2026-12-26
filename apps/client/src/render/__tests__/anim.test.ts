// Frame / facing choices (§19.1 rules 4 and 10, §19.2, §19.3).
import '@fallpoint/shared';
import { UF } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { createAnimChoice, dirOf, healthColor, healthFill, loopFrame, phaseOf, sheetDir, structureAnim, unfoldFrame, unitAnim } from '../anim';

describe('directions', () => {
  it('maps 16-way facings onto 8- and 16-direction sheets', () => {
    expect(sheetDir(16, 5)).toBe(5);
    expect(sheetDir(8, 0)).toBe(0);
    expect(sheetDir(8, 1)).toBe(1);
    expect(sheetDir(8, 15)).toBe(0);
    expect(sheetDir(8, 4)).toBe(2);
    expect(sheetDir(1, 9)).toBe(0);
  });

  it('turns vectors into directions (0 = east, clockwise on a y-down screen)', () => {
    expect(dirOf(1, 0)).toBe(0);
    expect(dirOf(0, 1)).toBe(4);
    expect(dirOf(-1, 0)).toBe(8);
    expect(dirOf(0, -1)).toBe(12);
    expect(dirOf(1, 1, 8)).toBe(1);
    expect(dirOf(0, 0)).toBe(0);
  });
});

describe('animation clock', () => {
  it('loops at the sheet fps with a per-entity phase', () => {
    expect(loopFrame(4, 10, 0)).toBe(0);
    expect(loopFrame(4, 10, 100)).toBe(1);
    expect(loopFrame(4, 10, 450)).toBe(0);
    expect(loopFrame(1, 10, 999)).toBe(0);
    expect(loopFrame(4, 10, 0, 3)).toBe(3);
    const phases = new Set(Array.from({ length: 64 }, (_, i) => phaseOf(i + 1)));
    expect(phases.size).toBeGreaterThan(4);
  });
});

describe('unitAnim', () => {
  const c = createAnimChoice();
  it('walks, shoots or idles infantry', () => {
    const a = { idle: 2, walk: 4, shoot: 2, die: 4 };
    expect(unitAnim(a, UF.MOVING, false, c).anim).toBe('walk');
    expect(unitAnim(a, UF.MOVING | UF.FIRING, false, c).anim).toBe('shoot');
    expect(unitAnim(a, 0, false, c).anim).toBe('idle');
  });
  it('rolls vehicles only while moving, always animates aircraft, thrusts commanders', () => {
    expect(unitAnim({ move: 2 }, 0, false, c).animate).toBe(false);
    expect(unitAnim({ move: 2 }, UF.MOVING, false, c).animate).toBe(true);
    expect(unitAnim({ move: 2 }, 0, true, c).animate).toBe(true);
    expect(unitAnim({ hover: 2, thrust: 2 }, UF.BOOSTING, true, c).anim).toBe('thrust');
    expect(unitAnim({ hover: 2, thrust: 2 }, 0, true, c).anim).toBe('hover');
  });
});

describe('structureAnim', () => {
  const c = createAnimChoice();
  it('shows the three build stages by progress, backwards while selling', () => {
    expect(structureAnim('building', 0, 1, 10, c)).toMatchObject({ anim: 'build', frame: 0, animate: false });
    expect(structureAnim('building', 500, 1, 10, c).frame).toBe(1);
    expect(structureAnim('building', 999, 1, 10, c).frame).toBe(2);
    expect(structureAnim('selling', 999, 1, 10, c).frame).toBe(0);
  });
  it('uses the damaged frames at half HP or less', () => {
    expect(structureAnim('active', 1000, 50, 100, c).anim).toBe('damaged');
    expect(structureAnim('active', 1000, 51, 100, c).anim).toBe('idle');
    expect(structureAnim('plan', 0, 0, 100, c)).toMatchObject({ anim: 'idle', frame: 0, animate: false });
  });
});

describe('health bars', () => {
  it('fill at least one pixel while alive, colored by fraction', () => {
    expect(healthFill(1, 1000, 16)).toBe(1);
    expect(healthFill(0, 1000, 16)).toBe(0);
    expect(healthFill(1000, 1000, 16)).toBe(16);
    expect(healthFill(500, 1000, 16)).toBe(8);
    expect(healthColor(900, 1000)).toBe(31);
    expect(healthColor(500, 1000)).toBe(18);
    expect(healthColor(100, 1000)).toBe(15);
  });
});

describe('Core unfold (§4.4)', () => {
  it('plays the frames between the pod impact and touchdown, first frame before, last frame after', () => {
    expect(unfoldFrame(640, 650, 680, 6)).toBe(0);
    expect(unfoldFrame(650, 650, 680, 6)).toBe(0);
    expect(unfoldFrame(655, 650, 680, 6)).toBe(1);
    expect(unfoldFrame(665, 650, 680, 6)).toBe(3);
    expect(unfoldFrame(679.9, 650, 680, 6)).toBe(5);
    expect(unfoldFrame(680, 650, 680, 6)).toBe(5);
    expect(unfoldFrame(900, 650, 680, 6)).toBe(5);
    let last = 0;
    for (let t = 640; t <= 690; t += 0.25) {
      const f = unfoldFrame(t, 650, 680, 6);
      expect(f).toBeGreaterThanOrEqual(last);
      last = f;
    }
  });

  it('handles one-frame sheets and an empty span', () => {
    expect(unfoldFrame(660, 650, 680, 1)).toBe(0);
    expect(unfoldFrame(660, 650, 650, 6)).toBe(5);
    expect(unfoldFrame(640, 650, 650, 6)).toBe(0);
  });
});
