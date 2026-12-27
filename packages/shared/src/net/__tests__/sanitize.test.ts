// Gateway command sanitizer (§22.2 validation, §22.7).
import { describe, expect, it } from 'vitest';
import '../../data/factions';
import { allStructureDefs, allUnitDefs } from '../../data/registry';
import { UPGRADES } from '../../data/structures';
import { Rng } from '../../math/prng';
import type { Command } from '../../sim/commands';
import { cleanChat, sanitizeCommand } from '../sanitize';

declare function structuredClone<T>(v: T): T;

/** One well-formed example of every command a client may send. */
const GOOD: Command[] = [
  { t: 'move', units: [1, 2], x: 4096, y: 8192, queue: true, attackMove: false, force: false, formation: true },
  { t: 'attack', units: [3], target: 9, force: true },
  { t: 'attack_ground', units: [3], x: 0, y: 0 },
  { t: 'stop', units: [3] },
  { t: 'stance', units: [3, 4], stance: 'hold_fire' },
  { t: 'guard', units: [3], target: 7, queue: false },
  { t: 'patrol', units: [3], x: 100, y: 200 },
  { t: 'capture', units: [3], target: 7 },
  { t: 'harvest', units: [3], tile: 65535 },
  { t: 'enter', units: [3], target: 7 },
  { t: 'repair', units: [3, 4], target: 7, queue: true },
  { t: 'unload', unit: 3, x: 5, y: 6 },
  { t: 'deploy', units: [3] },
  { t: 'deploy', units: [3], queue: true },
  { t: 'ability', units: [3], ability: 'taunt', x: 1, y: 2, target: 0 },
  { t: 'claim', units: [3], target: 8 },
  { t: 'cmdr', fx: -1024, fy: 1024, boost: true, priority: 0, mineTile: -1, fireX: null, fireY: null, assist: true },
  { t: 'cmdr', fx: 0, fy: 0, boost: false },
  { t: 'cmdr_ability', slot: 'E', x: 4096, y: 4096 },
  { t: 'respawn_at', structure: 0 },
  { t: 'plan_add', plans: [{ def: 'barracks', tx: 10, ty: 12, rot: 0 }, { def: 'wall', tx: 11, ty: 12, rot: 1 }] },
  { t: 'plan_remove', ids: [5] },
  { t: 'plan_shift', ids: [5], dx: -1, dy: 2 },
  { t: 'sell', ids: [5] },
  { t: 'rebuild_all' },
  { t: 'config', ids: [5], key: 'on', value: false },
  { t: 'config', ids: [5], key: 'priority', value: 2 },
  { t: 'config', ids: [5], key: 'targeting', value: 'air' },
  { t: 'link', a: 5, b: 6, unlink: true },
  { t: 'produce', def: 'rifleman', count: 5 },
  { t: 'produce_cancel', def: 'rifleman', count: 1 },
  { t: 'maintain', def: 'spark_drone', count: 0 },
  { t: 'queue_pause', cat: 'vehicles', paused: true },
  { t: 'rally', ids: [5], x: 9, y: 9, target: 0 },
  { t: 'primary', id: 5 },
  { t: 'upgrade', upgrade: 'sweep', id: 5 },
  { t: 'superweapon_fire', x: 1, y: 1, amount: 3 },
  { t: 'superweapon_load', amount: 10 },
  { t: 'relic_use', slot: 1, x: 3, y: 4, player: 2 },
  { t: 'relaunch', x: 1, y: 1 },
  { t: 'exchange', material: 'copper', amount: 50, buy: true },
  { t: 'auto_buy', on: true },
  { t: 'contraband', item: 'smoke_bomb', x: 1, y: 1 },
  { t: 'contraband', item: 'sticky_mine', target: 7 },
  { t: 'contraband_buy', item: 'smoke_bomb' },
  { t: 'fence', slot: 1 },
  { t: 'struct_ability', id: 7 },
  { t: 'sweep', x: 1, y: 1 },
  { t: 'drop_pick', x: 1, y: 1 },
  { t: 'drop_lock' },
  { t: 'ping_mark', x: 1, y: 1 },
  { t: 'cash_transfer', to: 1, amount: 500 },
  { t: 'control_group', index: 9, units: [1, 2, 3] },
  { t: 'camera', x: 409600, y: 409600 },
  { t: 'spectate', player: 3 },
  { t: 'spectate', player: -1 },
  { t: 'vote', zone: 2 },
  { t: 'chat', text: 'gg', team: true },
  { t: 'surrender' },
];

describe('sanitizeCommand', () => {
  it('accepts every well-formed command unchanged', () => {
    for (const c of GOOD) expect(sanitizeCommand(structuredClone(c)), c.t).toEqual(c);
  });

  it('drops unknown fields and undefined optionals', () => {
    const got = sanitizeCommand({ t: 'stop', units: [1], evil: true, __proto__x: 1 });
    expect(got).toEqual({ t: 'stop', units: [1] });
    expect(sanitizeCommand({ t: 'move', units: [1], x: 1, y: 2, queue: undefined })).toEqual({ t: 'move', units: [1], x: 1, y: 2 });
  });

  it('rejects malformed commands', () => {
    const bad: unknown[] = [
      null,
      42,
      'move',
      [],
      { t: 'nope' },
      { t: 'presence', state: 'away' }, // server-only
      { t: 'move', units: [1], x: 1.5, y: 2 },
      { t: 'move', units: [1], x: NaN, y: 2 },
      { t: 'move', units: [1], x: Infinity, y: 2 },
      { t: 'move', units: [1], x: '1', y: 2 },
      { t: 'move', units: [0], x: 1, y: 2 },
      { t: 'move', units: [-3], x: 1, y: 2 },
      { t: 'move', units: 'all', x: 1, y: 2 },
      { t: 'move', units: Array.from({ length: 513 }, (_, i) => i + 1), x: 1, y: 2 },
      { t: 'move', units: [1], x: 2 ** 30, y: 2 },
      { t: 'move', units: [1], x: 1, y: 2, queue: 'yes' },
      { t: 'stance', units: [1], stance: 'berserk' },
      { t: 'cmdr', fx: 2000, fy: 0, boost: false },
      { t: 'cmdr', fx: 0, fy: 0 },
      { t: 'plan_add', plans: [] },
      { t: 'plan_add', plans: [{ def: 'Barracks!', tx: 1, ty: 1, rot: 0 }] },
      { t: 'plan_add', plans: [{ def: 'barracks', tx: 1, ty: 1, rot: 4 }] },
      { t: 'plan_add', plans: Array.from({ length: 65 }, () => ({ def: 'wall', tx: 1, ty: 1, rot: 0 })) },
      { t: 'config', ids: [1], key: 'on', value: 1 },
      { t: 'config', ids: [1], key: 'priority', value: 3 },
      { t: 'config', ids: [1], key: 'hp', value: 9999 },
      { t: 'produce', def: 'rifleman', count: 1000 },
      { t: 'exchange', material: 'gold', amount: 50, buy: true },
      { t: 'exchange', material: 'copper', amount: 0, buy: true },
      { t: 'contraband_buy', item: 'Smoke Bomb!' },
      { t: 'contraband_buy' },
      { t: 'fence', slot: 2 },
      { t: 'struct_ability' },
      { t: 'struct_ability', id: 'x' },
      { t: 'fence' },
      { t: 'auto_buy', on: 1 },
      { t: 'auto_buy' },
      { t: 'chat', text: '   ', team: false },
      { t: 'chat', text: 5, team: false },
      { t: 'control_group', index: 10, units: [] },
      { t: 'cash_transfer', to: 1, amount: -5 },
      { t: 'spectate', player: 64 },
      { t: 'spectate', player: -2 },
      { t: 'spectate' },
      { t: 'vote', zone: -1 },
      { t: 'vote', zone: 1.5 },
      { t: 'vote' },
    ];
    for (const b of bad) expect(sanitizeCommand(b), JSON.stringify(b)).toBeNull();
  });

  it('cleans chat text', () => {
    expect(cleanChat('  hi\u0000 there\u202e  ')).toBe('hi there');
    expect(cleanChat('a\nb\tc')).toBe('abc');
    expect(cleanChat('x'.repeat(500))).toHaveLength(200);
    expect(cleanChat('🚀'.repeat(300))).toBe('🚀'.repeat(200));
    expect(cleanChat('ok\ud800')).toBe('ok');
    expect(cleanChat('\u200b')).toBeNull();
    expect(sanitizeCommand({ t: 'chat', text: ' gg  wp ', team: false })).toEqual({ t: 'chat', text: 'gg wp', team: false });
  });

  it('never throws on random input (fuzz)', () => {
    const rng = Rng.stream(3, 'sanitize-fuzz');
    const types = [...new Set(GOOD.map((c) => c.t)), 'presence', 'x'];
    const leaf = (): unknown => {
      switch (rng.int(9)) {
        case 0:
          return rng.int(2000) - 1000;
        case 1:
          return rng.int(2) === 0;
        case 2:
          return null;
        case 3:
          return 'barracks';
        case 4:
          return [rng.int(10), rng.int(10)];
        case 5:
          return { def: 'wall', tx: rng.int(50), ty: rng.int(50), rot: rng.int(5) };
        case 6:
          return NaN;
        case 7:
          return undefined;
        default:
          return 'x'.repeat(rng.int(60));
      }
    };
    const keys = ['units', 'x', 'y', 'target', 'tile', 'unit', 'ability', 'fx', 'fy', 'boost', 'slot', 'plans', 'ids', 'key', 'value', 'def', 'count', 'cat', 'paused', 'amount', 'material', 'buy', 'text', 'team', 'index', 'to', 'structure', 'dx', 'dy', 'upgrade', 'item'];
    let accepted = 0;
    for (let i = 0; i < 20000; i++) {
      const c: Record<string, unknown> = { t: types[rng.int(types.length)] };
      for (const k of keys) if (rng.int(3) === 0) c[k] = leaf();
      const got = sanitizeCommand(c);
      if (got) accepted++;
    }
    expect(accepted).toBeGreaterThan(0);
  });

  it('accepts every def, upgrade and ability id the data defines', () => {
    const ids = new Set<string>();
    for (const d of allUnitDefs()) {
      ids.add(d.id);
      for (const a of d.abilities ?? []) ids.add(typeof a === 'string' ? a : a.id);
    }
    for (const d of allStructureDefs()) ids.add(d.id);
    for (const u of Object.keys(UPGRADES)) ids.add(u);
    for (const id of ids) {
      expect(sanitizeCommand({ t: 'produce', def: id, count: 1 }), id).not.toBeNull();
    }
    expect(ids.size).toBeGreaterThan(50);
  });
});
