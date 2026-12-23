// The Afterlife Vote (docs/IDEAS.md #2, D-BR-34): those who are out choose where the next Orbital Cache comes down.
import { describe, expect, it } from 'vitest';
import { CACHES } from '../../data/constants';
import { SUB_PER_TILE, TICK_RATE, dist } from '../../math/fixed';
import { damageEntity } from '../damage';
import { voteOn } from '../royale/vote';
import { defaultSettings } from '../settings';
import type { Sim } from '../sim';
import type { Pickup, SimEvent, World } from '../types';
import { core, moveCore, testSim, type TestSimOptions } from './helpers';

const T = TICK_RATE;
const VOTE = CACHES.vote.sec * T;
const SUB = SUB_PER_TILE;

type Spot = { x: number; y: number };
const spots = (list: Iterable<Spot>): Spot[] => [...list].map(({ x, y }) => ({ x, y }));
const caches = (w: World): Pickup[] => [...w.pickups.values()].filter((p) => p.kind === 'cache');
const voteEvents = (events: SimEvent[]) => events.filter((e) => e.t === 'vote');

/** `n` players of whom `out` have been eliminated; the next wave is announced in 41 s, a vote on it opens in one. */
function setup(out: number[], opts: TestSimOptions = {}) {
  const sim = testSim({ factions: ['bulwark', 'voltwrights', 'cipher', 'starfall'], ...opts, settings: { graceSec: 10, ...opts.settings } });
  const w = sim.world;
  while (w.phase !== 'live') sim.step();
  for (const pid of out) fell(sim, pid);
  w.timers.cacheNext = w.tick + VOTE + T;
  return { sim, w };
}

function fell(sim: Sim, pid: number): void {
  const w = sim.world;
  w.players[pid].exileUsed = true;
  damageEntity(w, core(sim, pid), 99_999, { type: 'explosive', trueDamage: true, attackerId: 999_999, attackerOwner: 0 });
  sim.step();
  expect(w.players[pid].alive).toBe(false);
}

function steps(sim: Sim, n: number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...sim.step());
  return out;
}

/** The vote under way. */
function opened(out: number[], opts: TestSimOptions = {}) {
  const s = setup(out, opts);
  const events = steps(s.sim, T);
  return { ...s, events, vote: s.w.vote! };
}

const vote = (sim: Sim, pid: number, zone: number) => sim.command(pid, { t: 'vote', zone });

describe('Afterlife Vote', () => {
  it('opens 40 s before a wave: three landing zones far from every Core and from each other', () => {
    const { sim, w } = setup([1, 2]);
    expect(steps(sim, T - 1).filter((e) => e.t === 'vote')).toEqual([]);
    expect(w.vote).toBeNull();
    const events = sim.step();
    const v = w.vote!;
    expect(voteEvents(events)).toEqual([{ t: 'vote', zone: -1, votes: 0 }]);
    expect(v.until).toBe(w.tick + VOTE);
    expect(v.spots).toHaveLength(CACHES.vote.zones);
    v.spots.forEach((a, i) => {
      for (const pid of [0, 3]) expect(dist(a.x, a.y, core(sim, pid).x, core(sim, pid).y)).toBeGreaterThanOrEqual(CACHES.minDistFromCore * SUB);
      for (const b of v.spots.slice(i + 1)) expect(dist(a.x, a.y, b.x, b.y)).toBeGreaterThanOrEqual(CACHES.waveSpacing * SUB);
    });
  });

  it('closes with the announcement: a cache comes down in the zone with the most votes', () => {
    for (const zone of [0, 1, 2]) {
      const { sim, w, vote: v } = opened([1, 2, 3], { factions: ['bulwark', 'voltwrights', 'cipher', 'starfall', 'plunder'] });
      vote(sim, 1, zone);
      vote(sim, 2, zone);
      vote(sim, 3, (zone + 1) % 3);
      steps(sim, VOTE - 1);
      expect([w.vote, caches(w)]).toEqual([v, []]);
      const events = sim.step();
      expect(w.vote).toBeNull();
      expect(voteEvents(events)).toEqual([{ t: 'vote', zone, votes: 2 }]);
      expect(spots(caches(w))).toContainEqual(v.spots[zone]);
      expect(events).toContainEqual({ t: 'alert', to: 0, kind: 'cache', ...v.spots[zone] });
      expect(caches(w).every((c) => c.landTick === w.tick + CACHES.announceSec * T)).toBe(true);
    }
  });

  it('one vote each, for as long as it runs: you may change your mind', () => {
    const { sim, w } = opened([1, 2]);
    vote(sim, 1, 0);
    vote(sim, 2, 1);
    sim.step();
    vote(sim, 1, 2);
    vote(sim, 1, 2);
    vote(sim, 2, 2);
    steps(sim, VOTE - 2);
    const events = sim.step();
    expect(w.vote).toBeNull();
    expect(voteEvents(events)).toEqual([{ t: 'vote', zone: 2, votes: 2 }]);
    // Afterwards there is nothing to vote on.
    vote(sim, 1, 0);
    expect(() => sim.step()).not.toThrow();
    expect(w.vote).toBeNull();
  });

  it('only those who are out have a say, and only on the zones there are', () => {
    const { sim, w } = opened([1]);
    vote(sim, 0, 0);
    for (const zone of [-1, 3, 0.5, NaN]) vote(sim, 1, zone);
    sim.step();
    expect(w.vote!.by).toEqual({});
    vote(sim, 1, 1);
    sim.step();
    expect(w.vote!.by).toEqual({ 1: 1 });
  });

  it('a vote is no action: it leaves the actions per minute alone', () => {
    const { sim, w } = opened([1]);
    const before = w.players[1].stats.commands;
    vote(sim, 1, 1);
    sim.step();
    expect(w.players[1].stats.commands).toBe(before);
  });

  it('a tie is drawn between the best, and without votes between all of them', () => {
    const seen = { tie: new Set<number>(), none: new Set<number>() };
    const { sim, w } = setup([1, 2]);
    for (let i = 0; i < 40; i++) {
      w.pickups.clear();
      w.timers.cacheNext = w.tick + VOTE + 1;
      sim.step();
      expect(w.vote).not.toBeNull();
      const tie = i % 2 === 0;
      if (tie) {
        vote(sim, 1, 0);
        vote(sim, 2, 2);
      }
      sim.step();
      w.timers.cacheNext = w.tick + 1;
      const [e] = voteEvents(sim.step()) as { zone: number; votes: number }[];
      expect(e.votes).toBe(tie ? 1 : 0);
      seen[tie ? 'tie' : 'none'].add(e.zone);
    }
    expect([...seen.tie].sort()).toEqual([0, 2]);
    expect([...seen.none].sort()).toEqual([0, 1, 2]);
  });

  it('the rest of the wave comes down where it likes, well away from the zone they chose', () => {
    const { sim, w, vote: v } = opened([1], { settings: { orbitalCaches: 'high' } });
    vote(sim, 1, 1);
    steps(sim, VOTE);
    const all = caches(w);
    expect(all).toHaveLength(3); // two on a Large map, one more on High
    expect(spots(all)[0]).toEqual(v.spots[1]);
    all.forEach((a, i) => all.slice(i + 1).forEach((b) => expect(dist(a.x, a.y, b.x, b.y)).toBeGreaterThanOrEqual(CACHES.waveSpacing * SUB)));
  });

  it('a zone a Core has come close to by then is out of the running', () => {
    const { sim, w, vote: v } = opened([1, 2]);
    vote(sim, 1, 0);
    vote(sim, 2, 0);
    const near = v.spots[0];
    steps(sim, VOTE - 1);
    moveCore(w, 3, Math.floor(near.x / SUB) + 6, Math.floor(near.y / SUB) + 6);
    const [e] = voteEvents(sim.step()) as { zone: number; votes: number }[];
    expect([1, 2]).toContain(e.zone);
    expect(e.votes).toBe(0);
    expect(spots(caches(w))).toContainEqual(v.spots[e.zone]);
    expect(spots(caches(w))).not.toContainEqual(near);
  });

  it('with nobody there to vote a wave is what it has always been', () => {
    const wave = (out: number[], edit: (w: World) => void, afterlifeVote = true) => {
      const { sim, w } = setup(out, { settings: { afterlifeVote } });
      edit(w);
      const events = steps(sim, VOTE + T);
      expect(voteEvents(events)).toEqual([]);
      expect(w.vote).toBeNull();
      return spots(caches(w));
    };
    const usual = wave([], () => {}, false);
    expect(usual).toHaveLength(2);
    expect(wave([], () => {})).toEqual(usual);
    const without = wave([1], () => {}, false);
    expect(wave([1], (w) => (w.players[1].isBot = true))).toEqual(without);
    expect(wave([1], (w) => (w.players[1].connected = false))).toEqual(without);
    expect(wave([1], (w) => (w.players[1].abandoned = true))).toEqual(without);
  });

  it('the first wave of a real match: from 5:20 to 6:00, the next one four minutes later', () => {
    const { sim, w } = setup([1], { mapId: 'scrapyard_bowl', flat: false });
    delete w.timers.cacheNext;
    const at = (sec: number) => {
      const events: SimEvent[] = [];
      while (w.tick < w.touchdownTick + sec * T) events.push(...sim.step());
      return voteEvents(events).length;
    };
    expect([at(320 - 1), at(320), at(360 - 1), at(360), at(560 - 1), at(560), at(600)]).toEqual([0, 1, 0, 1, 0, 1, 1]);
    expect(caches(w)).toHaveLength(2);
  });

  it('is there only with caches, and where the lobby wants it', () => {
    expect(voteOn(defaultSettings())).toBe(true);
    for (const off of [{ afterlifeVote: false }, { orbitalCaches: 'off' }, { mode: 'classic' }, { mode: 'duel' }] as const) expect(voteOn(defaultSettings(off))).toBe(false);
  });
});
