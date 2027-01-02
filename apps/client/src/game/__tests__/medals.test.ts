// Medals on the player's screen (docs/IDEAS.md #3, D-CLIENT-44): whose go up and whose the feed tells of, one after the
// other, never over a banner. Run by the real client and controller on synthetic snapshots.
import { MEDALS, MEDAL_IDS, type MedalId } from '@fallpoint/shared/data/medals';
import type { ViewEvent, ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { fallen, setup } from '../../input/__tests__/helpers';
import { MEDAL_MS, MEDAL_QUICK_MS, medalShown } from '../medals';

const medal = (player: number, id: MedalId, open = false): ViewEvent => ({ t: 'medal', player, id, ...(open && { open }) });
const banner = (text: string): ViewEvent => ({ t: 'banner', to: 0, text });

function match() {
  const f = setup({ controller: true });
  const frame = (ms = 16) => {
    f.clock.t += ms;
    f.client.beginFrame(f.clock.t);
    f.ctl!.update(f.clock.t, ms);
  };
  /** The next snapshot with these events, and a frame at once. */
  const hear = (events: ViewEvent[], edit: (v: ViewSnapshot) => void = () => {}) => {
    const v = { ...f.client.view!, tick: f.client.view!.tick + 1, events } as ViewSnapshot;
    edit(v);
    f.transport.views.emit(v);
    frame(0);
  };
  frame();
  return { ...f, frame, hear, up: () => medalShown(f.st)?.id ?? null };
}

describe('whose medals', () => {
  it('yours go up; the feed tells of other players’', () => {
    const t = match();
    t.hear([medal(0, 'massacre'), medal(1, 'base_breaker', true)]);
    expect(t.up()).toBe('massacre');
    expect(t.st.medals).toHaveLength(1);
    expect(t.st.killFeed).toMatchObject([{ killer: -1, victim: 1, what: 'base_breaker', medal: true, big: true }]);
  });

  it('of the player you watch once you are out, and none of theirs stays when you turn to somebody else', () => {
    const t = match();
    const watch = (pid: number, events: ViewEvent[] = []) => {
      fallen(t, pid, { placement: 2, options: [{ player: 1, behind: 0 }] }, (v) => (v.events = events));
      t.frame(0);
    };
    watch(1, [medal(1, 'ace')]);
    expect(t.up()).toBe('ace');
    watch(0, [medal(1, 'double_kill', true)]);
    expect(t.up()).toBeNull();
    expect(t.st.killFeed).toMatchObject([{ victim: 1, what: 'double_kill' }]);
  });
});

describe('their turn on screen', () => {
  it('one after the other, quicker while more are waiting', () => {
    const t = match();
    t.hear([medal(0, 'untouchable', true), medal(0, 'base_breaker')]);
    expect(t.up()).toBe('untouchable');
    t.frame(MEDAL_QUICK_MS - 1);
    expect(t.up()).toBe('untouchable');
    t.frame(1);
    expect(t.up()).toBe('base_breaker');
    t.frame(MEDAL_MS - 1);
    expect(t.up()).toBe('base_breaker');
    t.frame(1);
    expect(t.up()).toBeNull();
    expect(t.st.medals).toHaveLength(0);
    // Whatever comes later has all its time.
    t.hear([medal(0, 'massacre')]);
    t.frame(MEDAL_MS - 1);
    expect(t.up()).toBe('massacre');
  });

  it('a banner goes first, and a medal that it interrupts starts over', () => {
    const t = match();
    t.hear([banner('Weapons free'), medal(0, 'first_blood', true)]);
    expect(t.up()).toBeNull();
    const wait = () => {
      for (let k = 0; k < 100 && t.st.banners.length; k++) t.frame(100);
    };
    wait();
    expect(t.up()).toBe('first_blood');
    t.frame(MEDAL_MS - 100);
    t.hear([banner('Most Wanted')]);
    expect(t.up()).toBeNull();
    wait();
    expect(t.up()).toBe('first_blood');
    t.frame(MEDAL_MS - 1);
    expect(t.up()).toBe('first_blood');
    t.frame(1);
    expect(t.up()).toBeNull();
  });

  it('the end of the match has the screen to itself: the results list them all', () => {
    const t = match();
    t.hear([medal(0, 'conqueror', true), medal(0, 'double_kill')], (v) => {
      v.phase = 'ended';
      v.winnerTeam = 0;
    });
    expect(t.st.finale).not.toBeNull();
    expect(t.st.medals).toHaveLength(0);
  });
});

describe('what they are for', () => {
  it('fits beside the medal on an upright phone, and says something of each', () => {
    const whys = MEDAL_IDS.map((id) => MEDALS[id].why);
    expect(new Set(whys).size).toBe(whys.length);
    for (const w of whys) expect(w.length, w).toBeLessThanOrEqual(31);
  });
});
