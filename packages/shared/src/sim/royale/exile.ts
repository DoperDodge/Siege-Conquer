// Exile Protocol (§13.5) and salvage of derelicts (§13.4, §13.5).
//
// Exile: with the lobby toggle on, once per match and before 30:00 (S/M) · 45:00 (L) · 60:00 (XL), a Core that
// falls doesn't eliminate its owner while a Derelict Core site is still open. The killer's cut and the Core Vault
// happen as usual, the base turns Derelict and the Bank goes down with the Core; the commander (respawned once at
// the ruins if it was dead) has 90 s to channel 10 s at a Derelict Core site, which reboots there as a T1 Core with
// $1,500 + 30% of the materials held when the Core fell. Time running out or the commander dying = eliminated
// (D-BR-17).
//
// Salvage (automatic, like hover pickups; damage restarts it): a commander within 1 tile of a Derelict Core site
// channels 20 s → 300 steel + 100 circuits and the site is gone; within 1 tile of a Derelict structure, 4 s → 30%
// of the materials spent on it (D-BR-18).
import { DERELICT, EXILE, MATERIALS } from '../../data/constants';
import type { MaterialId } from '../../data/types';
import { MILLI, SUB_PER_TILE, secToTicks } from '../../math/fixed';
import { addMaterial } from '../resources';
import { swapCommanderTier } from '../systems/construction';
import { abandonBase, eliminate } from '../systems/matchflow';
import type { Player, Structure, Unit, World } from '../types';
import { giveMedals } from './medals';
import { NEUTRAL } from '../types';
import { addStructure, emit, markStructuresChanged, matchSec, removeStructure, spawnUnit, vox } from '../world';

const SUB = SUB_PER_TILE;

export function isDerelictCore(s: Structure): boolean {
  return s.site?.type === 'derelict_core' && !s.site.used;
}

function openDerelictCores(world: World): number {
  let n = 0;
  for (const s of world.structures.values()) if (isDerelictCore(s)) n++;
  return n;
}

/** The open Derelict Core site nearest to (x, y), or null. */
export function nearestDerelictCore(world: World, x: number, y: number): Structure | null {
  let best: Structure | null = null;
  let bd = 0;
  for (const s of world.structures.values()) {
    if (!isDerelictCore(s)) continue;
    const dx = s.x - x;
    const dy = s.y - y;
    const d = dx * dx + dy * dy;
    if (!best || d < bd) {
      best = s;
      bd = d;
    }
  }
  return best;
}

/** Would this player go into Exile if their Core fell now? */
export function exileAvailable(world: World, p: Player): boolean {
  if (!world.settings.exileProtocol || p.exileUsed || !p.alive || p.exile) return false;
  if (matchSec(world) >= EXILE.cutoffSec[world.mapDef.sizeClass]) return false;
  return openDerelictCores(world) > 0;
}

/**
 * The Core just fell (deaths, after the killer's 20% and the Vault). Returns true if the player is now an Exile
 * instead of eliminated. `mats` = the Bank's materials just before the Core fell.
 */
export function startExile(world: World, core: Structure, by: number, mats: Partial<Record<MaterialId, number>>): boolean {
  const p = world.players[core.owner];
  if (!exileAvailable(world, p)) return false;
  p.exileUsed = true;
  p.exile = { untilTick: world.tick + secToTicks(EXILE.durationSec), channel: -1, siteId: 0, by, x: core.x, y: core.y, mats };
  // The Bank went down with the Core.
  p.cash = 0;
  for (const m of MATERIALS) p.materials[m] = 0;
  p.relaunch = null;
  abandonBase(world, p.id);
  p.coreId = 0;
  if (!world.units.get(p.commanderId)) {
    const u = spawnUnit(world, `commander_t${p.coreTier}`, p.id, core.x, core.y + 3 * SUB);
    p.commanderId = u.id;
    p.commanderRespawnTick = -1;
  }
  vox(world, p.id, 'Exile protocol engaged.');
  emit(world, { t: 'banner', to: p.id, text: 'EXILE', sub: 'REACH A DERELICT CORE' });
  emit(world, { t: 'kill', killer: by, victim: p.id, what: 'exile', big: true });
  return true;
}

/** The Exile failed: eliminated, credited to whoever destroyed the Core. */
function failExile(world: World, p: Player): void {
  const by = p.exile!.by;
  p.exile = null;
  eliminate(world, p.id, by);
}

/** Reboot on the Derelict Core site: a fresh T1 Core, $1,500 and 30% of the old materials. */
function reboot(world: World, p: Player, site: Structure): void {
  const ex = p.exile!;
  const { tx, ty } = site;
  removeStructure(world, site);
  p.coreTier = 1;
  const core = addStructure(world, 'core', p.id, tx, ty, 0, 'active');
  p.coreId = core.id;
  p.cash += EXILE.rebootCash * MILLI;
  for (const [m, v] of Object.entries(ex.mats)) p.materials[m as MaterialId] += Math.floor((v ?? 0) * EXILE.materialFrac);
  const u = world.units.get(p.commanderId);
  if (u && u.def !== 'commander_t1') swapCommanderTier(world, u, 1);
  p.exile = null;
  p.cameraX = core.x;
  p.cameraY = core.y;
  markStructuresChanged(world, p.id);
  vox(world, p.id, 'Core rebooted.');
  giveMedals(world, p.id, ['back_from_the_dead']);
  emit(world, { t: 'fx', id: 'core_reboot', x: core.x, y: core.y, owner: p.id, r: core.w });
}

// ------------------------------------------------------------------------------------------ reach & channels
/** Structures with a footprint tile within `DERELICT.rangeTiles` of the commander's tile, lowest id first. */
function inReach(world: World, u: Unit, want: (s: Structure) => boolean): Structure | null {
  const W = world.map.width;
  const H = world.map.height;
  const cx = Math.floor(u.x / SUB);
  const cy = Math.floor(u.y / SUB);
  const r = DERELICT.rangeTiles;
  let best: Structure | null = null;
  for (let y = Math.max(0, cy - r); y <= Math.min(H - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(W - 1, cx + r); x++) {
      const id = world.occ[y * W + x];
      if (!id || (best && id >= best.id)) continue;
      const s = world.structures.get(id);
      if (s && want(s)) best = s;
    }
  }
  return best;
}

interface Channel {
  id: number;
  start: number;
}

/** Keep channeling at `s` (restart on a new target or damage); true once `sec` have passed. */
function channel(world: World, u: Unit, key: string, s: Structure | null, sec: number): boolean {
  const c = u.fx[key] as Channel | undefined;
  if (!s) {
    if (c) delete u.fx[key];
    return false;
  }
  if (!c || c.id !== s.id || u.lastDamagedTick > c.start) {
    u.fx[key] = { id: s.id, start: world.tick };
    return false;
  }
  return world.tick - c.start >= secToTicks(sec);
}

function salvageValue(s: Structure): Partial<Record<MaterialId, number>> {
  const out: Partial<Record<MaterialId, number>> = {};
  for (const [m, v] of Object.entries(s.spentMat)) {
    const k = Math.floor((v ?? 0) * DERELICT.salvageFrac);
    if (k > 0) out[m as MaterialId] = k;
  }
  return out;
}

const salvageable = (s: Structure) => s.derelict && s.owner === NEUTRAL && s.hp > 0 && Object.keys(salvageValue(s)).length > 0;

function tickCommander(world: World, p: Player, u: Unit): void {
  // An Exile's commander over an open Derelict Core reboots there; anyone else's salvages it.
  const site = inReach(world, u, isDerelictCore);
  if (p.exile) {
    const ex = p.exile;
    if (!site) {
      ex.channel = -1;
      ex.siteId = 0;
    } else if (site.id !== ex.siteId || ex.channel < 0 || u.lastDamagedTick > ex.channel) {
      ex.siteId = site.id;
      ex.channel = world.tick;
    } else if (world.tick - ex.channel >= secToTicks(EXILE.channelSec)) {
      reboot(world, p, site);
      return;
    }
  } else if (channel(world, u, 'siteSalvage', u.fx.hover ? null : site, EXILE.salvageSec)) {
    site!.site = { ...site!.site!, used: true };
    removeStructure(world, site!);
    for (const [m, v] of Object.entries(EXILE.salvageReward)) addMaterial(world, p, m as MaterialId, (v ?? 0) * MILLI, 'salvage');
    delete u.fx.siteSalvage;
    vox(world, p.id, 'Derelict Core salvaged.');
    emit(world, { t: 'fx', id: 'salvage', x: site!.x, y: site!.y, owner: p.id, r: site!.w });
    return;
  }
  // Derelict structures: 4 s → 30% of the materials spent on them (§13.4).
  const busy = !!u.fx.hover || !!u.fx.siteSalvage || (p.exile?.channel ?? -1) >= 0;
  const wreck = busy ? null : inReach(world, u, salvageable);
  if (channel(world, u, 'salvage', wreck, DERELICT.salvageSec)) {
    for (const [m, v] of Object.entries(salvageValue(wreck!))) addMaterial(world, p, m as MaterialId, v ?? 0, 'salvage');
    emit(world, { t: 'fx', id: 'salvage', x: wreck!.x, y: wreck!.y, owner: p.id, r: Math.max(wreck!.w, wreck!.h) });
    removeStructure(world, wreck!);
    delete u.fx.salvage;
  }
}

/** Per tick: Exile timers, reboot channels, and commanders salvaging derelicts. */
export function exileTick(world: World): void {
  if (world.phase !== 'grace' && world.phase !== 'live') return;
  for (const p of world.players) {
    if (!p.alive) {
      p.exile = null;
      continue;
    }
    const u = p.commanderId ? world.units.get(p.commanderId) : undefined;
    if (p.exile && (!u || u.hp <= 0 || world.tick >= p.exile.untilTick)) {
      failExile(world, p);
      continue;
    }
    if (u && u.hp > 0 && !u.inside) tickCommander(world, p, u);
  }
}

/** Exile/channel progress for the HUD: 0..1000 of the current channel, or −1. */
export function exileChannelProgress(world: World, p: Player): number {
  const ex = p.exile;
  if (!ex || ex.channel < 0) return -1;
  return Math.min(1000, Math.floor(((world.tick - ex.channel) * 1000) / secToTicks(EXILE.channelSec)));
}

/** The commander's salvage channel for the HUD: the derelict's id and progress 0..1000, or null. */
export function salvageProgress(world: World, u: Unit): { id: number; progress: number } | null {
  const site = u.fx.siteSalvage as Channel | undefined;
  const c = site ?? (u.fx.salvage as Channel | undefined);
  if (!c) return null;
  const need = secToTicks(site ? EXILE.salvageSec : DERELICT.salvageSec);
  return { id: c.id, progress: Math.min(1000, Math.floor(((world.tick - c.start) * 1000) / need)) };
}
