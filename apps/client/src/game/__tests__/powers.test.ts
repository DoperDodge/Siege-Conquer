// SPC tab powers (D-CLIENT-32): the pure rules (game/powers.ts) on plain view data, the cameo model they give
// (hud/model.ts powerCameo) and quick build's letters through the real controller.
import '@fallpoint/shared';
import { RELAUNCH, RELIC_EFFECTS, TICK_RATE, UPGRADES } from '@fallpoint/shared';
import { SF, type MatchInfo, type PrivateState, type StructureView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { firstFit } from '../../hud/actions';
import { powerRowTexts, powerTooltip } from '../../hud/cameos';
import { hudCanvas, phoneLayout } from '../../hud/layout';
import { powerCameo } from '../../hud/model';
import { textWidth } from '../../hud/text';
import { hudScaleFor } from '../layout';
import { setup as inputSetup } from '../../input/__tests__/helpers';
import { isPowerId, spcPowers, type PowerItem, type PowerWorld } from '../powers';

function struct(id: number, def: string, o: Partial<StructureView> = {}): StructureView {
  return { id, owner: 0, def, tx: 10, ty: 10, w: 2, h: 2, rot: 0, state: 'active', progress: 1000, hp: 500, maxHp: 500, flags: SF.OWN, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest', ...o };
}

const CORE = 50;
const COMMS = 51;
const TICK = 20_000;

/** You (player 0) in a live match at `matchSec`, with a Core, a powered Comms Array and Sweep researched. */
function world(o: { you?: Partial<PrivateState>; matchSec?: number; phase?: string; comms?: Partial<StructureView> | null; faction?: string } = {}): PowerWorld & { view: ViewSnapshot } {
  const structures = [struct(CORE, 'core', { w: 4, h: 4 })];
  if (o.comms !== null) structures.push(struct(COMMS, 'comms_array', o.comms ?? {}));
  const you = {
    pid: 0,
    alive: true,
    exile: null,
    coreId: CORE,
    cash: 10_000_000,
    materials: { steel: 1_000_000 },
    upgrades: ['sweep'],
    sweepReadyTick: 0,
    relaunch: null,
    relaunchReadyTick: 0,
    relaunchFree: false,
    ...o.you,
  } as unknown as PrivateState;
  const view = { tick: TICK, phase: o.phase ?? 'live', matchSec: o.matchSec ?? 900, structures, units: [], you } as unknown as ViewSnapshot;
  const info = { players: [{ id: 0, faction: o.faction ?? 'generic' }] } as unknown as MatchInfo;
  return { view, info, me: 0 };
}

/** A Relaunch under way with `sec` seconds left of a `span`-second stage. */
const stage = (s: 'prep' | 'flight', sec: number, span: number = s === 'prep' ? RELAUNCH.prepSec : RELAUNCH.flightSec) => ({
  relaunch: { stage: s, untilTick: TICK + sec * TICK_RATE, ticks: span * TICK_RATE, tx: 0, ty: 0 },
});
const sweep = (w: PowerWorld) => spcPowers(w).find((p) => p.id === 'sweep')!;
const relaunch = (w: PowerWorld) => spcPowers(w).find((p) => p.id === 'relaunch');

describe('SPC powers: Sweep (§9.2)', () => {
  it('is listed first, with its letter and intent, and is ready once researched with a working Comms Array', () => {
    const w = world();
    expect(spcPowers(w).map((p) => [p.id, p.hotkey, p.tab])).toEqual([
      ['sweep', 'S', 'SPC'],
      ['relaunch', 'L', 'SPC'],
    ]);
    expect(sweep(w)).toMatchObject({ name: 'SWEEP', enabled: true, blocked: false, reason: '', wait: 0, secs: -1, cost: {}, intent: { t: 'Sweep' } });
    expect(isPowerId('sweep') && isPowerId('relaunch') && !isPowerId('core')).toBe(true);
  });

  it('greys out until researched, without a working Comms Array, or once eliminated', () => {
    expect(sweep(world({ you: { upgrades: [] } }))).toMatchObject({ enabled: false, blocked: true, reason: 'RESEARCH SWEEP AT A COMMS ARRAY' });
    expect(sweep(world({ comms: null }))).toMatchObject({ blocked: true, reason: 'NEEDS A POWERED COMMS ARRAY' });
    expect(sweep(world({ comms: { flags: SF.OWN | SF.OFF } }))).toMatchObject({ blocked: true, reason: 'NEEDS A POWERED COMMS ARRAY' });
    expect(sweep(world({ comms: { satisfaction: 0 } }))).toMatchObject({ blocked: true });
    expect(sweep(world({ you: { alive: false } }))).toMatchObject({ blocked: true, reason: 'ELIMINATED' });
  });

  it('recharges with a wipe and a clock, not greyed out', () => {
    const span = UPGRADES.sweep.cooldownSec * TICK_RATE;
    const s = sweep(world({ you: { sweepReadyTick: TICK + span / 4 } }));
    expect(s).toMatchObject({ enabled: false, blocked: false, wait: 0.25, secs: 15, reason: 'READY IN 0:15' });
    expect(powerCameo(s)).toMatchObject({ disabled: false, producing: true, progress: 750, secs: 15, placing: false, label: '' });
  });

  it('is framed while aimed', () => {
    const s = spcPowers(world(), 'sweep')[0];
    expect(s.aiming).toBe(true);
    expect(powerCameo(s)).toMatchObject({ placing: true, producing: false, secs: -1 });
    expect(spcPowers(world(), 'relaunch')[0].aiming).toBe(false);
  });
});

describe('SPC powers: Core Relaunch (§13.8)', () => {
  it('counts down to 10:00, through the grace period too', () => {
    for (const phase of ['grace', 'live']) {
      const r = relaunch(world({ matchSec: 150, phase }))!;
      expect(r).toMatchObject({ enabled: false, blocked: false, reason: 'AVAILABLE AT 10:00', wait: 0.75, secs: 450 });
      expect(powerCameo(r)).toMatchObject({ disabled: false, producing: true, progress: 250, secs: 450 });
    }
  });

  it('then costs $2,500 + 150 steel up front: short funds grey it out and say what is missing', () => {
    expect(relaunch(world())).toMatchObject({ enabled: true, afford: true, cost: RELAUNCH.cost, reason: '', intent: { t: 'Relaunch' } });
    expect(relaunch(world({ you: { cash: 2_000_000 } }))).toMatchObject({ enabled: false, blocked: true, afford: false, reason: 'NEEDS $2,500' });
    expect(relaunch(world({ you: { materials: { steel: 149_999 } as PrivateState['materials'] } }))).toMatchObject({ blocked: true, reason: 'NEEDS 150 STEEL' });
    // Starfall's first Relaunch is free (§13.8): no cost, usable while broke.
    expect(relaunch(world({ you: { cash: 0, relaunchFree: true } }))).toMatchObject({ enabled: true, afford: true, cost: {} });
  });

  it('recharges for 10:00 after a landing', () => {
    const r = relaunch(world({ you: { relaunchReadyTick: TICK + 60 * TICK_RATE } }))!;
    expect(r).toMatchObject({ enabled: false, blocked: false, reason: 'READY IN 1:00', secs: 60, wait: 0.1 });
  });

  it('shows the launch under way: the stage, its clock and wipe, framed and labelled', () => {
    const prep = relaunch(world({ you: stage('prep', 5) }))!;
    expect(prep).toMatchObject({ stage: 'prep', blocked: false, secs: 5, stageDone: 0.75, reason: 'LAUNCHING IN 0:05' });
    expect(powerCameo(prep)).toMatchObject({ placing: true, producing: true, progress: 750, secs: 5, label: 'LAUNCH', disabled: false });
    const flight = relaunch(world({ you: stage('flight', 10) }))!;
    expect(flight).toMatchObject({ stage: 'flight', stageDone: 0, reason: 'LANDING IN 0:10' });
    expect(powerCameo(flight).label).toBe('IN FLIGHT');
    // Emergency Thrusters prep for 5 s, not 20: their wipe starts empty too.
    const short = RELIC_EFFECTS.emergencyThrusters.prepSec;
    expect(short).toBeLessThan(RELAUNCH.prepSec);
    expect(relaunch(world({ you: stage('prep', short, short) }))!.stageDone).toBe(0);
  });

  it('under way, a tap moves the landing for free, whatever you can afford (D-BR-16)', () => {
    const p = relaunch(world({ you: { ...stage('prep', 5), cash: 0 } }))!;
    expect(p).toMatchObject({ enabled: true, afford: true, cost: {}, intent: { t: 'Relaunch' } });
    expect(powerTooltip(p).lines!.map((l) => l.text).slice(0, 3)).toEqual(['LAUNCHING IN 0:05', 'HOTKEY L', 'MOVE THE LANDING: FREE']);
    expect(powerTooltip({ ...p, aiming: true }).lines!.map((l) => l.text)).toContain('PICK A SPOT (RMB / ESC: CANCEL)');
    // The pod is on its way down (its last 2.5 s): the spot is final.
    const down = relaunch(world({ you: stage('flight', 2) }))!;
    expect(down).toMatchObject({ enabled: false, blocked: false, reason: 'LANDING IN 0:02' });
    expect(powerTooltip(down).lines!.map((l) => l.text).slice(0, 2)).toEqual(['LANDING IN 0:02', 'HOTKEY L']);
    expect(powerTooltip(down).lines).toHaveLength(3); // no "move the landing" any more, only what it does
    expect(relaunch(world({ you: stage('flight', 5), phase: 'ended' }))!.enabled).toBe(false);
  });

  it('greys out with no Core (Exile, eliminated) and is not offered to the Iron Caravan', () => {
    expect(relaunch(world({ you: { exile: { untilTick: 0, channel: 0 } } }))).toMatchObject({ blocked: true, reason: 'NO CORE' });
    expect(relaunch(world({ you: { alive: false } }))).toMatchObject({ blocked: true, reason: 'NO CORE' });
    expect(relaunch(world({ faction: 'iron_caravan' }))).toBeUndefined();
    expect(spcPowers(world({ faction: 'iron_caravan' })).map((p) => p.id)).toEqual(['sweep']);
  });
});

describe('SPC powers: the phone info row', () => {
  it('every state reads in full on a portrait phone: the name shortens, then the reason (never cut mid-word)', () => {
    const w = phoneLayout(hudCanvas(1170, 2532, hudScaleFor('phone', 1170, 2532, 3)), false).info.w - 6;
    const items: PowerItem[] = [
      sweep(world()),
      sweep(world({ you: { upgrades: [] } })),
      sweep(world({ comms: null })),
      sweep(world({ you: { alive: false } })),
      sweep(world({ you: { sweepReadyTick: TICK + 59 * TICK_RATE } })),
      ...[
        world(),
        world({ matchSec: 30 }),
        world({ you: stage('prep', 20) }),
        world({ you: stage('flight', 10) }),
        world({ you: { relaunchReadyTick: TICK + 600 * TICK_RATE } }),
        world({ you: { cash: 0 } }),
        world({ you: { materials: { steel: 0 } as PrivateState['materials'] } }),
        world({ you: { exile: { untilTick: 0, channel: 0 } } }),
        world({ phase: 'ended' }),
        world({ you: { cash: 0, relaunchFree: true } }),
      ].map((x) => relaunch(x)!),
    ];
    const lines = items.map((p) => firstFit(powerRowTexts(p), w));
    for (const l of lines) {
      expect(textWidth(l)).toBeLessThanOrEqual(w);
      expect(l.endsWith('.')).toBe(false);
    }
    expect(lines).toEqual([
      'SWEEP  READY',
      'SWEEP  NOT RESEARCHED',
      'SWEEP  NO POWERED COMMS',
      'SWEEP  ELIMINATED',
      'SWEEP  READY IN 0:59',
      'RELAUNCH  $2,500 St150',
      'RELAUNCH  OPENS AT 10:00',
      'RELAUNCH  LAUNCH IN 0:20',
      'RELAUNCH  LANDING IN 0:10',
      'RELAUNCH  READY IN 10:00',
      'RELAUNCH  NEEDS $2,500',
      'RELAUNCH  NEEDS St150',
      'CORE RELAUNCH  NO CORE',
      'RELAUNCH  AFTER GRACE',
      'CORE RELAUNCH  READY',
    ]);
  });
});

describe('SPC powers: quick build letters (B, then S / L)', () => {
  it('with the SPC tab open, S aims Sweep and L a Relaunch; elsewhere the letters build as before', () => {
    const f = inputSetup({ controller: true });
    const v = f.client.view!;
    const comms = struct(77, 'comms_array', { tx: 30, ty: 4 });
    v.structures.push(comms);
    f.client.structures.set(comms.id, comms);
    v.you.upgrades = ['sweep'];
    v.you.sweepReadyTick = 0;
    v.phase = 'live';
    (v as { matchSec: number }).matchSec = 900;
    v.you.cash = 10_000_000;
    v.you.materials.steel = 1_000_000;
    f.st.sidebar.tab = 'SPC';
    f.client.intents.emit({ t: 'QuickBuild', letter: 's' });
    expect(f.st.mode).toBe('aim');
    expect(f.st.aim?.kind).toBe('sweep');
    f.client.intents.emit({ t: 'SetMode', mode: 'normal' });
    f.client.intents.emit({ t: 'QuickBuild', letter: 'L' });
    expect(f.st.aim?.kind).toBe('relaunch');
    f.client.intents.emit({ t: 'SetMode', mode: 'normal' });
    // A power that can't be used now does nothing (no aim, no build).
    v.you.sweepReadyTick = v.tick + 100;
    f.client.intents.emit({ t: 'QuickBuild', letter: 'S' });
    expect(f.st.mode).toBe('normal');
    expect(f.st.placement).toBeNull();
  });
});
