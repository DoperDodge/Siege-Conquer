// Ongoing states of yours the HUD keeps on screen (D-CLIENT-33): Exile (§13.5), a Core Relaunch under way (§13.8),
// your commander's salvage channel (§13.4, §13.5) and an ability it is at (§15.1: a theft), plus the Derelict Core sites
// an Exile can still reboot at.
// Pure rules over the client view, shared by the status strip, the Exile arrow, the world markers and the radar.
import { CORE_SIZE, EXILE, PX_PER_TILE, SUB_PER_PX, TICK_RATE, hasStructureDef, hasUnitDef, structureDef, unitDef } from '@fallpoint/shared';
import { FOG_SHROUD, type MatchInfo, type StructureView, type UnitView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { clock } from './abilities';
import { signatureOf } from './aim';

/** What the rules read (a GameClient; tests build it from plain objects). */
export interface StatusWorld {
  readonly view: ViewSnapshot | null;
  readonly info: MatchInfo | null;
  readonly units: ReadonlyMap<number, UnitView>;
  readonly structures: ReadonlyMap<number, StructureView>;
}

/** The Exile's last seconds blink (unless flashing is reduced). */
export const EXILE_URGENT_SEC = 20;

// ------------------------------------------------------------------------------------------ Derelict Core sites
export interface ExileSite {
  tx: number;
  ty: number;
  w: number;
  h: number;
  /** Centre, world px. */
  x: number;
  y: number;
  /** Seen open (now, or the last time you looked); false = never seen, assumed open. */
  seen: boolean;
}

/**
 * The Derelict Core sites (§13.5) an Exile may still reboot at, from the map's site list (public, §4.1): open where
 * you see one or remember one (its ghost), assumed open where you have never looked. A spot you have seen without
 * its Derelict Core (salvaged, or someone rebooted there) is left out.
 */
export function exileSites(v: ViewSnapshot, info: MatchInfo, out: ExileSite[] = []): ExileSite[] {
  out.length = 0;
  const fog = v.fog;
  for (const s of info.sites) {
    if (s.type !== 'derelict_core') continue;
    let seen = false;
    for (let i = 0; i < v.structures.length && !seen; i++) seen = isSite(v.structures[i], s.tx, s.ty);
    for (let i = 0; i < v.ghosts.length && !seen; i++) seen = isSite(v.ghosts[i], s.tx, s.ty);
    if (!seen && fog && fog[(s.ty + (s.h >> 1)) * info.mapW + s.tx + (s.w >> 1)] !== FOG_SHROUD) continue;
    out.push({ tx: s.tx, ty: s.ty, w: s.w, h: s.h, x: (s.tx + s.w / 2) * PX_PER_TILE, y: (s.ty + s.h / 2) * PX_PER_TILE, seen });
  }
  return out;
}

function isSite(o: { def: string; tx: number; ty: number }, tx: number, ty: number): boolean {
  return o.def === 'derelict_core' && o.tx === tx && o.ty === ty;
}

/** The site nearest to (x, y) in world px, or null. */
export function nearestSite(sites: readonly ExileSite[], x: number, y: number): ExileSite | null {
  let best: ExileSite | null = null;
  let bd = 0;
  for (const s of sites) {
    const d = (s.x - x) ** 2 + (s.y - y) ** 2;
    if (!best || d < bd) {
      best = s;
      bd = d;
    }
  }
  return best;
}

/** Your commander's position in world px, or null (none, or aboard something). */
export function commanderPos(w: StatusWorld): { x: number; y: number } | null {
  const id = w.view?.you.commanderId;
  const u = id ? w.units.get(id) : undefined;
  return u ? { x: u.x / SUB_PER_PX, y: u.y / SUB_PER_PX } : null;
}

/** Whole tiles from `at` (world px) to a site's centre. */
const siteTiles = (s: ExileSite, at: { x: number; y: number }) => Math.round(Math.hypot(s.x - at.x, s.y - at.y) / PX_PER_TILE);

/** Scratch list for the per-frame callers. */
const SITES: ExileSite[] = [];

/** While you are an Exile: the open site nearest your commander and how far it is (tiles); null otherwise. */
export function exileTarget(w: StatusWorld, sites: ExileSite[] = SITES): { site: ExileSite; tiles: number } | null {
  const v = w.view;
  if (!v?.you.exile || !w.info) return null;
  const at = commanderPos(w);
  if (!at) return null;
  const site = nearestSite(exileSites(v, w.info, sites), at.x, at.y);
  return site ? { site, tiles: siteTiles(site, at) } : null;
}

// ------------------------------------------------------------------------------------------ status rows
export type StatusTone = 'bad' | 'warn' | 'good' | 'info';

export interface StatusRow {
  kind: 'exile' | 'relaunch' | 'salvage' | 'channel';
  /** 'EXILE' · 'CORE RELAUNCH' · 'CORE IN FLIGHT' · 'SALVAGING' · 'SMASH & GRAB'. */
  title: string;
  /** The number that matters: the time left ('1:12') or the share done ('45%'). */
  value: string;
  /** What to do or what is going on ('REACH A DERELICT CORE: 42 TILES'). */
  sub: string;
  /** The sub-line in a few words, for narrow strips. */
  brief: string;
  /** The bar, 0..1 filled (−1 = none), and its colour. */
  bar: number;
  barTone: StatusTone;
  tone: StatusTone;
  /** Blink the value: the Exile's last seconds. */
  urgent: boolean;
  /** Where a tap on the row looks (world px): the site to reach, the landing spot, what is being taken apart or robbed; null = nowhere. */
  look: { x: number; y: number } | null;
}

function row(kind: StatusRow['kind'], title: string, tone: StatusTone): StatusRow {
  return { kind, title, value: '', sub: '', brief: '', bar: -1, barTone: tone, tone, urgent: false, look: null };
}

/** Where a Relaunch under way lands: the Core's top-left tile and its centre in world px; null with none. */
export function landingSpotOf(v: ViewSnapshot): { tx: number; ty: number; x: number; y: number } | null {
  const r = v.you.relaunch;
  return r ? { tx: r.tx, ty: r.ty, x: (r.tx + CORE_SIZE / 2) * PX_PER_TILE, y: (r.ty + CORE_SIZE / 2) * PX_PER_TILE } : null;
}

const secsLeft = (untilTick: number, tick: number) => Math.ceil(Math.max(0, untilTick - tick) / TICK_RATE);

/** The rows to show, in order: Exile, Core Relaunch, salvage, an ability under way (written into `out`). */
export function statusRows(w: StatusWorld, out: StatusRow[] = []): StatusRow[] {
  out.length = 0;
  const v = w.view;
  if (!v || (v.phase !== 'grace' && v.phase !== 'live')) return out;
  const you = v.you;
  if (you.exile) out.push(exileRow(w, you.exile));
  if (you.relaunch) {
    const r = you.relaunch;
    const prep = r.stage === 'prep';
    const it = row('relaunch', prep ? 'CORE RELAUNCH' : 'CORE IN FLIGHT', prep ? 'warn' : 'info');
    it.value = clock(secsLeft(r.untilTick, v.tick));
    it.bar = 1 - Math.min(1, Math.max(0, r.untilTick - v.tick) / Math.max(1, r.ticks));
    it.look = landingSpotOf(v);
    it.sub = prep ? 'PRODUCTION HALTED, CORE EXPOSED' : 'LANDING ON THE MARKED SPOT';
    it.brief = prep ? 'CORE EXPOSED' : 'LANDING ON THE MARK';
    out.push(it);
  }
  if (you.salvage) out.push(salvageRow(w, you.salvage));
  if (you.channel) out.push(channelRow(w, you.channel));
  return out;
}

function exileRow(w: StatusWorld, ex: { untilTick: number; channel: number }): StatusRow {
  const v = w.view!;
  const it = row('exile', 'EXILE', 'bad');
  const secs = secsLeft(ex.untilTick, v.tick);
  it.value = clock(secs);
  it.urgent = secs <= EXILE_URGENT_SEC;
  const sites = w.info ? exileSites(v, w.info, SITES) : null;
  const at = commanderPos(w);
  const site = sites && at ? nearestSite(sites, at.x, at.y) : null;
  if (site) it.look = { x: site.x, y: site.y };
  if (ex.channel >= 0) {
    // Rebooting: the bar is the channel (damage restarts it, §13.5).
    const pct = Math.floor(ex.channel / 10);
    it.sub = `REBOOTING ${pct}%: DAMAGE RESETS IT`;
    it.brief = `REBOOTING: ${pct}%`;
    it.bar = ex.channel / 1000;
    it.barTone = 'good';
    return it;
  }
  // On the way: the bar drains with the time left.
  it.bar = Math.min(1, Math.max(0, ex.untilTick - v.tick) / (EXILE.durationSec * TICK_RATE));
  if (site && at) {
    const tiles = siteTiles(site, at);
    it.sub = `REACH A DERELICT CORE: ${tiles} TILES`;
    it.brief = `DERELICT CORE: ${tiles} TILES`;
  } else if (sites && sites.length === 0) {
    it.sub = it.brief = 'NO DERELICT CORE LEFT';
  } else {
    it.sub = it.brief = 'REACH A DERELICT CORE';
  }
  return it;
}

/** Something your ship does to `s.id`: the share done, and where that is. */
function progressRow(w: StatusWorld, kind: StatusRow['kind'], title: string, s: { id: number; progress: number }): StatusRow {
  const it = row(kind, title, 'good');
  it.value = `${Math.floor(s.progress / 10)}%`;
  it.bar = s.progress / 1000;
  const o = w.structures.get(s.id);
  const u = w.units.get(s.id);
  if (o) it.look = { x: (o.tx + o.w / 2) * PX_PER_TILE, y: (o.ty + o.h / 2) * PX_PER_TILE };
  else if (u) it.look = { x: u.x / SUB_PER_PX, y: u.y / SUB_PER_PX };
  return it;
}

function channelRow(w: StatusWorld, ch: { ability: string; id: number; progress: number }): StatusRow {
  const sig = signatureOf(w.info, w.view!.you.pid);
  const name = sig?.id === ch.ability && sig.name ? sig.name : ch.ability.replace(/_/g, ' ');
  const it = progressRow(w, 'channel', name.toUpperCase(), ch);
  const def = (w.structures.get(ch.id) ?? w.units.get(ch.id))?.def ?? '';
  const what = hasStructureDef(def) ? structureDef(def).name : hasUnitDef(def) ? unitDef(def).name : '';
  it.brief = 'STAY CLOSE';
  it.sub = what ? `${what.toUpperCase()}: ${it.brief}` : it.brief;
  return it;
}

function salvageRow(w: StatusWorld, s: { id: number; progress: number }): StatusRow {
  const it = progressRow(w, 'salvage', 'SALVAGING', s);
  const target = w.structures.get(s.id);
  const def = target?.def ?? '';
  if (def === 'derelict_core') {
    // §13.5: denying the site pays steel and circuits (faction income traits change how much, so no numbers).
    const mats = Object.keys(EXILE.salvageReward).map((m) => m.toUpperCase());
    it.sub = `DERELICT CORE: ${mats.join(', ')}`;
    it.brief = 'DERELICT CORE';
  } else {
    it.sub = it.brief = def && hasStructureDef(def) ? `DERELICT ${structureDef(def).name.toUpperCase()}` : 'DERELICT';
  }
  return it;
}
