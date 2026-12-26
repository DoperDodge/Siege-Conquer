// Pure HUD model: everything the HUD derives from the view model and ClientState before drawing
// (no Pixi, no DOM), so it can be unit-tested in node.
//
//  - cameo states (§18.3): available / producing (clock wipe + %) / queued ×N / placing / disabled
//  - "4 most-used materials" strip ranking (§18.3)
//  - segmented power bar levels and colour state (§18.3, §8.7)
//  - clock / phase / money formatting (§18.5)
//  - radar geometry (integer map → radar pixel mapping, §18.3) and the clock-wipe coverage (§18.3, §18.7)
//  - kill feed lines (§13.10), alive count / Locator countdown (§18.5), cooldown fractions (§18.7)
//  - selection grouping for the mini-icon grid (§18.7)
import { MATERIALS, TICK_RATE } from '@fallpoint/shared';
import type { MaterialId, QueueCategory } from '@fallpoint/shared';
import { MEDALS, type MedalId } from '@fallpoint/shared/data/medals';
import type { BuildableView, PlayerStatus, PowerView, QueueView, ViewSnapshot } from '@fallpoint/shared/net/index';
import { ZONE_NAMES } from '../game/br';
import type { PowerItem } from '../game/powers';
import type { KillFeedEntry } from '../game/state';

// ------------------------------------------------------------------------------------------ cameos
/** A cameo: a buildable from the server, or one of the SPC tab's powers (client-side, game/powers.ts). */
export type CameoItem = BuildableView | PowerItem;

export interface CameoModel {
  disabled: boolean;
  /** Disabled reason for the tooltip / info card ("Requires Tech Lab", "Limit reached"...). */
  reason: string | null;
  /** This def heads its category queue: clock-wipe overlay + % (units only). */
  producing: boolean;
  /** 0..1000 progress of the item being produced. */
  progress: number;
  /** Units: items of this def queued (incl. the one in production). Structures: pending plans. */
  count: number;
  /** A structure ghost of this def follows the cursor (§18.3 "placing"). */
  placing: boolean;
  /** The category queue is on hold (C&C "ON HOLD"). */
  paused: boolean;
  /** Can pay the full cost right now (cost is paid progressively, so this never disables). */
  afford: boolean;
  hotkey: string;
  /** Powers: seconds left, shown as a clock over the wipe in place of the % (−1 = show the %). */
  secs: number;
  /** A word over the cameo: 'ON HOLD' (a paused queue), 'LAUNCH' / 'IN FLIGHT' (a Relaunch under way); '' = none. */
  label: string;
}

export function emptyCameo(): CameoModel {
  return { disabled: false, reason: null, producing: false, progress: 0, count: 0, placing: false, paused: false, afford: true, hotkey: '', secs: -1, label: '' };
}

export function findQueue(queues: readonly QueueView[], cat: QueueCategory | null): QueueView | undefined {
  if (!cat) return undefined;
  for (let i = 0; i < queues.length; i++) if (queues[i].cat === cat) return queues[i];
  return undefined;
}

/** Derive a cameo's display state (writes into `out` to avoid per-frame allocation). */
export function cameoModel(b: CameoItem, queues: readonly QueueView[], placingDef: string | null, out: CameoModel = emptyCameo()): CameoModel {
  if (b.kind === 'power') return powerCameo(b, out);
  out.secs = -1;
  out.disabled = !b.enabled;
  out.reason = b.enabled ? null : b.reason;
  out.afford = b.afford;
  out.hotkey = b.hotkey;
  out.count = b.queued;
  out.placing = b.kind === 'structure' && placingDef === b.id;
  out.producing = false;
  out.progress = 0;
  out.paused = false;
  if (b.kind === 'unit') {
    const q = findQueue(queues, b.cat);
    if (q) {
      out.paused = q.paused && b.queued > 0;
      const head = q.items[0];
      if (head && head.def === b.id && b.queued > 0) {
        out.producing = true;
        out.progress = clamp(b.progress, 0, 1000);
      }
    }
  }
  out.label = out.paused ? 'ON HOLD' : '';
  return out;
}

/**
 * A power's cameo (D-CLIENT-32): greyed out when blocked; a clock wipe with the time left while it recharges or
 * waits for the match clock; framed while aimed or under way, with LAUNCH / IN FLIGHT over a Relaunch's stage wipe.
 */
export function powerCameo(p: PowerItem, out: CameoModel = emptyCameo()): CameoModel {
  out.disabled = p.blocked;
  out.reason = p.reason || null;
  out.afford = p.afford;
  out.hotkey = p.hotkey;
  out.count = 0;
  out.paused = false;
  out.placing = p.aiming || p.stage !== '';
  out.producing = p.wait > 0 || p.stage !== '';
  out.progress = p.stage ? Math.round(p.stageDone * 1000) : Math.round((1 - p.wait) * 1000);
  out.secs = out.producing ? p.secs : -1;
  out.label = p.stage === 'prep' ? 'LAUNCH' : p.stage === 'flight' ? 'IN FLIGHT' : '';
  return out;
}

/** Buildables of one sidebar tab, in roster order, then the tab's `powers` (SPC; written into `out`). */
export function tabItems(all: readonly BuildableView[], tab: string, out: CameoItem[] = [], powers: readonly PowerItem[] = []): CameoItem[] {
  out.length = 0;
  for (let i = 0; i < all.length; i++) if (all[i].tab === tab) out.push(all[i]);
  for (let i = 0; i < powers.length; i++) if (powers[i].tab === tab) out.push(powers[i]);
  return out;
}

/** True if anything in this tab is being produced (tab badge). */
export function tabBusy(all: readonly BuildableView[], tab: string): boolean {
  for (let i = 0; i < all.length; i++) if (all[i].tab === tab && all[i].kind === 'unit' && all[i].queued > 0) return true;
  return false;
}

// ------------------------------------------------------------------------------------------ materials
/**
 * The 4 "most-used" materials for the strip (§18.3): ranked by stock plus 10 s of flow (|rate|), so
 * materials you're actively mining or spending float up. Ties keep MATERIALS order. Materials with no
 * stock and no flow never show (an empty slot stays empty).
 */
export function topMaterials(materials: Record<MaterialId, number>, rates: Record<MaterialId, number>, n = 4): MaterialId[] {
  const scored: { id: MaterialId; s: number; i: number }[] = [];
  for (let i = 0; i < MATERIALS.length; i++) {
    const id = MATERIALS[i];
    const s = (materials[id] ?? 0) + 10 * Math.abs(rates[id] ?? 0);
    if (s > 0) scored.push({ id, s, i });
  }
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  const out = scored.slice(0, n).map((x) => x.id);
  // Stable display: keep MATERIALS order among the chosen ones so slots don't shuffle every re-rank.
  out.sort((a, b) => MATERIALS.indexOf(a) - MATERIALS.indexOf(b));
  return out;
}

// ------------------------------------------------------------------------------------------ power
export type PowerState = 'ok' | 'low' | 'critical';

export interface PowerModel {
  /** Segments lit by generation (0..segments). */
  gen: number;
  /** Segment index of the demand marker (0..segments). */
  demand: number;
  state: PowerState;
  /** Satisfaction 0..1000. */
  satisfaction: number;
}

/**
 * §18.3: segmented bar, generation level + demand marker; yellow at 75–99% satisfaction, red (flashing)
 * under 75%. The bar's full scale is 125% of max(gen, demand) so both always fit with headroom.
 */
export function powerModel(p: PowerView, segments: number, out: PowerModel = { gen: 0, demand: 0, state: 'ok', satisfaction: 1000 }): PowerModel {
  const full = Math.max(p.gen, p.demand, 1) * 1.25;
  out.gen = Math.min(segments, Math.round((p.gen / full) * segments));
  out.demand = Math.min(segments, Math.round((p.demand / full) * segments));
  if (p.gen > 0 && out.gen === 0) out.gen = 1;
  if (p.demand > 0 && out.demand === 0) out.demand = 1;
  out.satisfaction = p.demand <= 0 ? 1000 : clamp(p.satisfaction, 0, 1000);
  out.state = out.satisfaction >= 1000 ? 'ok' : out.satisfaction >= 750 ? 'low' : 'critical';
  return out;
}

// ------------------------------------------------------------------------------------------ formatting
/** m:ss (negative during the drop). */
export function fmtClock(sec: number): string {
  const a = Math.abs(Math.trunc(sec));
  return `${sec < 0 ? '-' : ''}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}

/** C&C credits: zero-padded to 6 digits with a thousands separator ("004,350"). */
export function fmtCredits(dollars: number): string {
  const d = Math.max(0, Math.floor(dollars));
  const s = String(d).padStart(6, '0');
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Thousands separators ("4,350"). */
export function fmtInt(n: number): string {
  const s = String(Math.abs(Math.trunc(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return n < 0 ? `-${s}` : s;
}

/** Items in a price: whole, or with one decimal when a faction pays less (§15). */
export function fmtAmount(n: number): string {
  return String(Math.round(n * 10) / 10);
}

/** Compact amount for 3–4 glyph slots: 812, 1.2K, 12K, 99K. */
export function fmtShort(n: number): string {
  const v = Math.max(0, Math.floor(n));
  if (v < 1000) return String(v);
  if (v < 10_000) return `${Math.floor(v / 100) / 10}K`;
  if (v < 100_000) return `${Math.floor(v / 1000)}K`;
  return '99K';
}

/** Signed per-second rate from milli-units/s: "+42/s", "-0.4/s", "0/s". */
export function fmtRate(milliPerSec: number, suffix = '/s'): string {
  const v = milliPerSec / 1000;
  const a = Math.abs(v);
  const body = a === 0 ? '0' : a < 10 ? (Math.round(a * 10) / 10).toString() : String(Math.round(a));
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}${body}${suffix}`;
}

/** Phase label for the top bar (§18.5): GRACE m:ss → WEAPONS FREE. */
export function phaseLabel(v: Pick<ViewSnapshot, 'phase' | 'tick' | 'graceEndTick'>, tickRate = TICK_RATE): string {
  switch (v.phase) {
    case 'drop':
      return 'DROP';
    case 'landing':
      return 'LANDING';
    case 'grace':
      return `GRACE ${fmtClock(Math.max(0, Math.ceil((v.graceEndTick - v.tick) / tickRate)))}`;
    case 'live':
      return 'WEAPONS FREE';
    case 'ended':
      return 'MATCH OVER';
  }
}

const ALERT_TEXT: Record<string, string> = {
  base_attack: 'BASE UNDER ATTACK',
  harvester_attack: 'HARVESTER UNDER ATTACK',
  structure_lost: 'STRUCTURE LOST',
  isolated: 'OUTPOST ISOLATED',
  severed: 'TERRITORY SEVERED',
  core_tower_lost: 'CORE TOWER LOST',
  bundle_lost: 'SUPPLY BUNDLE LOST',
  bundle_taken: 'SUPPLIES CAPTURED',
  theft: 'CASH STOLEN',
  low_power: 'LOW POWER',
  supply: 'SUPPLY LIMIT',
  locator: 'LOCATOR SWEEP DETECTED',
  located: 'ENEMY LOCATED',
  cache: 'CACHE INCOMING',
  surge: 'POWER SURGE',
  exposure: 'EXPOSURE IN 60 S',
  enemy_core_spotted: 'ENEMY CORE SPOTTED',
  veil_spotted: 'VEIL SPOTTED',
};

/** Alert label (§18.5). Unknown kinds fall back to the kind in capitals. */
export function alertText(kind: string): string {
  if (ALERT_TEXT[kind]) return ALERT_TEXT[kind];
  if (kind.startsWith('placement:')) return `CAN'T BUILD: ${kind.slice(10).replace(/_/g, ' ').toUpperCase()}`;
  return kind.replace(/_/g, ' ').toUpperCase();
}

/** Alerts at (0, 0) carry no location (e.g. rejected placements): no jump. */
export function alertHasPos(a: { x: number; y: number }): boolean {
  return a.x !== 0 || a.y !== 0;
}

// ------------------------------------------------------------------------------------------ radar
/**
 * Mapping between map tiles and radar pixels (§18.3). A map that fits the box gets a whole number `m` of radar pixels
 * per tile (§19.1 rule 5: pixels are never scaled by a fraction). A bigger one is sampled, one tile per radar pixel, so
 * it always fills the box: every `k`-th tile, where `k` needn't be whole. The image is centred.
 */
export interface RadarGeom {
  /** Tiles per radar pixel (≥ 1, not always whole). */
  k: number;
  /** Radar pixels per tile (≥ 1; > 1 only when k = 1). */
  m: number;
  /** Image size in radar pixels before `m` (texture size). */
  tw: number;
  th: number;
  /** Displayed image size and its offset inside the box (HUD px). */
  w: number;
  h: number;
  ox: number;
  oy: number;
}

export function radarGeom(mapW: number, mapH: number, boxW: number, boxH: number): RadarGeom {
  let k = 1;
  let m = 1;
  if (mapW <= boxW && mapH <= boxH) m = Math.max(1, Math.floor(Math.min(boxW / mapW, boxH / mapH)));
  else k = Math.max(mapW / Math.max(1, boxW), mapH / Math.max(1, boxH));
  // Rounded, so that a map as wide as the box is exactly that wide whatever the division leaves behind the point.
  const tw = Math.max(1, Math.round(mapW / k));
  const th = Math.max(1, Math.round(mapH / k));
  const w = tw * m;
  const h = th * m;
  return { k, m, tw, th, w, h, ox: Math.floor((boxW - w) / 2), oy: Math.floor((boxH - h) / 2) };
}

/** Radar-local HUD px → world px (centre of the tile block under the point), clamped to the map. */
export function radarToWorld(g: RadarGeom, lx: number, ly: number, mapW: number, mapH: number): { x: number; y: number } {
  const tx = Math.min(mapW - 1e-3, Math.max(0, ((lx - g.ox) / g.m) * g.k));
  const ty = Math.min(mapH - 1e-3, Math.max(0, ((ly - g.oy) / g.m) * g.k));
  return { x: Math.round(tx * 16), y: Math.round(ty * 16) };
}

/** World px → radar-local HUD px. */
export function worldToRadar(g: RadarGeom, wx: number, wy: number): { x: number; y: number } {
  return { x: g.ox + Math.floor(((wx / 16) * g.m) / g.k), y: g.oy + Math.floor(((wy / 16) * g.m) / g.k) };
}

// ------------------------------------------------------------------------------------------ clock wipe
/**
 * Clock-wipe coverage (§18.3 producing cameos, §18.7 cooldowns): true for pixels of a w×h box that are
 * still "unfinished" at `frac` (0..1), sweeping clockwise from 12 o'clock. The HUD dithers these pixels
 * dark (no alpha, §19.1 rule 8).
 */
export function wipeCovered(x: number, y: number, w: number, h: number, frac: number): boolean {
  if (frac <= 0) return true;
  if (frac >= 1) return false;
  const dx = x + 0.5 - w / 2;
  const dy = y + 0.5 - h / 2;
  // Angle from 12 o'clock, clockwise, in turns 0..1.
  let a = Math.atan2(dx, -dy) / (2 * Math.PI);
  if (a < 0) a += 1;
  return a >= frac;
}

/** Quantize a 0..1000 progress into `steps` wipe frames (0 = nothing done). */
export function wipeStep(progress: number, steps: number): number {
  return clamp(Math.floor((progress / 1000) * steps), 0, steps);
}

// ------------------------------------------------------------------------------------------ misc
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Credits counter that ticks toward the real value digit by digit (§18.3). Returns the new display value. */
export function tickCounter(display: number, target: number, dtMs: number): number {
  if (display === target) return display;
  const diff = target - display;
  // Close ~12% of the gap per 33 ms frame, at least $1 per frame, snap when close.
  const step = Math.max(1, Math.ceil(Math.abs(diff) * Math.min(1, (0.12 * dtMs) / 33)));
  if (Math.abs(diff) <= step) return target;
  return display + Math.sign(diff) * step;
}

// ------------------------------------------------------------------------------------------ top bar
/** Players still alive (§18.5 "players/teams alive"). */
export function aliveCount(players: readonly PlayerStatus[]): number {
  let n = 0;
  for (let i = 0; i < players.length; i++) if (players[i].alive) n++;
  return n;
}

/** Seconds until a tick (rounded up, never negative); −1 when `tick` is unset (< 0). */
export function secondsUntil(tick: number, now: number, tickRate = TICK_RATE): number {
  if (tick < 0) return -1;
  return Math.max(0, Math.ceil((tick - now) / tickRate));
}

/** Cooldown remaining as a 0..1 fraction of the full cooldown (0 = ready), for clock wipes (§18.7). */
export function cooldownFrac(remainingTicks: number, totalTicks: number): number {
  if (remainingTicks <= 0 || totalTicks <= 0) return 0;
  return Math.min(1, remainingTicks / totalTicks);
}

// ------------------------------------------------------------------------------------------ kill feed
export interface FeedSegment {
  text: string;
  /** Player id whose team colour inks this segment (−1 = plain text colour). */
  player: number;
}

const PRESENCE_TEXT = { online: ' RECONNECTED', offline: ' LINK LOST', caretaker: ': CARETAKER AI', abandoned: ' ABANDONED' } as const;

/**
 * Kill feed line (§13.10) as coloured segments: "KILLER → VICTIM'S THING", eliminations as
 * "VICTIM ELIMINATED #5" (by KILLER). `nameOf` resolves player ids; `thing` resolves def ids.
 */
export function killFeedSegments(
  e: Omit<KillFeedEntry, 'big' | 'time'>,
  nameOf: (pid: number) => string,
  thing: (def: string) => string,
): FeedSegment[] {
  const out: FeedSegment[] = [];
  if (e.vote) {
    // Everybody's news (D-CLIENT-47); at most as long as a phone's line, for there is no name in it to shorten.
    const { zone, votes } = e.vote;
    const names = [...ZONE_NAMES];
    out.push({ text: zone < 0 ? `THE FALLEN VOTE: ${names.slice(0, -1).join(', ')} OR ${names.at(-1)}` : `${votes ? 'THE FALLEN CHOSE' : 'NOBODY VOTED:'} ZONE ${names[zone]}`, player: -1 });
    return out;
  }
  if (e.presence) {
    out.push({ text: nameOf(e.victim), player: e.victim });
    out.push({ text: PRESENCE_TEXT[e.presence], player: -1 });
    return out;
  }
  if (e.medal) {
    out.push({ text: nameOf(e.victim), player: e.victim });
    out.push({ text: `: ${(MEDALS[e.what as MedalId]?.name ?? e.what).toUpperCase()}`, player: -1 });
    return out;
  }
  if (e.eliminated) {
    out.push({ text: nameOf(e.victim), player: e.victim });
    out.push({ text: ` ELIMINATED${e.placement ? ` #${e.placement}` : ''}`, player: -1 });
    if (e.killer >= 0 && e.killer !== e.victim) {
      out.push({ text: ' BY ', player: -1 });
      out.push({ text: nameOf(e.killer), player: e.killer });
    }
    return out;
  }
  if (e.what === 'most_wanted') {
    // §13.6: a bounty on the richest player.
    out.push({ text: nameOf(e.victim), player: e.victim });
    out.push({ text: ' IS MOST WANTED', player: -1 });
    return out;
  }
  if (e.what === 'exile') {
    // §13.5: the Core fell but its owner fights on as an Exile.
    out.push({ text: nameOf(e.victim), player: e.victim });
    out.push({ text: ' EXILED', player: -1 });
    if (e.killer >= 0 && e.killer !== e.victim) {
      out.push({ text: ' BY ', player: -1 });
      out.push({ text: nameOf(e.killer), player: e.killer });
    }
    return out;
  }
  if (e.killer >= 0) {
    out.push({ text: nameOf(e.killer), player: e.killer });
    out.push({ text: ' \u2192 ', player: -1 });
  }
  out.push({ text: nameOf(e.victim), player: e.victim });
  out.push({ text: "'S", player: e.victim });
  out.push({ text: ` ${thing(e.what)}`, player: -1 });
  return out;
}

/** The fewest characters a feed line leaves of a player's name (the last one a '.'). */
const NAME_MIN = 5;

/**
 * Makes a feed line at most `maxChars` long by shortening the names in it, always the longest one, down to NAME_MIN
 * characters each: what happened stays readable on a phone (D-CLIENT-34). Changes `segs` in place and returns it.
 */
export function fitNames(segs: FeedSegment[], maxChars: number): FeedSegment[] {
  const len = segs.map((s) => s.text.length);
  let over = len.reduce((a, b) => a + b, 0) - maxChars;
  for (; over > 0; over--) {
    let k = -1;
    for (let i = 0; i < segs.length; i++) if (segs[i].player >= 0 && len[i] > NAME_MIN && (k < 0 || len[i] > len[k])) k = i;
    if (k < 0) break;
    len[k]--;
  }
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    // No dangling space or bracket before the '.': "HALCYON (AI)" becomes "HALCYON.".
    if (len[i] < s.text.length) s.text = `${s.text.slice(0, len[i] - 1).replace(/[\s(]+$/, '')}.`;
  }
  return segs;
}

// ------------------------------------------------------------------------------------------ selection
export interface SelectionEntry {
  id: number;
  def: string;
  /** 0..1 */
  hp: number;
  isUnit: boolean;
}

/**
 * Order the selection for the mini-icon grid (§18.7): units before structures, grouped by def (most
 * numerous first), stable by id inside a group. Sorts `entries` in place (the caller reuses the array).
 */
export function orderSelection(entries: SelectionEntry[]): SelectionEntry[] {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.def, (counts.get(e.def) ?? 0) + 1);
  entries.sort((a, b) => {
    if (a.isUnit !== b.isUnit) return a.isUnit ? -1 : 1;
    const ca = counts.get(a.def) ?? 0;
    const cb = counts.get(b.def) ?? 0;
    if (ca !== cb) return cb - ca;
    if (a.def !== b.def) return a.def < b.def ? -1 : 1;
    return a.id - b.id;
  });
  return entries;
}

/** Compact power bar (§18.4 phone "PWR ▮▮▮▮▯"): lit segments out of `n` from the satisfaction level. */
export function powerSegments(p: PowerView, n: number): number {
  if (p.demand <= 0) return p.gen > 0 ? n : 0;
  return clamp(Math.round((Math.min(1000, p.satisfaction) / 1000) * n), 0, n);
}
