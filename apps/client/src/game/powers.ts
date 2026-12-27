// The SPC tab's powers (§18.3: "superweapon, relaunch, faction specials"; D-CLIENT-32): Comms Array Sweep (§9.2) and
// Core Relaunch (§13.8) as cameos after the tab's buildables. Each shows its cost per use, why it can't be used (a
// block greys it out), a clock wipe while it recharges or waits for the match clock (Relaunch opens at 10:00), and a
// Relaunch under way (prep, then flight), whose landing spot can still be moved. A tap aims it (game/aim.ts); B, then
// its letter, does the same.
// Pure rules over the client view, shared by the sidebar, the phone build panel, their tooltips and info cards, and
// the controller's quick build. The sim re-checks everything.
import { RELAUNCH, TICK_RATE, UPGRADES, relaunchDescending, type Cost } from '@fallpoint/shared';
import type { MatchInfo, ViewSnapshot } from '@fallpoint/shared/net/index';
import { shortfall } from './actions';
import { clock } from './abilities';
import { drivesInstead, relaunchUnavailable, sweepUnavailable } from './aim';
import type { Intent } from './intents';

export type PowerId = 'sweep' | 'relaunch';

export interface PowerItem {
  kind: 'power';
  id: PowerId;
  tab: 'SPC';
  /** 'SWEEP' / 'CORE RELAUNCH'. */
  name: string;
  /** What one use costs now ({} = nothing to pay: Sweep once researched, Starfall's first Relaunch, moving a landing). */
  cost: Cost;
  /** Usable now: a tap aims it (a Relaunch under way: its new landing spot). */
  enabled: boolean;
  /** Why not ('' when ready): a block ('RESEARCH SWEEP AT A COMMS ARRAY') or the wait ('READY IN 0:42'); or the stage. */
  reason: string;
  /** The reason in a few words, for narrow rows (the phone's info row): 'NOT RESEARCHED', 'OPENS AT 10:00'. */
  brief: string;
  /** The reason is a block (the cameo greys out), not just a wait or a Relaunch under way. */
  blocked: boolean;
  /** The cost can be paid right now (Relaunch pays it all at the start). */
  afford: boolean;
  /** Its quick-build letter (B, then this, with the SPC tab open). */
  hotkey: string;
  /** Waiting for a clock (cooldown, or the match time it opens at): the share of the wait left, 0..1 (0 = none). */
  wait: number;
  /** Seconds left of the wait or the stage (−1 = none). */
  secs: number;
  /** A Relaunch under way: its stage ('' = none) and how much of that stage is done, 0..1. */
  stage: '' | 'prep' | 'flight';
  stageDone: number;
  /** Being aimed right now. */
  aiming: boolean;
  /** What a tap sends. */
  intent: Intent;
}

/** What the rules read (a GameClient plus the aim in progress; tests build it from plain objects). */
export interface PowerWorld {
  readonly view: ViewSnapshot | null;
  readonly info: MatchInfo | null;
  readonly me: number;
}

const NAME: Record<PowerId, string> = { sweep: 'SWEEP', relaunch: 'CORE RELAUNCH' };
const SHORT_NAME: Record<PowerId, string> = { sweep: 'SWEEP', relaunch: 'RELAUNCH' };
/** Compact forms of the fixed reasons (the rest are short already). */
const BRIEF: Record<string, string> = {
  'RESEARCH SWEEP AT A COMMS ARRAY': 'NOT RESEARCHED',
  'NEEDS A POWERED COMMS ARRAY': 'NO POWERED COMMS',
  'WEAPONS FREE FIRST': 'AFTER GRACE',
  'THE CARAVAN DRIVES INSTEAD': 'CARAVAN DRIVES',
};
const HOTKEY: Record<PowerId, string> = { sweep: 'S', relaunch: 'L' };
const DESC: Record<PowerId, string> = {
  sweep: `Reveal radius ${UPGRADES.sweep.radius} at any explored spot for ${UPGRADES.sweep.durationSec} s, stealthed and burrowed units too. ${UPGRADES.sweep.cooldownSec} s cooldown.`,
  relaunch: `${RELAUNCH.prepSec} s prep (production stops, your Core is exposed), then it lands ${RELAUNCH.flightSec} s later on explored ground ${RELAUNCH.minDistFromEnemyCore}+ tiles from enemy Cores. ${Math.round(RELAUNCH.cooldownSec / 60)}:00 cooldown.`,
};
const NO_COST: Cost = {};

/** The power's name, hotkey letter and one-line description (tooltips, info cards). */
export function powerName(id: PowerId): string {
  return NAME[id];
}
/** 'SWEEP' / 'RELAUNCH', for narrow rows. */
export function powerShortName(id: PowerId): string {
  return SHORT_NAME[id];
}
export function powerDesc(id: PowerId): string {
  return DESC[id];
}
export function isPowerId(id: string): id is PowerId {
  return id === 'sweep' || id === 'relaunch';
}

function item(id: PowerId, aimKind: string | null): PowerItem {
  return {
    kind: 'power',
    id,
    tab: 'SPC',
    name: NAME[id],
    cost: NO_COST,
    enabled: false,
    reason: '',
    brief: '',
    blocked: false,
    afford: true,
    hotkey: HOTKEY[id],
    wait: 0,
    secs: -1,
    stage: '',
    stageDone: 0,
    aiming: aimKind === id,
    intent: id === 'sweep' ? { t: 'Sweep' } : { t: 'Relaunch' },
  };
}

/** Wait `left` ticks out of `span`: the wipe, the clock and the reason ('READY IN 0:42'). */
function waitFor(it: PowerItem, left: number, span: number, label: string): void {
  if (left <= 0) return;
  it.wait = Math.min(1, left / Math.max(1, span));
  it.secs = Math.ceil(left / TICK_RATE);
  it.reason = it.brief = `${label} ${clock(it.secs)}`;
}

/** A block: the cameo greys out with `reason` (and its compact form). */
function block(it: PowerItem, reason: string, brief = BRIEF[reason] ?? reason): PowerItem {
  it.reason = reason;
  it.brief = brief;
  it.blocked = true;
  return it;
}

/** Ready to start now: it lights the SPC tab. A Relaunch under way doesn't, though a tap still moves its landing. */
export const powerReady = (p: PowerItem): boolean => p.enabled && !p.stage;

/**
 * The SPC tab's powers, in order: Sweep, then Core Relaunch (none for the Iron Caravan, which drives instead).
 * `aimKind`: the power being aimed now (ClientState.aim?.kind), for its highlight.
 */
export function spcPowers(w: PowerWorld, aimKind: string | null = null, out: PowerItem[] = []): PowerItem[] {
  out.length = 0;
  const v = w.view;
  if (!v) return out;
  out.push(sweepPower(v, w.me, aimKind));
  if (!drivesInstead(v, w.info)) out.push(relaunchPower(v, w.info, aimKind));
  return out;
}

function sweepPower(v: ViewSnapshot, me: number, aimKind: string | null): PowerItem {
  const it = item('sweep', aimKind);
  const hard = sweepUnavailable(v, me);
  if (hard) return block(it, hard);
  waitFor(it, v.you.sweepReadyTick - v.tick, UPGRADES.sweep.cooldownSec * TICK_RATE, 'READY IN');
  it.enabled = it.wait === 0;
  return it;
}

function relaunchPower(v: ViewSnapshot, info: MatchInfo | null, aimKind: string | null): PowerItem {
  const you = v.you;
  const it = item('relaunch', aimKind);
  const r = you.relaunch;
  if (r) {
    // Under way: the stage's wipe and clock. It can't be cancelled (§13.8), but until the pod starts down a tap aims a
    // new landing spot, for free (D-BR-16).
    const left = Math.max(0, r.untilTick - v.tick);
    it.enabled = v.phase === 'live' && !relaunchDescending(r, v.tick);
    it.stage = r.stage;
    it.stageDone = 1 - Math.min(1, left / Math.max(1, r.ticks));
    it.secs = Math.ceil(left / TICK_RATE);
    it.reason = `${r.stage === 'prep' ? 'LAUNCHING IN' : 'LANDING IN'} ${clock(it.secs)}`;
    it.brief = `${r.stage === 'prep' ? 'LAUNCH IN' : 'LANDS IN'} ${clock(it.secs)}`;
    return it;
  }
  it.cost = you.relaunchFree ? NO_COST : RELAUNCH.cost;
  const short = you.relaunchFree ? '' : shortfall(v, RELAUNCH.cost);
  it.afford = !short;
  // Before 10:00 (all of the grace period too, which never outlasts it) the cameo counts down to it.
  if (v.matchSec < RELAUNCH.availableSec && you.alive && !you.exile && v.phase !== 'ended') {
    const left = Math.round((RELAUNCH.availableSec - v.matchSec) * TICK_RATE);
    waitFor(it, left, RELAUNCH.availableSec * TICK_RATE, '');
    it.reason = `AVAILABLE AT ${clock(RELAUNCH.availableSec)}`;
    it.brief = `OPENS AT ${clock(RELAUNCH.availableSec)}`;
    return it;
  }
  const hard = relaunchUnavailable(v, info);
  if (hard) return block(it, hard);
  waitFor(it, you.relaunchReadyTick - v.tick, RELAUNCH.cooldownSec * TICK_RATE, 'READY IN');
  if (it.wait) return it;
  if (short) return block(it, short, shortfall(v, RELAUNCH.cost, true));
  it.enabled = true;
  return it;
}
