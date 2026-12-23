// Mass Drivers (§8.5.7, §9.4, D-ECON-11). A driver on an isolated Grid fires bundles of one material at the driver that is
// next on the way to the Main Grid (sim/drivers.ts). A bundle is an arcing projectile (combat.ts moves it): enemy Flak and
// Point Defense shoot it down, and whoever does keeps part of its load. Drivers on the Main Grid only catch.
import { ECON, MASS_DRIVER, MATERIALS } from '../../data/constants';
import { structureDef } from '../../data/registry';
import { isqrt, MILLI, SUB_PER_TILE } from '../../math/fixed';
import { driverRoutes } from '../drivers';
import { gridOf, mainGrid, satisfactionOf, type GridInfo } from '../grid';
import { addCash, addMaterial } from '../resources';
import { canAct } from '../status';
import { BUFFER_MILLI, storeFor } from '../store';
import type { CargoId, Player, Projectile, Structure, World } from '../types';
import { emit, newId, vox } from '../world';

/** A full bundle: drivers fire no other. */
const BUNDLE = MASS_DRIVER.bundle * MILLI;
/** Milli-ticks from one to the next at full power. */
const RELOAD = MASS_DRIVER.everySec * 20 * 1000;
const SPEED = Math.round((MASS_DRIVER.speedTilesPerSec * SUB_PER_TILE) / 20);

/** What can be sent (ties go to the first). Water stays where it is (§8.5.3). */
const CARGO: readonly CargoId[] = [...MATERIALS.filter((m) => m !== 'water'), 'gold'];

/** Gold in the buffers of an isolated Grid's drills. */
function goldOf(g: GridInfo): number {
  let t = 0;
  for (const s of g.members) t += s.fx.goldBuf ?? 0;
  return t;
}

function takeGold(g: GridInfo, milli: number): void {
  let left = milli;
  for (const s of g.members) {
    const k = Math.min(s.fx.goldBuf ?? 0, left);
    if (k <= 0) continue;
    s.fx.goldBuf -= k;
    left -= k;
    if (!left) return;
  }
}

/** What a Grid lives on itself: its generators' fuel, its crafters' inputs. */
function needsOf(g: GridInfo): Set<string> {
  const out = new Set<string>();
  for (const s of g.members) {
    if (!s.on) continue;
    const d = structureDef(s.def);
    for (const list of [d.fuel?.inputs, d.crafter?.inputs]) for (const m in list) out.add(m);
  }
  return out;
}

/** Room for `mat` where `to` stands, less what is already on its way there. */
function roomAt(world: World, to: Structure, g: GridInfo, mat: CargoId): number {
  if (mat === 'gold' && g.main) return BUNDLE; // it turns into cash
  let room = mat === 'gold' ? BUFFER_MILLI - (to.fx.goldBuf ?? 0) : storeFor(world, g).room(mat, to);
  for (const pr of world.projectiles) {
    if (pr.cargo?.mat === mat && pr.hp > 0 && pr.owner === g.owner && world.structures.get(pr.target)?.gridId === g.id) room -= pr.cargo.milli;
  }
  return room;
}

/** Fire what the driver's Grid has most of and the other end has room for. */
function send(world: World, s: Structure, to: Structure): boolean {
  const from = gridOf(world, s);
  const dest = gridOf(world, to);
  if (!from || !dest) return false;
  const store = storeFor(world, from);
  let needs: Set<string> | null = null;
  let mat: CargoId | null = null;
  let most = BUNDLE - 1;
  for (const m of CARGO) {
    let spare = m === 'gold' ? goldOf(from) : store.has(m);
    if (spare <= most) continue;
    if ((needs ??= needsOf(from)).has(m)) spare -= BUNDLE;
    if (spare <= most || roomAt(world, to, dest, m) < BUNDLE) continue;
    mat = m;
    most = spare;
  }
  if (!mat) return false;
  if (mat === 'gold') takeGold(from, BUNDLE);
  else store.take(mat, BUNDLE);
  const dx = to.x - s.x;
  const dy = to.y - s.y;
  const ticks = Math.max(1, Math.ceil(isqrt(dx * dx + dy * dy) / SPEED));
  world.projectiles.push({
    id: newId(world),
    owner: s.owner,
    src: s.id,
    weapon: `bundle_${mat}`,
    x: s.x,
    y: s.y,
    sx: s.x,
    sy: s.y,
    tx: to.x,
    ty: to.y,
    target: to.id,
    speed: SPEED,
    damage: 0,
    damageType: 'kinetic',
    splash: 0,
    arc: true,
    interceptable: true,
    hp: MASS_DRIVER.bundleHp,
    ttl: ticks,
    totalTicks: ticks,
    mult: 100,
    cargo: { mat, milli: BUNDLE },
  });
  emit(world, { t: 'fx', id: 'bundle_out', x: s.x, y: s.y, owner: s.owner });
  return true;
}

/** Fire every Mass Driver that is due (called by the economy, `drivers` = all that stand on a Grid). */
export function massDrivers(world: World, drivers: readonly Structure[]): void {
  if (drivers.length < 2) return;
  for (const p of world.players) {
    const own = drivers.filter((s) => s.owner === p.id);
    const main = mainGrid(world, p.id);
    if (own.length < 2 || !main) continue;
    const routes = driverRoutes(
      own.map((s) => ({ id: s.id, gridId: s.gridId, x: s.x, y: s.y, ready: satisfactionOf(world, s) > 0 && canAct(s) })),
      main.id,
    );
    for (const s of own) {
      if (s.cooldown > 0) s.cooldown -= Math.floor(satisfactionOf(world, s) / 1000);
      if (s.cooldown > 0) continue;
      const to = world.structures.get(routes.get(s.id) ?? 0);
      if (to && send(world, s, to)) s.cooldown += RELOAD;
      else s.cooldown = 0; // no credit for waiting
    }
  }
}

/** A bundle reaches the end of its flight: the driver there catches it, if it still stands. */
export function landBundle(world: World, pr: Projectile): void {
  const { mat, milli } = pr.cargo!;
  const to = world.structures.get(pr.target);
  const g = to && to.owner === pr.owner && to.state === 'active' && to.hp > 0 ? gridOf(world, to) : undefined;
  if (!to || !g) {
    emit(world, { t: 'fx', id: 'bundle_crash', x: pr.x, y: pr.y, owner: pr.owner });
    return;
  }
  // Income bonuses were counted when it was mined or made (D-ECON-7).
  if (mat !== 'gold') storeFor(world, g).put(mat, milli, to, 'transfer');
  else if (g.main) addCash(world, world.players[pr.owner], Math.floor(milli * ECON.coreGoldValue), 'transfer');
  else to.fx.goldBuf = Math.min(BUFFER_MILLI, (to.fx.goldBuf ?? 0) + milli);
  emit(world, { t: 'fx', id: 'bundle_in', x: to.x, y: to.y, owner: pr.owner });
}

/** Player `by` shot a bundle down and picks up part of its load. */
export function bundleDown(world: World, pr: Projectile, by: number): void {
  const { mat, milli } = pr.cargo!;
  pr.hp = 0;
  const pirate = world.players[by];
  const loot = Math.floor((milli * MASS_DRIVER.piracyPct) / 100);
  if (pirate) {
    if (mat === 'gold') addCash(world, pirate, Math.floor(loot * ECON.coreGoldValue), 'loot');
    else addMaterial(world, pirate, mat, loot, 'loot');
  }
  emit(world, { t: 'fx', id: 'bundle_down', x: pr.x, y: pr.y, owner: pr.owner });
  // Both sides hear about it, now and then.
  if (due(world, world.players[pr.owner], 'bundleLost')) {
    vox(world, pr.owner, 'Supply bundle lost.');
    emit(world, { t: 'alert', to: pr.owner, kind: 'bundle_lost', x: pr.x, y: pr.y });
  }
  if (pirate && due(world, pirate, 'bundleTaken')) emit(world, { t: 'alert', to: by, kind: 'bundle_taken', x: pr.x, y: pr.y });
}

function due(world: World, p: Player, key: string): boolean {
  if (world.tick - (p.fx[key] ?? -1e9) < MASS_DRIVER.alertSec * 20) return false;
  p.fx[key] = world.tick;
  return true;
}
