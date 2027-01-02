// Gateway-side command sanitizer (§22.2 "Validation", §22.7). Every command from a client passes
// through here before it reaches the match: the shape is checked against the Command union, numbers
// must be finite integers in range, arrays and strings are bounded, enums must be known, and a fresh
// object with only the known fields is returned. Game rules (ownership, cost, tech, placement,
// cooldowns, visibility) stay in the sim's handlers. Server-only commands are never accepted.

import { MATERIALS } from '../data/constants';
import { NET } from '../data/net';
import type { MaterialId } from '../data/types';
import type { Command, PlanSpec } from '../sim/commands';
import type { QueueCategory, Stance } from '../sim/types';
import { isPlainObject } from './values';

/** Sub-unit coordinates (a 2048-tile map is 2^23 sub-units across). */
const COORD_MAX = 1 << 24;
const ID_MAX = 0x7fffffff;
const TILE_MAX = 1 << 22;
const TILE_COORD_MAX = 4096;
const FLY_MAX = 1024;
const MAX_IDENT = 48;
const MAX_COUNT = 100;
const AMOUNT_MAX = 1_000_000_000;

const STANCES: readonly Stance[] = ['aggressive', 'guard', 'hold', 'hold_fire'];
const QUEUES: readonly QueueCategory[] = ['infantry', 'vehicles', 'aircraft', 'guardians', 'drones'];
const SLOTS = ['Q', 'E', 'T'] as const;
const CONFIG_KEYS = ['on', 'priority', 'coolant', 'waterBoost', 'targeting', 'repairing'] as const;
const TARGETING = ['nearest', 'strongest', 'weakest', 'infantry', 'vehicles', 'air'] as const;

/** Thrown internally on the first bad field. */
class Bad extends Error {}

function fail(): never {
  throw new Bad();
}

function int(v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail();
  return v === 0 ? 0 : v; // no −0
}

function optInt(v: unknown, min: number, max: number): number | undefined {
  return v === undefined ? undefined : int(v, min, max);
}

function coord(v: unknown): number {
  return int(v, -COORD_MAX, COORD_MAX);
}

function optCoord(v: unknown): number | undefined {
  return v === undefined ? undefined : coord(v);
}

function id(v: unknown): number {
  return int(v, 1, ID_MAX);
}

/** 0 means "none" where the command allows it (priority target, respawn at Core). */
function optRef(v: unknown): number | undefined {
  return v === undefined ? undefined : int(v, 0, ID_MAX);
}

function bool(v: unknown): boolean {
  if (typeof v !== 'boolean') fail();
  return v;
}

function optBool(v: unknown): boolean | undefined {
  return v === undefined ? undefined : bool(v);
}

function ids(v: unknown, max: number = NET.maxIdsPerCommand): number[] {
  if (!Array.isArray(v) || v.length > max) fail();
  const out: number[] = new Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = id(v[i]);
  return out;
}

function ident(v: unknown): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_IDENT) fail();
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 45)) fail();
  }
  return v;
}

function oneOf<T extends string>(v: unknown, set: readonly T[]): T {
  if (typeof v !== 'string' || !(set as readonly string[]).includes(v)) fail();
  return v as T;
}

/** Strip extra keys' undefined values so the command matches what a local client would send. */
function clean<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/**
 * Chat text: trimmed, control and format characters removed (including bidi overrides), at most
 * NET.maxChatChars characters. Empty → null.
 */
export function cleanChat(v: unknown, maxChars: number = NET.maxChatChars): string | null {
  if (typeof v !== 'string') return null;
  let s = '';
  for (const ch of v) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) continue;
    if ((c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff) continue;
    if (c >= 0xd800 && c <= 0xdfff) continue; // lone surrogate
    s += ch;
  }
  s = s.trim().replace(/\s+/g, ' ');
  const chars = Array.from(s);
  if (chars.length > maxChars) s = chars.slice(0, maxChars).join('');
  return s.length ? s : null;
}

function plans(v: unknown): PlanSpec[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > NET.maxPlansPerCommand) fail();
  return v.map((p) => {
    if (!isPlainObject(p)) fail();
    return { def: ident(p.def), tx: int(p.tx, 0, TILE_COORD_MAX), ty: int(p.ty, 0, TILE_COORD_MAX), rot: int(p.rot ?? 0, 0, 3) };
  });
}

function configValue(key: (typeof CONFIG_KEYS)[number], v: unknown): boolean | number | string {
  switch (key) {
    case 'priority':
      return int(v, 0, 2);
    case 'targeting':
      return oneOf(v, TARGETING);
    default:
      return bool(v);
  }
}

function build(c: Record<string, unknown>): Command {
  switch (c.t) {
    case 'move':
      return clean({ t: 'move', units: ids(c.units), x: coord(c.x), y: coord(c.y), queue: optBool(c.queue), attackMove: optBool(c.attackMove), force: optBool(c.force), formation: optBool(c.formation) });
    case 'attack':
      return clean({ t: 'attack', units: ids(c.units), target: id(c.target), queue: optBool(c.queue), force: optBool(c.force) });
    case 'attack_ground':
      return clean({ t: 'attack_ground', units: ids(c.units), x: coord(c.x), y: coord(c.y), queue: optBool(c.queue) });
    case 'stop':
      return { t: 'stop', units: ids(c.units) };
    case 'stance':
      return { t: 'stance', units: ids(c.units), stance: oneOf(c.stance, STANCES) };
    case 'guard':
      return clean({ t: 'guard', units: ids(c.units), target: id(c.target), queue: optBool(c.queue) });
    case 'patrol':
      return clean({ t: 'patrol', units: ids(c.units), x: coord(c.x), y: coord(c.y), queue: optBool(c.queue) });
    case 'capture':
      return clean({ t: 'capture', units: ids(c.units), target: id(c.target), queue: optBool(c.queue) });
    case 'harvest':
      return { t: 'harvest', units: ids(c.units), tile: int(c.tile, 0, TILE_MAX) };
    case 'enter':
      return { t: 'enter', units: ids(c.units), target: id(c.target) };
    case 'repair':
      return clean({ t: 'repair', units: ids(c.units), target: id(c.target), queue: optBool(c.queue) });
    case 'unload':
      return { t: 'unload', unit: id(c.unit), x: coord(c.x), y: coord(c.y) };
    case 'deploy':
      return clean({ t: 'deploy', units: ids(c.units), queue: optBool(c.queue) });
    case 'ability':
      return clean({ t: 'ability', units: ids(c.units), ability: ident(c.ability), x: optCoord(c.x), y: optCoord(c.y), target: optRef(c.target) });
    case 'claim':
      return { t: 'claim', units: ids(c.units), target: id(c.target) };
    case 'cmdr': {
      const fire = (v: unknown) => (v === undefined ? undefined : v === null ? null : coord(v));
      return clean({
        t: 'cmdr',
        fx: int(c.fx, -FLY_MAX, FLY_MAX),
        fy: int(c.fy, -FLY_MAX, FLY_MAX),
        boost: bool(c.boost),
        priority: optRef(c.priority),
        mineTile: optInt(c.mineTile, -1, TILE_MAX),
        fireX: fire(c.fireX),
        fireY: fire(c.fireY),
        assist: optBool(c.assist),
      });
    }
    case 'cmdr_ability':
      return clean({ t: 'cmdr_ability', slot: oneOf(c.slot, SLOTS), x: optCoord(c.x), y: optCoord(c.y), target: optRef(c.target) });
    case 'respawn_at':
      return { t: 'respawn_at', structure: int(c.structure, 0, ID_MAX) };
    case 'plan_add':
      return { t: 'plan_add', plans: plans(c.plans) };
    case 'plan_remove':
      return { t: 'plan_remove', ids: ids(c.ids) };
    case 'plan_shift':
      return { t: 'plan_shift', ids: ids(c.ids), dx: int(c.dx, -TILE_COORD_MAX, TILE_COORD_MAX), dy: int(c.dy, -TILE_COORD_MAX, TILE_COORD_MAX) };
    case 'sell':
      return { t: 'sell', ids: ids(c.ids) };
    case 'rebuild_all':
      return { t: 'rebuild_all' };
    case 'config': {
      const key = oneOf(c.key, CONFIG_KEYS);
      return { t: 'config', ids: ids(c.ids), key, value: configValue(key, c.value) };
    }
    case 'link':
      return clean({ t: 'link', a: id(c.a), b: id(c.b), unlink: optBool(c.unlink) });
    case 'produce':
    case 'produce_cancel':
    case 'maintain':
      return { t: c.t, def: ident(c.def), count: int(c.count, 0, MAX_COUNT) };
    case 'queue_pause':
      return { t: 'queue_pause', cat: oneOf(c.cat, QUEUES), paused: bool(c.paused) };
    case 'rally':
      return clean({ t: 'rally', ids: ids(c.ids), x: coord(c.x), y: coord(c.y), target: optRef(c.target) });
    case 'primary':
      return { t: 'primary', id: id(c.id) };
    case 'struct_ability':
      return { t: 'struct_ability', id: id(c.id) };
    case 'upgrade':
      return clean({ t: 'upgrade', upgrade: ident(c.upgrade), id: c.id === undefined ? undefined : id(c.id) });
    case 'superweapon_fire':
      return clean({ t: 'superweapon_fire', x: coord(c.x), y: coord(c.y), amount: optInt(c.amount, 0, AMOUNT_MAX) });
    case 'superweapon_load':
      return { t: 'superweapon_load', amount: int(c.amount, 0, AMOUNT_MAX) };
    case 'relic_use':
      return clean({ t: 'relic_use', slot: int(c.slot, 0, 1) as 0 | 1, x: optCoord(c.x), y: optCoord(c.y), player: optInt(c.player, 0, 63) });
    case 'relaunch':
      return { t: 'relaunch', x: coord(c.x), y: coord(c.y) };
    case 'exchange':
      return { t: 'exchange', material: oneOf(c.material, MATERIALS as readonly MaterialId[]), amount: int(c.amount, 1, AMOUNT_MAX), buy: bool(c.buy) };
    case 'auto_buy':
      return { t: 'auto_buy', on: bool(c.on) };
    case 'contraband':
      return clean({ t: 'contraband', item: ident(c.item), x: optCoord(c.x), y: optCoord(c.y), target: optRef(c.target) });
    case 'contraband_buy':
      return { t: 'contraband_buy', item: ident(c.item) };
    case 'fence':
      return { t: 'fence', slot: int(c.slot, 0, 1) as 0 | 1 };
    case 'sweep':
      return { t: 'sweep', x: coord(c.x), y: coord(c.y) };
    case 'drop_pick':
      return { t: 'drop_pick', x: coord(c.x), y: coord(c.y) };
    case 'drop_lock':
      return { t: 'drop_lock' };
    case 'ping_mark':
      return { t: 'ping_mark', x: coord(c.x), y: coord(c.y) };
    case 'cash_transfer':
      return { t: 'cash_transfer', to: int(c.to, 0, 63), amount: int(c.amount, 1, AMOUNT_MAX) };
    case 'control_group':
      return { t: 'control_group', index: int(c.index, 0, 9), units: ids(c.units) };
    case 'camera':
      return { t: 'camera', x: coord(c.x), y: coord(c.y) };
    case 'spectate':
      return { t: 'spectate', player: int(c.player, -1, 63) };
    case 'vote':
      return { t: 'vote', zone: int(c.zone, 0, 9) };
    case 'chat': {
      const text = cleanChat(c.text);
      if (text === null) fail();
      return { t: 'chat', text, team: bool(c.team) };
    }
    case 'surrender':
      return { t: 'surrender' };
    default:
      return fail(); // unknown or server-only
  }
}

/** A clean copy of a client command, or null if anything about it is malformed. */
export function sanitizeCommand(raw: unknown): Command | null {
  if (!isPlainObject(raw) || typeof raw.t !== 'string') return null;
  try {
    return build(raw);
  } catch (e) {
    if (e instanceof Bad) return null;
    throw e;
  }
}
