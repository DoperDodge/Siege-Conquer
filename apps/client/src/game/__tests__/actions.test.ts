// Selection actions (D-CLIENT-30): the pure rules (game/actions.ts) on plain view data, then the controller's
// Unload / Config / Upgrade intents and the U key on the input fixture (real GameClient + GameController).
import '@fallpoint/shared';
import { CORE_TIERS, UPGRADES, structureDef, type Command } from '@fallpoint/shared';
import { SF, UF, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { CORE, setup as inputSetup } from '../../input/__tests__/helpers';
import { KeyboardAdapter, type KeyIn } from '../../input/keyboard';
import { canCoolant, canWaterBoost, insideCounts, isCrafter, nextPriority, nextTargeting, selectionActions, selectionHasCargo, shortfall, targetingModes, TARGETING_ORDER, type ActionWorld } from '../actions';

const SUB = 256;

function unit(id: number, owner: number, def: string, tx: number, ty: number, o: Partial<UnitView> = {}): UnitView {
  const rel = owner === 0 ? UF.OWN | (o.inside ? UF.INSIDE : UF.SELECTABLE) : UF.HOSTILE;
  return { id, owner, def, x: (tx * 16 + 8) * SUB, y: (ty * 16 + 8) * SUB, facing: 0, turret: 0, hp: 100, maxHp: 100, rank: 0, flags: rel, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0, cast: null, charge: -1, ...o };
}

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, o: Partial<StructureView> = {}): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 500, maxHp: 500, flags: owner === 0 ? SF.OWN : owner < 0 ? SF.NEUTRAL : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, holder: -1, men: 0, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, priority: 1, targeting: 'nearest', ...o };
}

const CORE_ID = 50;

/** You (player 0) with a Core; `units` / `structures` are added to the view and the lookups. */
function world(o: { units?: UnitView[]; structures?: StructureView[]; you?: Partial<PrivateState> } = {}): ActionWorld & { view: ViewSnapshot; structures: Map<number, StructureView> } {
  const structures = [struct(CORE_ID, 0, 'core', 4, 4, 4, 4), ...(o.structures ?? [])];
  const units = o.units ?? [];
  const you = { coreId: CORE_ID, coreTier: 1, coreUpgrade: null, cash: 100_000_000, materials: { copper: 5_000_000, steel: 5_000_000, silicon: 5_000_000, circuits: 5_000_000, aetherite: 5_000_000, water: 100_000 }, upgrades: [], relaunch: null, ...o.you } as unknown as PrivateState;
  const view = { tick: 100, phase: 'live', units, structures, you } as unknown as ViewSnapshot;
  return { view, me: 0, units: new Map(units.map((u) => [u.id, u])), structures: new Map(structures.map((s) => [s.id, s])) };
}

describe('selection actions: Unload (§11.9)', () => {
  it('offers Unload for a loaded transport with the passenger count, and refuses an empty one', () => {
    const w = world({
      units: [unit(10, 0, 'skylifter', 8, 8), unit(11, 0, 'rifleman', 8, 8, { inside: 10 }), unit(12, 0, 'rifleman', 8, 8, { inside: 10 }), unit(13, 0, 'skylifter', 9, 9), unit(14, 0, 'rifleman', 12, 12)],
    });
    const [a] = selectionActions(w, [10, 14]);
    expect(a).toMatchObject({ kind: 'unload', transport: true, count: 2, capacity: 8, reason: '', intent: { t: 'Unload', ids: [10] } });
    const [empty] = selectionActions(w, [13]);
    expect(empty).toMatchObject({ kind: 'unload', count: 0, reason: 'NOBODY ABOARD' });
    // Plain units have nothing to offer.
    expect(selectionActions(w, [14])).toEqual([]);
    expect(insideCounts(w, [10, 13])).toEqual(new Map([[10, 2], [13, 0]]));
    expect(selectionHasCargo(w, [10])).toBe(true);
    expect(selectionHasCargo(w, [13, 14])).toBe(false);
  });

  it("counts only your own passengers, and lets you empty a building your infantry garrison (even a neutral one)", () => {
    const w = world({
      structures: [struct(70, -1, 'barracks', 20, 20, 2, 3)],
      units: [unit(11, 0, 'rifleman', 20, 20, { inside: 70 }), unit(12, 1, 'rifleman', 20, 20, { inside: 70 })],
    });
    const [a] = selectionActions(w, [70]);
    expect(a).toMatchObject({ kind: 'unload', transport: false, count: 1, intent: { t: 'Unload', ids: [70] } });
    expect(selectionHasCargo(w, [70])).toBe(true);
  });
});

describe('selection actions: Core upgrade (§9.3)', () => {
  it('needs a Tech Lab for T2, shows the cost, and builds as you pay', () => {
    const blocked = world();
    const [a] = selectionActions(blocked, [CORE_ID]);
    expect(a).toMatchObject({ kind: 'core', tier: 2, label: 'UPGRADE', reason: 'REQUIRES TECH LAB', intent: { t: 'Upgrade', upgrade: 'core' } });
    expect(a.cost).toEqual(CORE_TIERS[2].upgradeCost);
    const ok = world({ structures: [struct(60, 0, 'tech_lab', 12, 4, 3, 3)] });
    // Can afford it: the short line says what T2 brings.
    expect(selectionActions(ok, [CORE_ID])[0]).toMatchObject({ kind: 'core', reason: '', note: '', brief: 'T2: 12,000 HP, SUPPLY 120, 6 DRONES' });
    // A lab still being built doesn't count.
    const building = world({ structures: [struct(60, 0, 'tech_lab', 12, 4, 3, 3, { state: 'building' })] });
    expect(selectionActions(building, [CORE_ID])[0].reason).toBe('REQUIRES TECH LAB');
    // Broke: still allowed (it pays per tick), with a hint.
    const broke = world({ structures: [struct(60, 0, 'tech_lab', 12, 4, 3, 3)], you: { cash: 10_000 } });
    expect(selectionActions(broke, [CORE_ID])[0]).toMatchObject({ reason: '', note: 'SHORT ON FUNDS: PAYS AS IT BUILDS', brief: 'SHORT ON FUNDS: PAYS AS IT BUILDS' });
  });

  it('T3 needs an Advanced Lab; at T3 there is nothing left; a running upgrade offers Cancel with its progress', () => {
    const t2 = world({ structures: [struct(60, 0, 'tech_lab', 12, 4, 3, 3)], you: { coreTier: 2 } });
    expect(selectionActions(t2, [CORE_ID])[0]).toMatchObject({ kind: 'core', tier: 3, reason: 'REQUIRES ADVANCED LAB' });
    expect(selectionActions(world({ you: { coreTier: 3 } }), [CORE_ID])).toEqual([]);
    const running = world({ you: { coreUpgrade: { toTier: 2, progress: 450 } } });
    expect(selectionActions(running, [CORE_ID])[0]).toMatchObject({ kind: 'core_cancel', tier: 2, label: 'CANCEL', progress: 0.45, intent: { t: 'Upgrade', upgrade: 'core_cancel' } });
    // Not while the Core itself is still unbuilt, and never for someone else's Core.
    const w = world();
    w.structures.set(CORE_ID, { ...w.structures.get(CORE_ID)!, state: 'building' });
    expect(selectionActions(w, [CORE_ID])[0].reason).toBe('CORE NOT READY');
    const enemy = world({ structures: [struct(80, 1, 'core', 40, 40, 4, 4)] });
    expect(selectionActions(enemy, [80])).toEqual([]);
  });
});

describe('selection actions: the Exchange (§8.8)', () => {
  it('offers its trade window once it stands, to its owner', () => {
    const at = (owner: number, state: StructureView['state'] = 'active', def = 'exchange') => selectionActions(world({ structures: [struct(60, owner, def, 12, 4, 2, 2, { state })] }), [60]);
    expect(at(0)).toHaveLength(1);
    expect(at(0)[0]).toMatchObject({ kind: 'trade', label: 'TRADE', title: 'EXCHANGE', reason: '', intent: { t: 'Trade' } });
    expect(at(0, 'active', 'black_market')[0]).toMatchObject({ kind: 'trade', label: 'TRADE', title: 'BLACK MARKET', reason: '', intent: { t: 'Trade' } });
    expect(at(0, 'building')[0]).toMatchObject({ kind: 'trade', reason: 'NOT BUILT YET' });
    expect(at(0, 'plan')).toEqual([]);
    expect(at(1)).toEqual([]);
  });
});

describe('selection actions: research', () => {
  const lab = struct(60, 0, 'tech_lab', 12, 4, 3, 3);

  it('lists what the Comms Array can research, minus what you have, with tech and cost checks', () => {
    const w = world({ structures: [lab, struct(61, 0, 'comms_array', 16, 4, 2, 2)] });
    const acts = selectionActions(w, [61]);
    expect(acts.map((a) => a.key)).toEqual(['research:sweep', 'research:detection_suite']);
    expect(acts[0]).toMatchObject({ label: 'SWEEP', reason: '', cost: UPGRADES.sweep.cost, brief: UPGRADES.sweep.brief.toUpperCase(), intent: { t: 'Upgrade', upgrade: 'sweep', id: 61 } });
    w.view.you.upgrades = ['sweep'];
    expect(selectionActions(w, [61]).map((a) => a.key)).toEqual(['research:detection_suite']);
    const noLab = world({ structures: [struct(61, 0, 'comms_array', 16, 4, 2, 2)] });
    expect(selectionActions(noLab, [61])[0].reason).toBe('REQUIRES TECH LAB');
    const poor = world({ structures: [lab, struct(61, 0, 'comms_array', 16, 4, 2, 2)], you: { cash: 700_000 } });
    expect(selectionActions(poor, [61]).map((a) => a.reason)).toEqual(['NEEDS $1,000', 'NEEDS $800']);
  });

  it('Deep Scan on the Locator Array needs an Advanced Lab; short materials are named', () => {
    const w = world({ structures: [lab, struct(62, 0, 'locator_array', 20, 4, 3, 3)], you: { materials: { silicon: 10_000 } as PrivateState['materials'] } });
    const acts = selectionActions(w, [62]);
    expect(acts.map((a) => [a.label, a.reason])).toEqual([
      ['PHASED', 'NEEDS 40 SILICON'],
      ['DEEP SCAN', 'REQUIRES ADVANCED LAB'],
    ]);
    expect(shortfall(w.view, { cash: 1, materials: { silicon: 40 } })).toBe('NEEDS 40 SILICON');
    // Costs are whole units; your cash and stores are milli-units, as in the server's canAfford.
    expect(shortfall(world({ you: { cash: 800_000 } }).view, { cash: 800 })).toBe('');
    expect(shortfall(world({ you: { cash: 799_999 } }).view, { cash: 800 })).toBe('NEEDS $800');
    expect(shortfall(world({ you: { materials: { silicon: 40_000 } as PrivateState['materials'] } }).view, { materials: { silicon: 40 } })).toBe('');
    // Auto-buy (D-ECON-13) turns what you lack into money; what nobody sells stays missing.
    const you = { cash: 1_000_000, materials: { copper: 10_000 } as PrivateState['materials'], autoBuy: true, trade: { at: 'exchange', sell: {}, buy: { copper: 1500 } } };
    const v = world({ you }).view;
    expect(shortfall(v, { cash: 955, materials: { copper: 40 } })).toBe('');
    expect(shortfall(v, { cash: 956, materials: { copper: 40 } })).toBe('NEEDS $1,001');
    expect(shortfall(v, { cash: 900, materials: { copper: 40, aetherite: 5 } })).toBe('NEEDS 5 AETHERITE');
  });
});

describe('selection actions: water toggles (§8.3, §8.9)', () => {
  it('turrets get Coolant, drills get Water Boost; pumps, special-tile extractors and walls get neither', () => {
    expect(canCoolant('spark')).toBe(true);
    expect(canCoolant('mechanical_drill')).toBe(false);
    expect(canWaterBoost('mechanical_drill')).toBe(true);
    expect(canWaterBoost('laser_drill')).toBe(true);
    for (const d of ['mechanical_pump', 'water_extractor', 'aether_extractor', 'copper_wall', 'spark']) expect(canWaterBoost(d)).toBe(false);
  });

  it('a toggle shows its state and sends the opposite; no stored water is a hint, not a block', () => {
    const w = world({ structures: [struct(63, 0, 'spark', 20, 20, 1, 1, { flags: SF.OWN | SF.COOLANT }), struct(64, 0, 'mechanical_drill', 22, 20, 2, 2)], you: { materials: {} as PrivateState['materials'] } });
    const [c] = selectionActions(w, [63]);
    expect(c).toMatchObject({ kind: 'coolant', on: true, reason: '', effect: '+30% FIRE RATE', intent: { t: 'Config', key: 'coolant', ids: [63], on: false } });
    expect(c).toMatchObject({ note: 'NO WATER', brief: 'BUILD A PUMP OR WATER EXTRACTOR' });
    const [b] = selectionActions(w, [64]);
    expect(b).toMatchObject({ kind: 'water', on: false, effect: '+50% OUTPUT', intent: { t: 'Config', key: 'waterBoost', ids: [64], on: true } });
    // With water stored: no hint, and the short line gives the effect and the water it uses.
    w.view.you.materials = { water: 5_000 } as PrivateState['materials'];
    expect(selectionActions(w, [63])[0]).toMatchObject({ note: '', brief: '+30% FIRE RATE, 0.5 WATER/S' });
  });

  it('a group of structures gets one toggle per kind over the eligible ones (on only when all are)', () => {
    const w = world({
      structures: [
        struct(63, 0, 'spark', 20, 20, 1, 1, { flags: SF.OWN | SF.COOLANT }),
        struct(65, 0, 'arc_coil', 21, 20, 1, 1),
        struct(64, 0, 'mechanical_drill', 22, 20, 2, 2, { flags: SF.OWN | SF.WATER_BOOST }),
        struct(66, 0, 'copper_wall', 25, 20, 1, 1),
        struct(67, 1, 'spark', 30, 20, 1, 1),
      ],
    });
    const acts = selectionActions(w, [63, 65, 64, 66, 67]);
    expect(acts.map((a) => [a.kind, a.on, a.intent])).toEqual([
      ['coolant', false, { t: 'Config', key: 'coolant', ids: [63, 65], on: true }],
      ['targeting', false, { t: 'Config', key: 'targeting', ids: [63, 65], value: 'strongest' }],
      ['water', true, { t: 'Config', key: 'waterBoost', ids: [64], on: false }],
    ]);
  });
});

describe('selection actions: crafter power and priority, turret targeting (§8.5.4, §10.2)', () => {
  it('crafters are the structures with a recipe', () => {
    for (const d of ['silicon_smelter', 'foundry', 'vulcanizer', 'circuit_fab', 'recycler']) expect(isCrafter(d)).toBe(true);
    for (const d of ['mechanical_drill', 'spark', 'core', 'point_defense', 'no_such_def']) expect(isCrafter(d)).toBe(false);
  });

  it('the targeting cycle keeps only modes that change what the turrets pick', () => {
    const ground = TARGETING_ORDER.slice(0, 5);
    expect(ground).toEqual(['nearest', 'strongest', 'weakest', 'infantry', 'vehicles']);
    expect(targetingModes(['spark'])).toEqual(ground);
    expect(targetingModes(['railgun', 'arc_coil'])).toEqual(ground);
    // Flak only ever sees aircraft: Air First would change nothing, nor would Infantry / Vehicles First.
    expect(targetingModes(['flak_array'])).toEqual(['nearest', 'strongest', 'weakest']);
    expect(targetingModes(['flak_array', 'spark'])).toEqual(ground);
    // The Pulse Laser hits both, so Air First means something.
    expect(targetingModes(['pulse_laser'])).toEqual([...TARGETING_ORDER]);
    expect(targetingModes(['flak_array', 'pulse_laser'])).toEqual([...TARGETING_ORDER]);
    // Stepping wraps, and a mode that isn't offered steps to the first.
    expect(nextTargeting('nearest', ground)).toBe('strongest');
    expect(nextTargeting('vehicles', ground)).toBe('nearest');
    expect(nextTargeting('air', ground)).toBe('nearest');
    expect(nextTargeting('vehicles')).toBe('air');
    // Priority steps Normal → High → Low → Normal.
    expect([1, 2, 0].map(nextPriority)).toEqual([2, 0, 1]);
  });

  it('a crafter gets POWER (sends the opposite) and PRIORITY (shows the setting, sends the next)', () => {
    const w = world({ structures: [struct(80, 0, 'silicon_smelter', 20, 20, 2, 2), struct(81, 0, 'foundry', 23, 20, 2, 2, { flags: SF.OWN | SF.OFF, priority: 2 })] });
    const [p, q] = selectionActions(w, [80]);
    expect(p).toMatchObject({ kind: 'power', key: 'power', label: 'POWER', on: true, reason: '', brief: 'SHUT DOWN TO FREE ITS POWER', intent: { t: 'Config', key: 'on', ids: [80], on: false } });
    expect(q).toMatchObject({ kind: 'priority', key: 'priority', label: 'PRIORITY', value: 'NORMAL', next: 'HIGH', brief: 'HIGH GETS SCARCE INPUTS FIRST', intent: { t: 'Config', key: 'priority', ids: [80], value: 2 } });
    const [off, high] = selectionActions(w, [81]);
    expect(off).toMatchObject({ on: false, brief: 'NOT CRAFTING WHILE SHUT DOWN', intent: { on: true } });
    expect(high).toMatchObject({ value: 'HIGH', next: 'LOW', intent: { value: 0 } });
    expect(selectionActions(w, [80, 81]).map((a) => a.kind)).toEqual(['power', 'priority']);
  });

  it('a turret gets TARGET after COOLANT; the cycle skips modes that mean nothing for it', () => {
    const w = world({
      structures: [
        struct(82, 0, 'spark', 20, 20, 1, 1),
        struct(83, 0, 'flak_array', 22, 20, 2, 2, { targeting: 'weakest' }),
        struct(84, 0, 'pulse_laser', 25, 20, 2, 2, { targeting: 'vehicles' }),
        struct(85, 0, 'point_defense', 28, 20, 1, 1),
      ],
    });
    expect(selectionActions(w, [82]).map((a) => a.kind)).toEqual(['coolant', 'targeting']);
    expect(selectionActions(w, [82])[1]).toMatchObject({ label: 'TARGET', value: 'NEAREST', next: 'STRONGEST', brief: 'NEXT: STRONGEST', intent: { t: 'Config', key: 'targeting', ids: [82], value: 'strongest' } });
    expect(selectionActions(w, [83])[1]).toMatchObject({ value: 'WEAKEST', next: 'NEAREST', intent: { value: 'nearest' } });
    expect(selectionActions(w, [84])[1]).toMatchObject({ value: 'VEHICLES FIRST', next: 'AIR FIRST', intent: { value: 'air' } });
    // Point Defense shoots projectiles, not targets: no TARGET (the sim's turret targeting never reads it).
    expect(selectionActions(w, [85])).toEqual([]);
  });

  it('a group steps on from the first one and shows MIXED when they differ; only own, built structures count', () => {
    const w = world({
      structures: [
        struct(80, 0, 'silicon_smelter', 20, 20, 2, 2),
        struct(81, 0, 'foundry', 23, 20, 2, 2, { flags: SF.OWN | SF.OFF, priority: 0 }),
        struct(86, 0, 'vulcanizer', 26, 20, 2, 2, { state: 'plan' }),
        struct(87, 1, 'foundry', 30, 20, 2, 2),
        struct(82, 0, 'spark', 34, 20, 1, 1),
        struct(83, 0, 'flak_array', 36, 20, 2, 2, { targeting: 'air' }),
      ],
    });
    const acts = selectionActions(w, [80, 81, 86, 87, 82, 83]);
    expect(acts.map((a) => [a.kind, a.on, a.value, a.intent])).toEqual([
      ['coolant', false, '', { t: 'Config', key: 'coolant', ids: [82, 83], on: true }],
      ['targeting', false, 'MIXED', { t: 'Config', key: 'targeting', ids: [82, 83], value: 'strongest' }],
      ['power', false, '', { t: 'Config', key: 'on', ids: [80, 81], on: true }],
      ['priority', false, 'MIXED', { t: 'Config', key: 'priority', ids: [80, 81], value: 2 }],
    ]);
  });

  it("an enemy crafter or turret offers nothing", () => {
    const w = world({ structures: [struct(87, 1, 'foundry', 30, 20, 2, 2), struct(88, 1, 'spark', 34, 20, 1, 1)] });
    expect(selectionActions(w, [87])).toEqual([]);
    expect(selectionActions(w, [88])).toEqual([]);
  });
});

describe('selection actions: Discharge (§15.5)', () => {
  const bank = (id: number, o: Partial<StructureView> = {}) => struct(id, 0, 'capacitor_bank', 20 + 4 * (id - 70), 20, 3, 3, o);
  /** At tick 100, with so much in the banks 70, 71, …, and their cooldowns up at those ticks. */
  const banks = (pu: number[], ready: number[] = [], o: Partial<StructureView> = {}, phase = 'live') => {
    const w = world({
      structures: pu.map((_, i) => bank(70 + i, o)),
      you: { alive: true, charge: Object.fromEntries(pu.map((n, i) => [70 + i, n])), abilityReady: Object.fromEntries(ready.map((t, i) => [70 + i, { discharge: t }])) },
    });
    w.view.phase = phase as ViewSnapshot['phase'];
    return selectionActions(w, pu.map((_, i) => 70 + i));
  };

  it('is there with enough in the bank, and says what it does', () => {
    const all = banks([12_300]);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ kind: 'ability', key: 'ability:discharge', label: 'DISCHARGE', reason: '', cooldown: 0, value: 'READY', count: 12_300, capacity: 20_000, brief: 'EMP WITHIN 8 TILES FOR 5 S', intent: { t: 'StructAbility', ids: [70] } });
    expect(all[0].desc).toBe(structureDef('capacitor_bank').ability!.desc);
    expect(banks([5000])[0].reason).toBe('');
  });

  it('or why it cannot go off, and how much longer', () => {
    expect(banks([4900])[0]).toMatchObject({ reason: 'NEEDS 5,000 PU', brief: 'NEEDS 5,000 PU', cooldown: 0, count: 4900, intent: { t: 'StructAbility', ids: [] } });
    // 60 s = 1,200 ticks, 900 of them to go: whatever is in it by now.
    for (const pu of [0, 9000]) expect(banks([pu], [1000])[0]).toMatchObject({ reason: 'READY IN 0:45', brief: 'READY IN 0:45', cooldown: 0.75, count: pu });
    expect(banks([9000], [100])[0]).toMatchObject({ reason: '', cooldown: 0 });
    expect(banks([9000], [], { flags: SF.OWN | SF.DISABLED })[0].reason).toBe('OUT BY AN EMP');
    expect(banks([9000], [], { state: 'building' })[0].reason).toBe('NOT BUILT YET');
    expect(banks([9000], [], {}, 'grace')[0].reason).toBe('WEAPONS FREE FIRST');
    // Not while it is only planned, and never somebody else's.
    expect(banks([9000], [], { state: 'plan' })).toEqual([]);
    expect(banks([9000], [], { owner: 1, flags: SF.HOSTILE })).toEqual([]);
  });

  it('several banks: all of them that can', () => {
    expect(banks([9000, 200, 20_000], [0, 0, 0])[0]).toMatchObject({ reason: '', value: '2 OF 3 READY', capacity: 0, intent: { t: 'StructAbility', ids: [70, 72] } });
    expect(banks([9000, 9000])[0].value).toBe('2 OF 2 READY');
    // None of them: what the one says that has the shortest wait.
    expect(banks([9000, 9000], [1000, 400])[0]).toMatchObject({ reason: 'READY IN 0:15', cooldown: 0.25, intent: { t: 'StructAbility', ids: [] } });
    expect(banks([100, 4000])[0].reason).toBe('NEEDS 5,000 PU');
    expect(banks([9000, 100], [1000])[0].reason).toBe('READY IN 0:45');
    // Beside another kind of building, too.
    const w = world({ structures: [bank(70), struct(80, 0, 'spark', 40, 4, 1, 1)], you: { alive: true, charge: { 70: 9000 }, abilityReady: {} } });
    expect(selectionActions(w, [80, 70]).map((a) => a.key)).toEqual(['ability:discharge', 'coolant', 'targeting']);
    expect(selectionActions(w, [80, 70])[0]).toMatchObject({ value: 'READY', count: 9000, intent: { ids: [70] } });
  });
});

// ------------------------------------------------------------------------------------------ controller
const SKY = 90;
const sent = (f: { transport: { sent: Command[] } }) => f.transport.sent.filter((c) => c.t !== 'cmdr');

/** The input fixture with a Skylifter (2 riflemen aboard) and an empty one, plus a turret, a drill and a crafter. */
function fixture() {
  const f = inputSetup({ controller: true });
  const v = f.client.view!;
  const add = (u: UnitView) => {
    v.units.push(u);
    f.client.units.set(u.id, u);
  };
  add(unit(SKY, 0, 'skylifter', 30, 10));
  add(unit(91, 0, 'rifleman', 30, 10, { inside: SKY }));
  add(unit(92, 0, 'rifleman', 30, 10, { inside: SKY }));
  add(unit(93, 0, 'skylifter', 32, 10));
  for (const s of [struct(70, 0, 'spark', 34, 4, 1, 1), struct(71, 0, 'mechanical_drill', 36, 4, 2, 2, { flags: SF.OWN | SF.WATER_BOOST }), struct(72, -1, 'barracks', 40, 4, 2, 3), struct(73, 0, 'silicon_smelter', 44, 4, 2, 2)]) {
    v.structures.push(s);
    f.client.structures.set(s.id, s);
  }
  add(unit(94, 0, 'rifleman', 40, 4, { inside: 72 }));
  return f;
}

describe('controller: Unload, Config, Upgrade (D-CLIENT-30)', () => {
  it('Unload lets out the loaded transports where they are, and a garrison at its centre', () => {
    const f = fixture();
    f.client.intents.emit({ t: 'Select', id: SKY });
    f.client.intents.emit({ t: 'Select', id: 93, add: true });
    f.client.intents.emit({ t: 'Unload' });
    const sky = f.client.units.get(SKY)!;
    expect(sent(f)).toEqual([{ t: 'unload', unit: SKY, x: sky.x, y: sky.y }]);
    f.transport.sent.length = 0;
    f.client.intents.emit({ t: 'Unload', ids: [72] });
    expect(sent(f)).toEqual([{ t: 'unload', unit: 72, x: (40 * 16 + 16) * SUB, y: (4 * 16 + 24) * SUB }]);
  });

  it('Config toggles only eligible structures, on unless all already are', () => {
    const f = fixture();
    f.client.intents.emit({ t: 'Config', key: 'coolant', ids: [70, 71, CORE] });
    f.client.intents.emit({ t: 'Config', key: 'waterBoost', ids: [71] });
    f.client.intents.emit({ t: 'Config', key: 'waterBoost', ids: [71], on: true });
    f.client.intents.emit({ t: 'Config', key: 'coolant', ids: [CORE] });
    expect(sent(f)).toEqual([
      { t: 'config', ids: [70], key: 'coolant', value: true },
      { t: 'config', ids: [71], key: 'waterBoost', value: false },
      { t: 'config', ids: [71], key: 'waterBoost', value: true },
    ]);
  });

  it('Config: POWER and PRIORITY on crafters, TARGET on turrets; a cycle steps on from the first one (D-CLIENT-31)', () => {
    const f = fixture();
    f.client.intents.emit({ t: 'Config', key: 'on', ids: [73, 70] });
    f.client.intents.emit({ t: 'Config', key: 'priority', ids: [73] });
    f.client.intents.emit({ t: 'Config', key: 'priority', ids: [73], value: 0 });
    f.client.intents.emit({ t: 'Config', key: 'targeting', ids: [70, 71] });
    f.client.intents.emit({ t: 'Config', key: 'targeting', ids: [70], value: 'weakest' });
    // Not eligible: a turret has no power switch, a crafter no targeting.
    f.client.intents.emit({ t: 'Config', key: 'on', ids: [70] });
    f.client.intents.emit({ t: 'Config', key: 'targeting', ids: [73] });
    expect(sent(f)).toEqual([
      { t: 'config', ids: [73], key: 'on', value: false },
      { t: 'config', ids: [73], key: 'priority', value: 2 },
      { t: 'config', ids: [73], key: 'priority', value: 0 },
      { t: 'config', ids: [70], key: 'targeting', value: 'strongest' },
      { t: 'config', ids: [70], key: 'targeting', value: 'weakest' },
    ]);
    // A shut-down crafter is turned back on; the next priority follows the view.
    const smelter = f.client.structures.get(73)!;
    smelter.flags |= SF.OFF;
    smelter.priority = 2;
    f.transport.sent.length = 0;
    f.client.intents.emit({ t: 'Config', key: 'on', ids: [73] });
    f.client.intents.emit({ t: 'Config', key: 'priority', ids: [73] });
    expect(sent(f)).toEqual([
      { t: 'config', ids: [73], key: 'on', value: true },
      { t: 'config', ids: [73], key: 'priority', value: 0 },
    ]);
  });

  it('Upgrade sends the Core tier upgrade, its cancel and research on a host', () => {
    const f = fixture();
    f.client.intents.emit({ t: 'Upgrade', upgrade: 'core' });
    f.client.intents.emit({ t: 'Upgrade', upgrade: 'core_cancel' });
    f.client.intents.emit({ t: 'Upgrade', upgrade: 'sweep', id: 61 });
    expect(sent(f)).toEqual([
      { t: 'upgrade', upgrade: 'core' },
      { t: 'upgrade', upgrade: 'core_cancel' },
      { t: 'upgrade', upgrade: 'sweep', id: 61 },
    ]);
  });

  it('StructAbility tells the buildings; Z does it for the selected ones that can, unless there are units with a Z', () => {
    const f = fixture();
    const v = f.client.view!;
    const put = (s: StructureView) => {
      v.structures.push(s);
      f.client.structures.set(s.id, s);
    };
    for (const id of [80, 81]) put(struct(id, 0, 'capacitor_bank', 30 + 4 * (id - 80), 20, 3, 3));
    Object.assign(v, { phase: 'live' });
    Object.assign(v.you, { alive: true, charge: { 80: 9000, 81: 300 }, abilityReady: {} });
    f.client.intents.emit({ t: 'StructAbility', ids: [80, 81] });
    expect(sent(f)).toEqual([{ t: 'struct_ability', id: 80 }, { t: 'struct_ability', id: 81 }]);
    const z = (...ids: number[]) => {
      f.transport.sent.length = 0;
      ids.forEach((id, i) => f.client.intents.emit({ t: 'Select', id, add: i > 0 }));
      for (const hold of [true, false]) f.client.intents.emit({ t: 'Ability', slot: 'Z', x: 0, y: 0, hold });
      return sent(f);
    };
    expect(z(80, 81)).toEqual([{ t: 'struct_ability', id: 80 }]);
    expect(z(81)).toEqual([]);
    expect(z(70)).toEqual([]);
    f.client.intents.emit({ t: 'Select', id: 80 });
    f.transport.sent.length = 0;
    for (const slot of ['X', 'C'] as const) f.client.intents.emit({ t: 'Ability', slot, x: 0, y: 0 });
    expect(sent(f)).toEqual([]);
    // The panel's button and a key that acts at once say it without `hold`.
    f.client.intents.emit({ t: 'Ability', slot: 'Z' });
    expect(sent(f)).toEqual([{ t: 'struct_ability', id: 80 }]);
    expect(f.st.aim).toBeNull();
  });

  it('U unloads the selection; an empty transport sends nothing', () => {
    const f = fixture();
    const k = new KeyboardAdapter(f.ctx, { aim: () => false, abortDrag: () => false });
    const key = (code: string): KeyIn => ({ code, key: code.slice(3).toLowerCase(), repeat: false, shift: false, ctrl: false, alt: false, meta: false, typing: false, t: f.clock.t });
    const press = (code: string) => {
      k.keyDown(key(code));
      k.keyUp(key(code));
    };
    f.client.intents.emit({ t: 'Select', id: SKY });
    f.take();
    press('KeyU');
    expect(f.take().filter((i) => i.t === 'Unload')).toEqual([{ t: 'Unload' }]);
    expect(sent(f)[0]).toMatchObject({ t: 'unload', unit: SKY });
    f.transport.sent.length = 0;
    f.client.intents.emit({ t: 'Select', id: 93 });
    press('KeyU');
    expect(sent(f)).toEqual([]);
  });
});
