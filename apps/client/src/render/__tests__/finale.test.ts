// The match's last explosion (§3.3): the effects' own clock runs slowly for a while, and one more blast goes off over the
// Core's own. Drawn by the real effects pass on a real client, then checked pixel by pixel (helpers.ts paint).
import '@fallpoint/shared';
import { P } from '@fallpoint/shared/data/palette';
import { afterAll, describe, expect, it } from 'vitest';
import { FINALE, slowRate, type FinaleState } from '../../game/finale';
import { CORE_CHARGE_MS } from '../blast';
import { CORE_BLAST_SHAKE, EffectsLayer, FINALE_SHAKE } from '../effects';
import { artFor, fx, paint, renderSetup } from './helpers';

const lib = artFor(['core', 'rifleman'], true);
afterAll(() => lib.destroy());

/** The spot: tile corner (30, 30). */
const AT = 30 * 16;
const finale = (t0: number, blast: FinaleState['blast'] = null): FinaleState => ({ t0, stage: 'cut', won: true, winner: 0, blast });

function rig(event: string, f: (t0: number) => FinaleState | null, settings = {}) {
  const r = renderSetup(lib, { settings });
  const e = new EffectsLayer();
  e.draw(r.rc, [], 0);
  r.push((v) => v.events.push(fx(event, 30, 30, 1)));
  r.st.finale = f(r.rc.now);
  e.draw(r.rc, [], 0);
  const step = (ms: number) => {
    r.frame(ms);
    e.draw(r.rc, [], 0);
    return paint(e.layer.container);
  };
  return { ...r, e, step };
}

describe('slow motion', () => {
  it('plays everything at the finale’s rate, and only that long', () => {
    // How long a hit spark and its splinters last at full speed.
    const normal = rig('impact', () => null);
    let life = 0;
    while (normal.step(10).count() > 0) life += 10;
    expect(life).toBeGreaterThan(FINALE.slowAt + 50);
    expect(life).toBeLessThan(700);
    const slow = rig('impact', (t0) => finale(t0));
    let played = 0;
    let real = 0;
    for (; real < 4000; real += 10) {
      const shown = slow.step(10).count() > 0;
      played += 10 * slowRate(real + 10);
      if (played < life - 12) expect(shown).toBe(true);
      if (played > life + 12) {
        expect(shown).toBe(false);
        break;
      }
    }
    // At the slow rate for most of it.
    expect(real).toBeGreaterThan(2 * life);
  });

  it('is over for the next match', () => {
    const r = rig('impact', (t0) => finale(t0));
    r.step(1500);
    r.st.finale = null;
    r.e.reset();
    r.push((v) => v.events.push(fx('impact', 30, 30, 1)));
    r.e.draw(r.rc, [], 0);
    let life = 0;
    while (r.step(10).count() > 0) life += 10;
    expect(life).toBeLessThan(700);
  });
});

describe('the last blast', () => {
  const blowsAt = (r: ReturnType<typeof rig>) => r.rc.blasts.list[0].t0 + CORE_CHARGE_MS;

  const GOLD = [P.yellow, P.paleYellow, P.amber];

  it('adds wide rings and a shower of gold to the Core’s own explosion, once', () => {
    const plain = rig('core_explosion', (t0) => finale(t0));
    const big = rig('core_explosion', (t0) => finale(t0, { x: AT, y: AT }));
    let widest = 0;
    // The charges run over the wreck first (blast.ts); in slow motion that takes a while.
    while (plain.rc.fx.now < blowsAt(plain)) expect(big.step(20).count()).toBe(plain.step(20).count());
    for (let t = 0; t < 2000; t += 40) {
      const a = plain.step(40);
      const b = big.step(40);
      // Until it flies out, the gold is still inside the fireball.
      if (t > 200) expect(b.count()).toBeGreaterThan(a.count());
      const box = b.box()!;
      widest = Math.max(widest, box.x1 - box.x0);
      // Centred on the spot, give or take the pieces flying off.
      expect(Math.abs((box.x0 + box.x1) / 2 - AT)).toBeLessThan(80);
    }
    expect(widest).toBeGreaterThan(250);
    const gold = (p: ReturnType<typeof paint>) => GOLD.reduce((n, c) => n + p.count(c), 0);
    expect(gold(big.step(40))).toBeGreaterThan(gold(plain.step(40)) + 40);
    // One blast per finale: everything has burnt out well before the results open, and nothing goes off again.
    for (let t = 0; t < 3000; t += 40) big.step(40);
    expect(big.step(40).count()).toBe(0);
  });

  it('shakes the screen harder than a Core falling mid-match, in real time, unless shaking is off', () => {
    const r = rig('core_explosion', (t0) => finale(t0, { x: AT, y: AT }));
    while (r.rc.fx.now < blowsAt(r)) {
      expect(r.st.shake).toBeNull();
      r.step(10);
    }
    // As it blows, and for as long as ever: the shake doesn't slow down.
    expect(r.st.shake).toEqual({ t0: r.rc.now, amp: FINALE_SHAKE.amp, ms: FINALE_SHAKE.ms });
    expect(FINALE_SHAKE.amp).toBeGreaterThan(CORE_BLAST_SHAKE.amp);
    const still = rig('core_explosion', (t0) => finale(t0, { x: AT, y: AT }), { reduceShake: true });
    while (still.rc.fx.now < blowsAt(still)) still.step(10);
    expect(still.st.shake).toBeNull();
  });

  it('goes off at once over an Exile’s ship, which left no wreck', () => {
    const plain = rig('death', (t0) => finale(t0));
    const big = rig('death', (t0) => finale(t0, { x: AT, y: AT }));
    expect(big.st.shake).toMatchObject({ amp: FINALE_SHAKE.amp });
    expect(big.step(100).count()).toBeGreaterThan(plain.step(100).count() + 50);
  });
});
