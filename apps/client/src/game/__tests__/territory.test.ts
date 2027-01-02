// Whose ground is whose on the maps (§13.1): your own Build Area as the simulation says, everybody else's as far as you know it.
import '@fallpoint/shared';
import { CORE_TIERS, FACTION_IDS, factionStructureId, type FactionId } from '@fallpoint/shared';
import { buildMatchInfo, buildView, type GhostView, type StructureView, type ViewSnapshot } from '@fallpoint/shared/net/index';
import { buildAreaMask, isSevered } from '@fallpoint/shared/sim/buildarea';
import { placeBuilt } from '@fallpoint/shared/sim/systems/construction';
import type { World } from '@fallpoint/shared/sim/types';
import { markStructuresChanged, removeStructure, structureMaxHp } from '@fallpoint/shared/sim/world';
import { PLAIN, core, madeUp, run, testSim, weaponsFree } from '@fallpoint/shared/sim/__tests__/helpers';
import { describe, expect, it } from 'vitest';
import { info, struct, view } from '../../hud/__tests__/helpers';
import { territoryOf } from '../territory';

const look = (w: World, pid = 0) => ({ info: buildMatchInfo(w, pid), view: buildView(w, pid), me: pid });
/** Tiles where the two disagree. */
const wrong = (a: ArrayLike<number | boolean>, b: ArrayLike<number | boolean>) => Array.from(a).filter((v, i) => !!v !== !!b[i]).length;

/** Its buildings have a quarter less HP: a grown Core of theirs has about as many as somebody else's smaller one. */
const SOFT = madeUp('soft', { traits: [{ id: 'soft', name: 'Soft', desc: '', params: {}, mods: [{ of: ['structures'], pct: { hp: 75 } }] }] });

/** A fight both sides can watch whole (no fog, no Grace Veils): player 1 plays `faction`; each has a Core of that tier and a tower. */
function rivals(faction: FactionId, tier: 1 | 2 | 3) {
  const sim = testSim({ factions: [PLAIN, faction], settings: { fog: 'off' } });
  const w = sim.world;
  weaponsFree(w);
  for (const pid of [0, 1]) {
    const c = core(sim, pid);
    w.players[pid].coreTier = tier;
    c.hp = c.maxHp = structureMaxHp(w, 'core', pid);
    const def = factionStructureId(w.players[pid].faction, 'core_tower');
    placeBuilt(w, def, pid, c.tx - 28, c.ty + 2);
    markStructuresChanged(w, pid);
  }
  run(sim, 4);
  return { sim, w };
}

describe('territory as the simulation has it', () => {
  it('is your own Build Area tile by tile', () => {
    const { w } = rivals(PLAIN, 2);
    const t = territoryOf(look(w));
    expect(wrong(t.holder.map((h) => (h === 1 ? 1 : 0)), buildAreaMask(w, 0))).toBe(0);
    expect(t.share).toBeCloseTo(buildAreaMask(w, 0).reduce((a, b) => a + b, 0) / (256 * 256), 6);
  });

  it('is everybody else\'s as far as their Cores and towers reach, whatever their faction and the tier of their Core', () => {
    for (const faction of [...FACTION_IDS, SOFT]) {
      for (const tier of [1, 2, 3] as const) {
        const { w } = rivals(faction, tier);
        const t = territoryOf(look(w));
        expect(wrong(t.holder.map((h) => (h === 2 ? 1 : 0)), buildAreaMask(w, 1)), `${faction} T${tier}`).toBe(0);
      }
    }
  });

  it('knows your Severed ground', () => {
    const { sim, w } = rivals(PLAIN, 1);
    const c = core(sim, 0);
    const far = placeBuilt(w, 'core_tower', 0, c.tx - 50, c.ty + 2);
    run(sim, 4);
    expect(territoryOf(look(w)).severed!.some((v) => v)).toBe(false);
    for (const s of w.structures.values()) if (s.owner === 0 && s.def === 'core_tower' && s !== far) removeStructure(w, s);
    run(sim, 4);
    const t = territoryOf(look(w));
    const cut = Array.from(t.severed!, (_, i) => isSevered(w, 0, i));
    expect(cut.filter((v) => v).length).toBeGreaterThan(200);
    expect(wrong(t.severed!, cut)).toBe(0);
    for (let i = 0; i < cut.length; i++) if (cut[i]) expect(t.holder[i]).not.toBe(1);
  });
});

describe('what you know of theirs', () => {
  /** You have no ground; player 1 is the enemy, with the buildings given. */
  function known(structures: StructureView[], o: { ghosts?: GhostView[]; edit?: (v: ViewSnapshot) => void; team?: number } = {}) {
    const i = info();
    const v = view(5);
    if (o.team !== undefined) i.players[1].team = o.team;
    v.you.buildable = new Uint8Array(64 * 64);
    v.structures = structures;
    v.ghosts = o.ghosts ?? [];
    o.edit?.(v);
    return { info: i, view: v, me: 0 };
  }
  const held = (w: Parameters<typeof territoryOf>[0], pid = 1) => territoryOf(w).holder.filter((h) => h === pid + 1).length;
  const ghost = (s: StructureView): GhostView => ({ ...s, seenTick: 1, stale: false }) as unknown as GhostView;
  const CORE = struct(70, 1, 'core', 30, 30, 4, 4, { maxHp: CORE_TIERS[1]!.hp });
  const TOWER = struct(71, 1, 'core_tower', 50, 30, 2, 2);

  it('comes from Cores and towers, in sight or remembered', () => {
    const whole = held(known([CORE]));
    expect(whole).toBeGreaterThan(Math.PI * 18 * 18 * 0.97);
    expect(whole).toBeLessThan(Math.PI * 18 * 18 * 1.03);
    expect(held(known([CORE, TOWER]))).toBeGreaterThan(whole);
    expect(held(known([], { ghosts: [ghost(CORE)] }))).toBe(whole);
    expect(held(known([CORE], { ghosts: [ghost(TOWER)] }))).toBe(held(known([CORE, TOWER])));
    expect(held(known([]))).toBe(0);
  });

  it('a tower alone counts for a Core of the first tier until you have seen theirs', () => {
    const t1 = held(known([TOWER]));
    expect(t1).toBeGreaterThan(300);
    const grown = { ...CORE, maxHp: CORE_TIERS[3]!.hp };
    const both = territoryOf(known([TOWER, grown])).holder;
    const alone = territoryOf(known([grown])).holder;
    const more = both.filter((h, i) => h && !alone[i]).length;
    const before = territoryOf(known([TOWER])).holder.filter((h, i) => h && !alone[i]).length;
    expect(more).toBeGreaterThan(before);
  });

  it('nothing else claims any: other buildings, plans, building sites, a Core in the air, nobody\'s', () => {
    for (const s of [
      struct(72, 1, 'barracks', 30, 30, 2, 3),
      { ...TOWER, state: 'plan' as const },
      { ...TOWER, state: 'building' as const },
      { ...TOWER, state: 'selling' as const },
      { ...CORE, state: 'packed' as const },
      { ...CORE, owner: -1 },
    ]) expect(held(known([s])), `${s.def} ${s.state}`).toBe(0);
  });

  it('goes with the player: whoever is out holds nothing any more', () => {
    expect(held(known([], { ghosts: [ghost(CORE)], edit: (v) => (v.players[1] = { ...v.players[1], alive: false }) }))).toBe(0);
  });

  it('yours comes first, then your allies\'', () => {
    const mine = known([CORE], { edit: (v) => v.you.buildable!.fill(1, 0, 32 * 64) });
    const t = territoryOf(mine).holder;
    expect(t.slice(0, 32 * 64).every((h) => h === 1)).toBe(true);
    expect(t[33 * 64 + 31]).toBe(2);
    // Player 2 sides with you; the enemy's Core stands right beside theirs.
    const three = known([CORE, struct(80, 2, 'core', 34, 30, 4, 4, { maxHp: CORE_TIERS[1]!.hp })]);
    three.info.players.push({ id: 2, name: 'Pal', faction: 'plunder', team: 0, color: 2, isBot: true });
    three.view.players.push({ ...three.view.players[1], id: 2 });
    expect(territoryOf(three).holder[32 * 64 + 34]).toBe(3);
    three.info.players[2].team = 2;
    three.info.players[1].team = 0;
    expect(territoryOf({ ...three }).holder[32 * 64 + 34]).toBe(2);
  });

  it('is worked out once, and again when something about it changes', () => {
    const w = known([CORE]);
    const first = territoryOf(w);
    w.view = { ...w.view, tick: 6, structures: [...w.view.structures, struct(72, 1, 'barracks', 30, 30, 2, 3)] };
    expect(territoryOf(w)).toBe(first);
    const { version, holder } = first;
    w.view = { ...w.view, structures: [CORE, TOWER] };
    const more = territoryOf(w);
    expect(more.version).toBeGreaterThan(version);
    expect(more.holder).not.toEqual(holder);
    // Their Core grows, and the tower changes hands.
    w.view = { ...w.view, structures: [{ ...CORE, maxHp: CORE_TIERS[3]!.hp }, TOWER] };
    expect(held(w)).toBeGreaterThan(more.holder.filter((h) => h === 2).length);
    w.info.players.push({ id: 2, name: 'Third', faction: 'plunder', team: 2, color: 2, isBot: true });
    w.view = { ...w.view, structures: [CORE, TOWER] };
    expect(held(w, 2)).toBe(0);
    w.view = { ...w.view, structures: [CORE, { ...TOWER, owner: 2 }] };
    expect(held(w, 2)).toBeGreaterThan(300);
    w.view = { ...w.view, you: { ...w.view.you, buildableVersion: 99, buildable: new Uint8Array(64 * 64).fill(1) } };
    const own = territoryOf(w);
    expect(own.version).toBeGreaterThan(more.version);
    expect(own.share).toBe(1);
    expect(territoryOf(known([CORE])).version).not.toBe(own.version); // (another match, another picture)
  });
});
