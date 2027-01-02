// Whose ground is whose, as far as you know it (§13.1, D-CLIENT-71): what the radar and the Tactical View tint, and the share of
// the map the scoreboard gives you. Your own Build Area comes with the view. Everybody else's is worked out from the Cores and Core
// Towers you see or remember (§12.4), so it follows the fog and the ghosts.
import { CORE_TIERS, SUB_PER_TILE, structureDef } from '@fallpoint/shared';
import type { GhostView, StructureView } from '@fallpoint/shared/net/index';
import { paintDisc } from '@fallpoint/shared/sim/buildarea';
import { dataStat } from '@fallpoint/shared/sim/traits';
import type { AimWorld } from './aim';
import { areaRadius, factionOf } from './fields';

type Land = Pick<AimWorld, 'info' | 'view' | 'me'>;

export interface Territory {
  /** Who holds each tile: a player's id + 1, or 0 for nobody you know of. */
  holder: Uint8Array;
  /** Your Severed ground (§9.1): 1 per tile. */
  severed: Uint8Array | null;
  /** How much of the map your Build Area covers, 0..1. */
  share: number;
  /** Different for every picture there has been. */
  version: number;
}

let versions = 0;
/** The last picture for each client, and what it was made from. */
const known = new WeakMap<Land, { view: Land['view']; own: Uint8Array | null; key: string; land: Territory }>();

/** The tier of somebody's Core, by the HP it can have. */
function tierOf(w: Land, core: StructureView | GhostView): number {
  const off = (tier: 1 | 2 | 3) => Math.abs(core.maxHp - dataStat(factionOf(w, core.owner), 'structure', structureDef('core'), 'hp', CORE_TIERS[tier]!.hp));
  return ([1, 2, 3] as const).reduce((best, t) => (off(t) < off(best) ? t : best));
}

export function territoryOf(w: Land): Territory {
  const view = w.view!;
  const last = known.get(w);
  if (last?.view === view) return last.land;
  const { you, players, structures, ghosts } = view;
  const { mapW, mapH } = w.info!;
  const out = new Set(players.filter((p) => !p.alive).map((p) => p.id));
  const claims = (s: StructureView | GhostView) => s.owner >= 0 && s.owner !== w.me && s.state === 'active' && !out.has(s.owner) && (s.def === 'core' || !!structureDef(s.def).buildArea);
  const theirs = [...structures.filter(claims), ...ghosts.filter(claims)];
  const key = `${w.me} ${theirs.map((s) => `${s.id}:${s.owner}:${s.maxHp}`).join()}`;
  if (last && last.own === you.buildable && last.key === key) {
    last.view = view;
    return last.land;
  }

  const holder = new Uint8Array(mapW * mapH);
  const team = (pid: number) => w.info!.players[pid].team;
  const ally = (s: { owner: number }) => team(s.owner) === team(w.me);
  // Later ones lie on top: enemies, allies, you.
  for (const s of [...theirs.filter((s) => !ally(s)), ...theirs.filter(ally)]) {
    const core = theirs.find((c) => c.owner === s.owner && c.def === 'core');
    const r = areaRadius(w, s.owner, structureDef(s.def), core ? tierOf(w, core) : 1, true);
    paintDisc(holder, mapW, mapH, (s.tx + s.w / 2) * SUB_PER_TILE, (s.ty + s.h / 2) * SUB_PER_TILE, Math.floor(r * SUB_PER_TILE), s.owner + 1);
  }
  let mine = 0;
  you.buildable?.forEach((b, i) => {
    if (!b) return;
    holder[i] = w.me + 1;
    mine++;
  });
  const land = { holder, severed: you.severed, share: mine / holder.length, version: ++versions };
  known.set(w, { view, own: you.buildable, key, land });
  return land;
}
