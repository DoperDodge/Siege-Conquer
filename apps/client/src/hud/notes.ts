// What a building of yours says about itself beyond its state: why an Energy Barrier emitter holds no beam (§10.1), what a
// Mass Driver is doing (§8.5.7), what an isolated Grid holds (§8.5.3); and, whoever has it, how strong a Shield Projector's
// shield is (§10.2) and what a Derrick pays during a surge (docs/IDEAS.md #1); how much is in a Capacitor Bank (§15.5).
// Short for the selection panel, in full for the info card. And how full a building or a transport is, how full a unit's battery,
// how much harder it hits because of your surplus, and what your power readout says (§15.5).
import { DEFENSES, ECON, MASS_DRIVER, SURGE, TICK_RATE, hasStructureDef, structureDef, unitDef } from '@fallpoint/shared';
import { SF, type StructureView, type UnitView } from '@fallpoint/shared/net/index';
import { ELECTRIC_ARMY } from '@fallpoint/shared/sim/fields';
import { traitParams } from '@fallpoint/shared/sim/traits';
import { barrierTrouble } from '../game/barriers';
import { surgeStage } from '../game/br';
import type { GameClient } from '../game/client';
import { driverState, holdings } from '../game/drivers';
import { LOW_BATTERY, factionOf, fedBoost, surplusBoost, surplusPay } from '../game/fields';
import { holds } from '../game/orders';
import { fmtClock, fmtInt, powerModel } from './model';
import { INK } from './panel';
import type { TooltipSpec } from './regions';
import { textWidth } from './text';

export interface Note {
  /** For the panel's info line, after the HP. */
  text: string;
  /** For the info card. */
  full: string;
  color: number;
  /** Matters more than a weak Grid: it takes the place of LOW POWER in the panel. */
  first?: boolean;
}

const REACH = `UP TO ${MASS_DRIVER.range} TILES AWAY`;

function barrierNote(client: GameClient, s: StructureView): Note | null {
  switch (barrierTrouble(client, s)) {
    case 'alone':
      return { text: 'NEEDS A 2ND IN LINE', full: `NO BEAM: PLACE ANOTHER EMITTER IN LINE, UP TO ${DEFENSES.energyBarrierMaxGap} TILES AWAY`, color: INK.warn };
    case 'down':
      return { text: 'BEAM DOWN', full: 'BEAM DOWN: BOTH EMITTERS NEED POWER AND A CLEAR LINE', color: INK.warn };
    default:
      return null;
  }
}

function driverNote(client: GameClient, s: StructureView): Note | null {
  const d = driverState(client, s);
  if (!d) return null;
  if (d.k === 'none') return { text: 'NO DRIVER IN REACH', full: `NOTHING TO SEND TO: BUILD A DRIVER AT YOUR BASE, OR ONE HALFWAY, ${REACH}`, color: INK.warn };
  if (d.k === 'catch') {
    if (!d.from) return { text: 'WAITS FOR BUNDLES', full: `NO DRIVER SENDS HERE YET: BUILD ONE AT AN OUTPOST, ${REACH}`, color: INK.info };
    const text = d.from === 1 ? '1 DRIVER SENDS HERE' : `${d.from} DRIVERS SEND HERE`;
    return { text, full: text, color: INK.info };
  }
  const mat = d.mat?.toUpperCase();
  if (d.full) return { text: `BASE FULL: ${mat}`, full: `YOUR BASE HAS NO ROOM FOR MORE ${mat}: BUILD DEPOTS THERE`, color: INK.warn };
  const ready = d.have >= MASS_DRIVER.bundle;
  const next = !mat ? 'NOTHING TO SEND' : ready ? `SENDS ${mat}` : `${d.have}/${MASS_DRIVER.bundle} ${mat}`; // (room for AETHERITE)
  const way = `SENDS ${MASS_DRIVER.bundle} AT A TIME TO YOUR ${d.home ? 'BASE' : 'NEXT OUTPOST'}`;
  return { text: next, full: !mat ? way : `${way}. NEXT: ${ready ? mat : next}`, color: INK.info };
}

function surgeNote(client: GameClient, s: StructureView): Note | null {
  const v = client.view;
  const g = v?.you.surge;
  if (!v || !g || g.tx !== s.tx || g.ty !== s.ty) return null;
  const stage = surgeStage(g, v.tick);
  if (!stage) return null;
  const left = (tick: number) => fmtClock(Math.ceil((tick - v.tick) / TICK_RATE));
  const pay = `PAYS $${ECON.derrickPerSec * SURGE.payMult}/S`;
  if (stage === 'soon') return { text: `SURGE IN ${left(g.from)}`, full: `POWER SURGE IN ${left(g.from)}: ${pay} FOR ${fmtClock((g.until - g.from) / TICK_RATE)}`, color: INK.surge };
  return { text: `${pay}: ${left(g.until)}`, full: `POWER SURGE: ${pay} FOR ANOTHER ${left(g.until)}`, color: INK.surge };
}

function shieldNote(client: GameClient, s: StructureView): Note | null {
  const shield = hasStructureDef(s.def) ? structureDef(s.def).shield : undefined;
  if (!shield || s.state !== 'active' || !client.view) return null;
  const note = (text: string, full: string, color: number): Note => ({ text, full, color, first: true });
  if (s.flags & SF.SHIELD) return note(`SHIELD ${fmtInt(s.shield)}`, `SHIELD ${fmtInt(s.shield)}/${fmtInt(shield.hp)}: TAKES ENEMY FIRE WITHIN ${shield.radius} TILES`, INK.info);
  if (s.shield >= 0) return note('SHIELD DOWN', 'SHIELD DOWN: NO POWER', INK.warn);
  const left = fmtClock(Math.ceil((-s.shield - client.view.tick) / TICK_RATE));
  return note(`SHIELD BACK ${left}`, `SHIELD BROKEN: BACK IN ${left}`, INK.warn);
}

function chargeNote(client: GameClient, s: StructureView): Note | null {
  const pu = client.view?.you.charge[s.id];
  const of = hasStructureDef(s.def) ? structureDef(s.def).batteryPU : undefined;
  if (pu === undefined || !of || s.state !== 'active') return null;
  return { text: `${fmtInt(pu)} PU`, full: `HOLDS ${fmtInt(pu)} OF ${fmtInt(of)} PU`, color: INK.info };
}

/** What is worth knowing about `s`, or null. */
export function buildingNote(client: GameClient, s: StructureView): Note | null {
  return surgeNote(client, s) ?? barrierNote(client, s) ?? driverNote(client, s) ?? shieldNote(client, s) ?? chargeNote(client, s);
}

/** How full a building or a transport is (§11.9); of an enemy's only that somebody is in it. */
export function menNote(client: GameClient, x: StructureView | UnitView): Omit<Note, 'full'> | null {
  const h = holds(client, x.id);
  const building = 'men' in x;
  if (h) return { text: `${building ? 'GARRISON' : 'ABOARD'} ${h.used}/${h.cap}`, color: INK.text };
  return building && x.flags & SF.MANNED ? { text: 'MANNED', color: INK.warn } : null;
}

/** What is left in a unit's battery (§15.5). Of an enemy's nobody tells you. */
export function batteryNote(client: GameClient, u: UnitView): Note | null {
  if (u.charge < 0) return null;
  const left = `BATTERY ${u.charge}%`;
  if (u.charge > 0) return { text: left, full: `${left}: FILLS UP IN YOUR POWER FIELDS`, color: u.charge > LOW_BATTERY ? INK.info : INK.warn };
  const loss = traitParams(factionOf(client, u.owner), ELECTRIC_ARMY)?.lossPct;
  return { text: 'BATTERY EMPTY', full: `BATTERY EMPTY: ${loss}% SLOWER TO MOVE AND FIRE UNTIL IT IS BACK IN A POWER FIELD`, color: INK.bad };
}

/** How much harder a Thunder Walker of yours hits because of your surplus (§15.5), or an Arclight because of its comrades (D-FAC-43). */
export function boostNote(client: GameClient, u: UnitView): Note | null {
  if (u.owner !== client.me) return null;
  const note = (pct: number, each: string, max: number): Note => ({ text: `+${pct}% DAMAGE`, full: `+${pct}% DAMAGE: ${each}, ${max}% AT MOST`, color: pct ? INK.good : INK.dim });
  const surplus = surplusBoost(client, u.def);
  if (surplus >= 0) {
    const { perPU, maxPct } = unitDef(u.def).surplusBoost!;
    return note(surplus, `1% FOR EVERY ${perPU} PU/S OF SURPLUS POWER`, maxPct);
  }
  const fed = fedBoost(client, u);
  if (fed < 0) return null;
  const { type, radius, pct, maxPct } = unitDef(u.def).fedBy!;
  return note(fed, `${pct}% FOR EVERY OTHER ${type.toUpperCase()} UNIT WITHIN ${radius} TILES`, maxPct);
}

/** What the power readout says when it is read: what your Main Grid makes, needs and stores, and what the rest brings in. */
export function powerReadout(client: GameClient): TooltipSpec {
  const p = client.view?.you.power;
  if (!p) return { title: 'POWER' };
  const k = (milli: number) => Math.round(milli / 1000);
  const { state } = powerModel(p, 1);
  const lines: { text: string; color: number }[] = [
    { text: `GEN ${k(p.gen)} PU/S`, color: INK.good },
    { text: `USE ${k(p.demand)} PU/S`, color: state === 'ok' ? INK.text : state === 'low' ? INK.warn : INK.bad },
  ];
  if (p.cap > 0) lines.push({ text: `BATTERY ${k(p.stored)}/${k(p.cap)}`, color: INK.info });
  const pay = surplusPay(client);
  if (pay) lines.push({ text: `SURPLUS SOLD: ${pay.filling ? 'ONCE THE BATTERIES ARE FULL' : `$${Math.round(pay.now * 10) / 10}/S ($${pay.max} AT MOST)`}`, color: pay.now ? INK.gain : INK.dim });
  return { title: `POWER ${Math.round(p.satisfaction / 10)}%`, lines };
}

/** "HOLDS 120 IRON, 30 COPPER" for a building on an isolated Grid of yours, else ''. Within `w` px: the rest is counted. */
export function holdingsText(client: GameClient, s: StructureView, w = Infinity): string {
  const list = holdings(client, s).map(([m, n]) => `${fmtInt(n)} ${m.toUpperCase()}`);
  for (let n = list.length; n > 0; n--) {
    const text = `HOLDS ${list.slice(0, n).join(', ')}${n < list.length ? ` +${list.length - n}` : ''}`;
    if (n === 1 || textWidth(text) <= w) return text;
  }
  return '';
}
