// Player commands (§22.2). Every command is validated by the sim before it is applied (ownership,
// cost, tech, placement, cooldowns, target visibility). Units/targets are entity ids.
import type { MaterialId } from '../data/types';
import type { QueueCategory, Stance } from './types';

export interface PlanSpec {
  def: string;
  tx: number;
  ty: number;
  rot: number;
}

export type Command =
  // Unit orders (CMD)
  | { t: 'move'; units: number[]; x: number; y: number; queue?: boolean; attackMove?: boolean; force?: boolean; formation?: boolean }
  | { t: 'attack'; units: number[]; target: number; queue?: boolean; force?: boolean }
  | { t: 'attack_ground'; units: number[]; x: number; y: number; queue?: boolean }
  | { t: 'stop'; units: number[] }
  | { t: 'stance'; units: number[]; stance: Stance }
  | { t: 'guard'; units: number[]; target: number; queue?: boolean }
  | { t: 'patrol'; units: number[]; x: number; y: number; queue?: boolean }
  | { t: 'capture'; units: number[]; target: number; queue?: boolean }
  | { t: 'harvest'; units: number[]; tile: number }
  | { t: 'enter'; units: number[]; target: number }
  /** Hurt units go to a Repair Depot (aircraft also to an Airpad) and stay until they are whole. */
  | { t: 'repair'; units: number[]; target: number; queue?: boolean }
  | { t: 'unload'; unit: number; x: number; y: number }
  | { t: 'deploy'; units: number[]; queue?: boolean }
  | { t: 'ability'; units: number[]; ability: string; x?: number; y?: number; target?: number }
  | { t: 'claim'; units: number[]; target: number }
  // Commander (CMDR_INPUT)
  | { t: 'cmdr'; fx: number; fy: number; boost: boolean; priority?: number; mineTile?: number; fireX?: number | null; fireY?: number | null; assist?: boolean }
  | { t: 'cmdr_ability'; slot: 'Q' | 'E' | 'T'; x?: number; y?: number; target?: number }
  | { t: 'respawn_at'; structure: number }
  // Building (PLAN_ADD / PLAN_REMOVE / PLAN_SHIFT / DECONSTRUCT / SELL)
  | { t: 'plan_add'; plans: PlanSpec[] }
  | { t: 'plan_remove'; ids: number[] }
  | { t: 'plan_shift'; ids: number[]; dx: number; dy: number }
  | { t: 'sell'; ids: number[] }
  | { t: 'rebuild_all' }
  // Structure config (STRUCT_CONFIG)
  | { t: 'config'; ids: number[]; key: 'on' | 'priority' | 'coolant' | 'waterBoost' | 'targeting' | 'repairing'; value: any }
  | { t: 'link'; a: number; b: number; unlink?: boolean }
  // Production (PRODUCE / PRODUCE_CANCEL / SET_RALLY / SET_PRIMARY / UPGRADE)
  | { t: 'produce'; def: string; count: number }
  | { t: 'produce_cancel'; def: string; count: number }
  | { t: 'maintain'; def: string; count: number }
  | { t: 'queue_pause'; cat: QueueCategory; paused: boolean }
  | { t: 'rally'; ids: number[]; x: number; y: number; target?: number }
  | { t: 'primary'; id: number }
  /** What one of your buildings can do when told to (`StructureDef.ability`). */
  | { t: 'struct_ability'; id: number }
  | { t: 'upgrade'; upgrade: string; id?: number }
  // BR & specials
  | { t: 'superweapon_fire'; x: number; y: number; amount?: number }
  | { t: 'superweapon_load'; amount: number }
  | { t: 'relic_use'; slot: 0 | 1; x?: number; y?: number; player?: number }
  | { t: 'relaunch'; x: number; y: number }
  | { t: 'exchange'; material: MaterialId; amount: number; buy: boolean }
  | { t: 'auto_buy'; on: boolean }
  | { t: 'contraband'; item: string; x?: number; y?: number; target?: number }
  | { t: 'contraband_buy'; item: string }
  | { t: 'fence'; slot: 0 | 1 }
  | { t: 'sweep'; x: number; y: number }
  | { t: 'drop_pick'; x: number; y: number }
  | { t: 'drop_lock' }
  | { t: 'ping_mark'; x: number; y: number }
  | { t: 'cash_transfer'; to: number; amount: number }
  | { t: 'control_group'; index: number; units: number[] }
  | { t: 'camera'; x: number; y: number }
  /** Once you're out (§13.10): watch this player; −1 = whoever comes first. */
  | { t: 'spectate'; player: number }
  /** Once you're out: the next Orbital Cache should land in this zone (sim/royale/vote.ts). */
  | { t: 'vote'; zone: number }
  | { t: 'chat'; text: string; team: boolean }
  | { t: 'surrender' }
  // Server only (never accepted from clients, net/sanitize.ts): socket dropped / came back (§22.4).
  | { t: 'presence'; connected: boolean };

export type CommandType = Command['t'];
