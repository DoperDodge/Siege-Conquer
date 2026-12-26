// Commander prediction (§21.7): "your own ship is simulated locally with the shared movement code; on each
// snapshot, rewind to the server state and replay unacknowledged inputs; corrections are smoothed over 100 ms
// (in whole pixels)."
//
// Timeline. Stick inputs are recorded when they leave (RemoteTransport.onStick: seq + wall time). A snapshot at
// tick T arrives at `recvAt` and includes the inputs the server received before tick T started, i.e. those sent
// before about recvAt − RTT on our clock. That cut is clamped by the snapshot's ack: a stick with seq ≤ ack is
// certainly in, one with a higher seq certainly not. From the server position we replay one movement step per
// 50 ms of our input timeline up to now, with the same integer flight rule as the sim (systems/commander.ts
// issueMove toward a look-ahead point + nav/locomotion.ts moveAir: straight line at the unit's speed, clamped to
// the map, along the edge of an enemy's Grace Veil instead of into it) and the same Boost timing (§7.2).
//
// The ship is predicted while the stick is held and until the delayed view has caught up with its stop; otherwise
// it shows the ordinary interpolated position. Every jump between consecutive predictions (a new snapshot,
// switching modes) becomes an offset that decays to zero over CORRECTION_MS. Big jumps (respawn) snap.
import { atan2Int, COMBAT, COMMANDER, factionDef, isqrt, MOVEMENT, SUB_PER_PX, SUB_PER_TILE, TICK_MS, tpsToSubPerTick, unitDef, type FactionId } from '@fallpoint/shared';
import { STATUS_BITS, UF, type UnitView } from '@fallpoint/shared/net/view';
import { meetsVeil, slideStep } from '@fallpoint/shared/sim/nav/slide';

export const CORRECTION_MS = 100;
/** Corrections longer than this snap (respawn, relaunch) instead of sliding. */
export const SNAP_SUB = 6 * SUB_PER_TILE;
/** Inputs older than this are dropped from the history. */
const HISTORY_MS = 3000;
/** Never replay more than this many ticks (a stale snapshot during a hiccup). */
const MAX_REPLAY_TICKS = 40;

const BOOST_TICKS = Math.round(COMMANDER.boostSec * (1000 / TICK_MS));
const BOOST_COOLDOWN_TICKS = Math.round(COMMANDER.boostCooldownSec * (1000 / TICK_MS));
const BIT = (id: string) => 1 << STATUS_BITS.indexOf(id as (typeof STATUS_BITS)[number]);
const STOPPED = BIT('stun') | BIT('frozen') | BIT('emp');
const SLOW = BIT('slow');
const CHILL = BIT('chill');

interface InputRec {
  seq: number;
  at: number;
  fx: number;
  fy: number;
  boost: boolean;
}

/** The commander as the newest snapshot has it (sub-units, ticks). */
export interface CommanderState {
  x: number;
  y: number;
  tick: number;
  /** Highest command seq the server had applied at that tick. */
  ack: number;
  /** When the snapshot arrived (wall ms, same clock as inputs). */
  recvAt: number;
  boosting: boolean;
  /** Ticks until Boost is ready again (PrivateState.abilities.boost). */
  boostCooldown: number;
  /** Base speed (sub-units per tick) for this commander and owner. */
  speed: number;
  /** Status speed multiplier in % (0 = can't move). */
  speedPct: number;
  /** Enemies' Grace Veils we have seen the edge of (§5.1): the middles of their Cores and how far they reach. */
  veils?: readonly { x: number; y: number }[];
  veilR?: number;
}

/** Base flight speed of a commander def for a faction (world.ts unitSpeed without a World). */
export function commanderSpeed(defId: string, faction: FactionId): number {
  const d = unitDef(defId);
  let speed = d.speed;
  const mods = factionDef(faction).commander.statMods;
  if (mods.speed) speed *= mods.speed;
  return tpsToSubPerTick(speed);
}

/** Speed % from the status bitmask (magnitudes aren't in the view: defaults, see COMBAT). */
export function statusSpeedPctOf(status: number): number {
  if (status & STOPPED) return 0;
  let pct = 100;
  if (status & SLOW) pct = Math.floor((pct * (100 - COMBAT.slowDefaultPct)) / 100);
  if (status & CHILL) pct = Math.floor((pct * Math.max(0, 100 - COMBAT.chillSlowPctPerStack)) / 100);
  return pct;
}

/**
 * One sim tick of commander flight (systems/commander.ts + moveAir), integer math: the new position. `veils`: ground
 * closed to it, `touching` its edge just now. Returns whether it slid along the edge.
 */
export function flightStep(x: number, y: number, fx: number, fy: number, speed: number, pct: number, maxX: number, maxY: number, out: { x: number; y: number }, veils?: CommanderState['veils'], veilR = 0, touching = false): boolean {
  out.x = x;
  out.y = y;
  if (fx === 0 && fy === 0) return false;
  const len = isqrt(fx * fx + fy * fy) || 1;
  const look = Math.max(speed * 4, 2 * SUB_PER_TILE);
  const dx = Math.trunc((fx * look) / len);
  const dy = Math.trunc((fy * look) / len);
  const d2 = dx * dx + dy * dy;
  const tol = Math.max(speed, 1024);
  if (d2 <= tol * tol) return false;
  const sp = Math.floor((speed * pct) / 100);
  if (sp <= 0) return false;
  const d = isqrt(d2);
  const step = sp < d ? sp : d;
  if (veils?.length) {
    // The sim closes whole tiles (nav/grid.ts): those whose middle lies within the radius.
    const mid = (v: number): number => Math.floor(v / SUB_PER_TILE) * SUB_PER_TILE + SUB_PER_TILE / 2;
    const inVeil = (ax: number, ay: number): boolean => veils.some((v) => (mid(ax) - v.x) ** 2 + (mid(ay) - v.y) ** 2 <= veilR * veilR);
    if (meetsVeil(x, y, dx, dy, d, step, touching, inVeil)) {
      const v = veils.reduce((a, b) => ((b.x - x) ** 2 + (b.y - y) ** 2 < (a.x - x) ** 2 + (a.y - y) ** 2 ? b : a));
      const s = slideStep(x, y, v.x, v.y, atan2Int(dy, dx), step, 0, inVeil, maxX, maxY);
      out.x += s?.dx ?? 0;
      out.y += s?.dy ?? 0;
      return true;
    }
  }
  out.x = Math.max(0, Math.min(maxX, x + Math.trunc((dx * step) / d)));
  out.y = Math.max(0, Math.min(maxY, y + Math.trunc((dy * step) / d)));
  return false;
}

/** 16-direction facing bucket (0 = east, clockwise) of a fly vector. */
export function facingOf(fx: number, fy: number): number {
  const a = Math.atan2(fy, fx);
  return ((Math.round((a / (Math.PI * 2)) * 16) % 16) + 16) % 16;
}

export class CommanderPredictor {
  private inputs: InputRec[] = [];
  private base: CommanderState | null = null;
  /** Map bounds (sub-units). */
  private maxX = 0;
  private maxY = 0;
  /** Round trip (ms) used to place the server state on our input timeline. */
  rtt = 100;
  /** How far the interpolated view lags (ms): prediction holds until it has caught up. */
  viewLagMs = 100;
  // Correction offset (sub-units) at corrAt, decaying linearly to 0 over CORRECTION_MS.
  private corrX = 0;
  private corrY = 0;
  private corrAt = 0;
  // Per-frame cache.
  private cacheNow = NaN;
  private cacheOk = false;
  private cacheX = 0;
  private cacheY = 0;
  private wasActive = false;
  private lastOutX = 0;
  private lastOutY = 0;
  private readonly tmp = { x: 0, y: 0 };

  setMap(mapW: number, mapH: number): void {
    this.maxX = mapW * SUB_PER_TILE - 1;
    this.maxY = mapH * SUB_PER_TILE - 1;
  }

  /** Forget everything (reconnect, new stream: seqs and acks restart). */
  reset(): void {
    this.inputs.length = 0;
    this.base = null;
    this.corrX = this.corrY = 0;
    this.wasActive = false;
    this.cacheNow = NaN;
  }

  /** A stick input left (RemoteTransport.onStick). */
  input(seq: number, fx: number, fy: number, boost: boolean, at: number): void {
    const list = this.inputs;
    if (list.length && list[list.length - 1].at > at) return; // clocks never go back
    list.push({ seq, at, fx, fy, boost });
    // Trim old history but keep the newest input older than the window (it still defines the stick state).
    let drop = 0;
    while (drop < list.length - 1 && at - list[drop + 1].at > HISTORY_MS) drop++;
    if (drop > 0) list.splice(0, drop);
    this.cacheNow = NaN;
  }

  /** The stick state now (the last input sent). */
  current(): { fx: number; fy: number } | null {
    const l = this.inputs[this.inputs.length - 1];
    return l ? { fx: l.fx, fy: l.fy } : null;
  }

  /** A new snapshot of our commander: re-base, keeping the display continuous. */
  snapshot(s: CommanderState, now: number): void {
    const prev = this.base;
    let oldX = NaN;
    let oldY = NaN;
    if (prev && this.wasActive && this.predict(now, this.tmp)) {
      oldX = this.tmp.x + this.offsetX(now);
      oldY = this.tmp.y + this.offsetY(now);
    }
    this.base = s;
    this.cacheNow = NaN;
    if (!Number.isNaN(oldX) && this.predict(now, this.tmp)) {
      const ex = oldX - this.tmp.x;
      const ey = oldY - this.tmp.y;
      if (Math.abs(ex) + Math.abs(ey) > SNAP_SUB) this.corrX = this.corrY = 0;
      else {
        this.corrX = ex;
        this.corrY = ey;
      }
      this.corrAt = now;
    }
  }

  /** The commander was lost (died, left vision): no prediction until it comes back. */
  clearBase(): void {
    this.base = null;
    this.wasActive = false;
    this.cacheNow = NaN;
  }

  /** Is the ship predicted (stick held, or the view hasn't caught up with its stop yet)? */
  active(now: number): boolean {
    if (!this.base) return false;
    const l = this.inputs[this.inputs.length - 1];
    if (!l) return false;
    if (l.fx !== 0 || l.fy !== 0) return true;
    // Released: keep predicting until the delayed view shows the stop (RTT + interpolation lag + a margin).
    return now - l.at < this.rtt + this.viewLagMs + 2 * TICK_MS;
  }

  /**
   * Replace `pos` (the interpolated position, whole px) with the predicted one when prediction is active, smoothing
   * mode switches. Returns true if `pos` was changed. Idempotent for the same `now`.
   */
  apply(now: number, pos: { x: number; y: number }): boolean {
    if (now === this.cacheNow) {
      if (!this.cacheOk) return false;
      pos.x = this.cacheX;
      pos.y = this.cacheY;
      return true;
    }
    this.cacheNow = now;
    const on = this.active(now) && this.predict(now, this.tmp);
    if (!on) {
      if (this.wasActive) {
        // Prediction ends: slide from the last predicted spot to the interpolated one.
        const ix = pos.x * SUB_PER_PX;
        const iy = pos.y * SUB_PER_PX;
        this.setCorrection(this.lastOutX - ix, this.lastOutY - iy, now);
        this.wasActive = false;
      }
      const ox = this.offsetX(now);
      const oy = this.offsetY(now);
      if (ox === 0 && oy === 0) {
        this.cacheOk = false;
        return false;
      }
      this.cacheX = Math.round((pos.x * SUB_PER_PX + ox) / SUB_PER_PX);
      this.cacheY = Math.round((pos.y * SUB_PER_PX + oy) / SUB_PER_PX);
      this.lastOutX = this.cacheX * SUB_PER_PX;
      this.lastOutY = this.cacheY * SUB_PER_PX;
      this.cacheOk = true;
      pos.x = this.cacheX;
      pos.y = this.cacheY;
      return true;
    }
    if (!this.wasActive) {
      // Prediction starts: slide from where the ship was drawn (interpolated) to the predicted spot.
      this.setCorrection(pos.x * SUB_PER_PX - this.tmp.x, pos.y * SUB_PER_PX - this.tmp.y, now);
      this.wasActive = true;
    }
    const x = this.tmp.x + this.offsetX(now);
    const y = this.tmp.y + this.offsetY(now);
    this.lastOutX = x;
    this.lastOutY = y;
    this.cacheX = Math.round(x / SUB_PER_PX);
    this.cacheY = Math.round(y / SUB_PER_PX);
    this.cacheOk = true;
    pos.x = this.cacheX;
    pos.y = this.cacheY;
    return true;
  }

  private setCorrection(ex: number, ey: number, now: number): void {
    // Keep what is left of the previous correction.
    ex += this.offsetX(now);
    ey += this.offsetY(now);
    if (Math.abs(ex) + Math.abs(ey) > SNAP_SUB) ex = ey = 0;
    this.corrX = ex;
    this.corrY = ey;
    this.corrAt = now;
  }

  private decay(now: number): number {
    const t = (now - this.corrAt) / CORRECTION_MS;
    return t >= 1 ? 0 : t <= 0 ? 1 : 1 - t;
  }
  private offsetX(now: number): number {
    return this.corrX === 0 ? 0 : this.corrX * this.decay(now);
  }
  private offsetY(now: number): number {
    return this.corrY === 0 ? 0 : this.corrY * this.decay(now);
  }

  /** Predicted position (sub-units) at `now`, from the base snapshot and the inputs since. */
  predict(now: number, out: { x: number; y: number }): boolean {
    const b = this.base;
    if (!b || this.maxX <= 0) return false;
    const list = this.inputs;
    // Where the server state sits on our input timeline: about one round trip before it arrived...
    let cut = b.recvAt - this.rtt;
    // ...clamped by the ack: the newest acknowledged stick is in, the first unacknowledged one is not.
    let lastIn = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].seq <= b.ack) {
        lastIn = i;
        break;
      }
    }
    if (lastIn >= 0 && cut < list[lastIn].at) cut = list[lastIn].at;
    const firstOut = lastIn + 1;
    if (firstOut < list.length && cut > list[firstOut].at) cut = list[firstOut].at;
    // Replay one step per tick of our timeline from the cut to now (fraction for the last).
    let span = (now - cut) / TICK_MS;
    if (span < 0) span = 0;
    if (span > MAX_REPLAY_TICKS) span = MAX_REPLAY_TICKS;
    const whole = Math.floor(span);
    const frac = span - whole;
    let x = b.x;
    let y = b.y;
    let tick = b.tick;
    let readyAt = b.tick + b.boostCooldown;
    let until = b.boosting ? Math.max(b.tick + 1, readyAt - (BOOST_COOLDOWN_TICKS - BOOST_TICKS)) : b.tick;
    // Ticks since it last touched a veil: right at the edge of one, it probably does.
    const { veils, veilR = 0 } = b;
    let touch = veils?.some((v) => Math.hypot(x - v.x, y - v.y) < veilR + SUB_PER_TILE / 2) ? 0 : Infinity;
    // Index of the input active at a time t (the last one sent at or before t).
    let k = -1;
    const o = this.tmp2;
    for (let j = 1; j <= whole + 1; j++) {
      const t = cut + j * TICK_MS;
      while (k + 1 < list.length && list[k + 1].at <= t) k++;
      const inp = k >= 0 ? list[k] : null;
      const fx = inp ? inp.fx : 0;
      const fy = inp ? inp.fy : 0;
      tick++;
      if ((fx !== 0 || fy !== 0) && inp!.boost && tick >= readyAt) {
        until = tick + BOOST_TICKS;
        readyAt = tick + BOOST_COOLDOWN_TICKS;
      }
      const speed = until > tick ? Math.floor(b.speed * COMMANDER.boostMult) : b.speed;
      touch = flightStep(x, y, fx, fy, speed, b.speedPct, this.maxX, this.maxY, o, veils, veilR, ++touch <= MOVEMENT.veilSlideTicks) ? 0 : touch;
      if (j <= whole) {
        x = o.x;
        y = o.y;
      } else {
        x = x + (o.x - x) * frac;
        y = y + (o.y - y) * frac;
      }
    }
    out.x = x;
    out.y = y;
    return true;
  }
  private readonly tmp2 = { x: 0, y: 0 };
}

/** CommanderState from a snapshot's view of our commander. */
export function commanderState(u: UnitView, faction: FactionId, tick: number, ack: number, recvAt: number, boostCooldown: number, veils?: CommanderState['veils'], veilR?: number): CommanderState {
  return {
    x: u.x,
    y: u.y,
    tick,
    ack,
    recvAt,
    boosting: (u.flags & UF.BOOSTING) !== 0,
    boostCooldown,
    speed: commanderSpeed(u.def, faction),
    speedPct: statusSpeedPctOf(u.status),
    veils,
    veilR,
  };
}
