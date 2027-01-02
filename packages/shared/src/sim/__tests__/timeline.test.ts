// §3.1 default timeline (Royale): every timer fires on its tick in a real match that starts at the drop phase.
// Scrapyard Bowl is a Small map: caches every 4:00 (1 per wave), Most Wanted from 12:00 every 8:00, Exposure at
// 30:00 when it is switched on.
import { describe, expect, it } from 'vitest';
import '../../index';
import { CACHES, DROP_PHASE_SEC, DROP_RESOLVE_SEC, EXPOSURE_SEC, EXPOSURE_WARN_SEC, GRACE_WARN_BEFORE_SEC, MOST_WANTED } from '../../data/constants';
import { structureDef } from '../../data/registry';
import { Sim } from '../sim';
import { defaultSettings } from '../settings';
import { missingRequirement } from '../tech';
import type { SimEvent } from '../types';

const T = 20;

interface Seen {
  tick: number;
  ev: SimEvent;
}

describe('§3.1 timeline (Royale, Scrapyard Bowl)', () => {
  it('drop, landing, grace, weapons free, Locator, caches, Most Wanted and Exposure fire on time', () => {
    const sim = new Sim({
      seed: 9,
      mapId: 'scrapyard_bowl',
      settings: defaultSettings({ mapId: 'scrapyard_bowl', exposure: true, maxPlayers: 4 }),
      players: [0, 1, 2, 3].map((id) => ({ id, name: `P${id}`, faction: 'bulwark' as const, team: id, color: id })),
    });
    const w = sim.world;
    const seen: Seen[] = [];
    const phases: [number, string][] = [[0, w.phase]];
    const locatorOpen: number[] = [];
    const end = (DROP_PHASE_SEC + DROP_RESOLVE_SEC) * T + 31 * 60 * T;
    for (let i = 0; i < end; i++) {
      for (const ev of sim.step()) seen.push({ tick: w.tick, ev });
      if (phases[phases.length - 1][1] !== w.phase) phases.push([w.tick, w.phase]);
      if (locatorOpen.length === 0 && w.touchdownTick > 0) {
        const p = w.players[0];
        p.tech.add('comms_array');
        if (missingRequirement(w, p, structureDef('locator_array'), 'structure') === null) locatorOpen.push(w.tick);
      }
    }
    const td = (DROP_PHASE_SEC + DROP_RESOLVE_SEC) * T;
    const at = (sec: number) => td + sec * T;
    const ticksOf = (pred: (e: SimEvent) => boolean) => [...new Set(seen.filter((s) => pred(s.ev)).map((s) => s.tick))];

    // −0:34 drop, −0:04 resolution, 0:00 touchdown, 5:00 weapons free.
    expect(phases).toEqual([
      [0, 'drop'],
      [DROP_PHASE_SEC * T, 'landing'],
      [td, 'grace'],
      [at(w.settings.graceSec), 'live'],
    ]);
    expect(w.touchdownTick).toBe(td);
    // §4.4 / §3.1: each pod hits the ground 2.5 s after the resolution (±0.3 s stagger), commanders launch at 0:00.
    const impacts = seen.filter((s) => s.ev.t === 'fx' && s.ev.id === 'pod_impact').map((s) => s.tick);
    expect(impacts).toHaveLength(4);
    for (const t of impacts) expect(Math.abs(t - (DROP_PHASE_SEC * T + 50))).toBeLessThanOrEqual(6);
    expect(ticksOf((e) => e.t === 'fx' && e.id === 'boost')[0]).toBe(td);
    expect(ticksOf((e) => e.t === 'vox' && e.line === 'Thirty seconds to weapons free.')).toEqual([at(w.settings.graceSec - GRACE_WARN_BEFORE_SEC)]);
    expect(ticksOf((e) => e.t === 'banner' && e.text === 'WEAPONS FREE')).toEqual([at(w.settings.graceSec)]);
    // Locator Arrays become buildable at 5:00.
    expect(locatorOpen).toEqual([at(300)]);

    // Caches: announced at 6:00 and every 4:00, each landing 45 s later.
    const waves: number[] = [];
    for (let s = CACHES.firstWaveSec; at(s) <= end; s += CACHES.intervalSec.S) waves.push(at(s));
    expect(ticksOf((e) => e.t === 'vox' && e.line === 'Orbital cache inbound.')).toEqual(waves);
    const lands = ticksOf((e) => e.t === 'fx' && e.id === 'cache_impact');
    expect(lands).toEqual(waves.map((t) => t + CACHES.announceSec * T).filter((t) => t <= end));

    // Most Wanted: 12:00, 20:00, 28:00 (4 players alive).
    expect(w.players.every((p) => p.alive)).toBe(true);
    const wanted: number[] = [];
    for (let s = MOST_WANTED.startSec; at(s) <= end; s += MOST_WANTED.intervalSec) wanted.push(at(s));
    expect(ticksOf((e) => e.t === 'banner' && e.text === 'MOST WANTED')).toEqual(wanted);

    // Exposure (Small: 30:00), warned 60 s ahead.
    expect(ticksOf((e) => e.t === 'vox' && e.line === 'Exposure in sixty seconds.')).toEqual([at(EXPOSURE_SEC.S - EXPOSURE_WARN_SEC)]);
    expect(ticksOf((e) => e.t === 'banner' && e.text === 'EXPOSURE')).toEqual([at(EXPOSURE_SEC.S)]);
    expect(w.exposure).toBe(true);
  });
});
