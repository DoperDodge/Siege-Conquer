// Selection actions (D-CLIENT-30): the pure rules (game/actions.ts) on plain view data, then the controller's
// Unload / Config / Upgrade intents and the U key on the input fixture (real GameClient + GameController).
import '@fallpoint/shared';
import { CORE_TIERS, UPGRADES, type Command } from '@fallpoint/shared';
import { SF, UF, type PrivateState, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { describe, expect, it } from 'vitest';
import { CORE, setup as inputSetup } from '../../input/__tests__/helpers';
import { KeyboardAdapter, type KeyIn } from '../../input/keyboard';
import { canCoolant, canWaterBoost, insideCounts, selectionActions, selectionHasCargo, shortfall, type ActionWorld } from '../actions';

const SUB = 256;

function unit(id: number, owner: number, def: string, tx: number, ty: number, o: Partial<UnitView> = {}): UnitView {
  const rel = owner === 0 ? UF.OWN | (o.inside ? UF.INSIDE : UF.SELECTABLE) : UF.HOSTILE;
  return { id, owner, def, x: (tx * 16 + 8) * SUB, y: (ty * 16 + 8) * SUB, facing: 0, turret: 0, hp: 100, maxHp: 100, rank: 0, flags: rel, status: 0, target: 0, beam: 0, mineTile: -1, order: null, orderX: 0, orderY: 0, queued: 0, cargo: null, inside: 0, ...o };
}

function struct(id: number, owner: number, def: string, tx: number, ty: number, w: number, h: number, o: Partial<StructureView> = {}): StructureView {
  return { id, owner, def, tx, ty, w, h, rot: 0, state: 'active', progress: 1000, hp: 500, maxHp: 500, flags: owner === 0 ? SF.OWN : owner < 0 ? SF.NEUTRAL : SF.HOSTILE, target: 0, shield: 0, capture: 0, site: null, links: [], gridId: 1, satisfaction: 1000, rallyX: 0, rallyY: 0, rallyTarget: 0, ...o };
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
      ['water', true, { t: 'Config', key: 'waterBoost', ids: [64], on: false }],
    ]);
  });
});

// ------------------------------------------------------------------------------------------ controller
const SKY = 90;
const sent = (f: { transport: { sent: Command[] } }) => f.transport.sent.filter((c) => c.t !== 'cmdr');

/** The input fixture with a Skylifter (2 riflemen aboard) and an empty one, plus a turret and a drill. */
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
  for (const s of [struct(70, 0, 'spark', 34, 4, 1, 1), struct(71, 0, 'mechanical_drill', 36, 4, 2, 2, { flags: SF.OWN | SF.WATER_BOOST }), struct(72, -1, 'barracks', 40, 4, 2, 3)]) {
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
