import type { DamageType, StatusApplication, WeaponDef } from './types';

export interface WeaponOpts {
  cooldownTicks?: number;
  air?: boolean;
  ground?: boolean;
  minRange?: number;
  splash?: number;
  projectile?: WeaponDef['projectile'];
  chain?: WeaponDef['chain'];
  onHit?: StatusApplication[];
  chargeTicks?: number;
  pierce?: boolean;
  melee?: boolean;
  everybody?: boolean;
  bonus?: WeaponDef['bonus'];
  /** Damage per shot given directly instead of computed from DPS. */
  perShot?: number;
}

/**
 * Build a WeaponDef from the DPS numbers used throughout the plan.
 * damage per shot = round(dps * cooldownTicks / 20).
 */
export function weapon(id: string, type: DamageType, dps: number, range: number, o: WeaponOpts = {}): WeaponDef {
  const cooldownTicks = o.cooldownTicks ?? 10;
  const damage = o.perShot ?? Math.max(1, Math.round((dps * cooldownTicks) / 20));
  return {
    id,
    damageType: type,
    damage,
    cooldownTicks,
    range,
    minRange: o.minRange,
    splashRadius: o.splash,
    targetsAir: o.air ?? false,
    targetsGround: o.ground ?? true,
    projectile: o.projectile,
    chain: o.chain,
    onHit: o.onHit,
    chargeTicks: o.chargeTicks,
    pierce: o.pierce,
    melee: o.melee,
    everybody: o.everybody,
    bonus: o.bonus,
  };
}

/** Weapon DPS (for tooltips/AI): damage * 20 / cooldown. */
export function weaponDps(w: WeaponDef): number {
  return (w.damage * 20) / w.cooldownTicks;
}
