# FALLPOINT M1c/M1d/M1e implementation contract

Repo: /home/user/Siege-Conquer (pnpm monorepo). Game design: PLAN.md (authoritative; follow it exactly).
Shared sim code: packages/shared/src/sim/**. Data (every number): packages/shared/src/data/**.
Existing decisions: docs/DECISIONS.md (read it; don't contradict it). Tick order: packages/shared/src/sim/sim.ts
(stepWorld): updateTech → applyCommands → production → construction → economy → commander → behavior →
pathing → movement → rebuildSpatial → combat → deaths → royale → mapEvents → matchflow → vision.

## Global rules (all tracks)
- Determinism: integer/fixed-point math in the sim (lint bans Math.random, float trig (Math.sin/cos/atan2/
  sqrt...), Date and performance in sim/math/mapgen; see eslint.config.js — use math/trig.ts (atan2Int,
  dir16, sin/cos tables) and math/fixed.ts (isqrt, dist2...)). Floats only where results are floored
  immediately and can't diverge. Iterate Maps in insertion (id) order; sort by id when collecting.
  Randomness only via world.rng.<stream> (combat → world.rng.combat). No wall clock.
- Units: 1 tile = 4096 sub-units (SUB_PER_TILE), HALF_TILE = 2048; 20 ticks/s; angles 0..1023 (0 = east,
  256 = south); cash & materials in milli (×1000); satisfaction in ppm (1e6 = 100%).
- Every number goes in packages/shared/src/data/** (constants.ts has COMBAT, ECON, GUARDIAN, VISION...). If you
  need a new number, add it to data/constants.ts (only append new keys/objects; don't reorder) — the plan's
  numbers win.
- Don't silently invent mechanics: when PLAN.md is silent, pick the simplest option and REPORT it as a
  decision row in your final output (format: `| D-<AREA>-<n> | decision | why | files |`). Do NOT edit
  docs/DECISIONS.md yourself (other tracks run concurrently); the integrator appends your rows.
- Only edit files your track OWNS (below). If you truly need a change in a file you don't own, make the
  smallest possible change, and list it explicitly in your report ("foreign edits").
- Tests: vitest, files in packages/shared/src/sim/__tests__/*.test.ts; reuse helpers.ts (testSim, core,
  player, commander, run, nearCore, placeUnit, rich, wire, moveCore). Test helpers.ts may be extended
  (append-only, no changes to existing helpers' behavior).
- Checks before you finish: `cd /home/user/Siege-Conquer && pnpm --filter @fallpoint/shared exec tsc --noEmit -p .`,
  `npx eslint <your files>`, `npx vitest run <your test files>`, and finally `npx vitest run` (whole suite).
  Errors that come only from files another concurrent track owns are not yours: don't edit those files,
  mention them in your report.
- Never use git commit/push/reset/checkout/stash. Leave changes in the working tree.
- Performance matters: M1 target is 500 units on a 256² map < 8 ms/tick total. Use the spatial hash
  (sim/spatial.ts forUnitsInRadius / unitsInRadius, rebuilt after movement; combat runs after it) for
  radius queries, not world.units scans per unit. Stagger expensive scans (e.g. acquisition every 4–10
  ticks per unit, offset by id).

## Shared state conventions (cross-track)
- Unit weapon target: `u.targetId` (entity id, 0 = none). Set by behavior (ordinary units), commander.ts
  (the commander), combat (turret structures: `s.targetId`). Combat FIRES only; it never moves units.
  Combat clears `targetId` (→ 0) when the target died / became invalid. Behavior re-acquires.
- Force-fire point: `u.fx.groundTarget = { x, y }` (sub-units) set by behavior for attack_ground orders and by
  commander.ts for manual fire; combat fires at it when `u.targetId === 0` and it's in range.
- `u.fx.forceTarget = true` when the current target came from an explicit attack order (allows force-fire on
  allies/neutrals).
- `u.lastFiredTick` set by combat whenever it fires (vision uses it for stealth reveal).
- Damage ONLY via sim/damage.ts damageEntity / damageArea (keeps grace, matrix, damage logs, stats). Deaths
  are processed by systems/deaths.ts (hp ≤ 0); no other system removes dead entities.
- Status effects only via sim/status.ts.
- Movement only via sim/nav.ts (issueMove, stopMoving, isMoving, arrived, nearestPassable, reachable,
  findPath, setSpeedCap, goalWasUnreachable, moveClassOf, passable).
- Visibility: sim/visibility.ts (canSee(world, viewerPid, e), teamCanSee, tileVisible, tileExplored,
  addRevealer for flares).
- Harvesters are driven by systems/harvest.ts (order {k:'harvest'}); behavior must leave units whose order
  is 'harvest' alone, and builders whose order is 'build' alone (construction.ts droneAI handles drones).
- Commander unit: `isCommander`, def `commander_t1..3`, player.commanderId, player.cmdr (CommanderInput),
  respawn via matchflow.spawnCommander(world, p).

## Cross-track API files (stubs already exist with fixed signatures; the OWNER fills the bodies)
- sim/targeting.ts — OWNER combat track. weaponsOf, primaryWeapon, weaponCanHit, isValidTarget,
  weaponRangeSub, distToTarget, inWeaponRange, weaponFor, findTarget.
- sim/status.ts — OWNER combat track. applyStatus, hasStatus, removeStatus, statusSpeedPct, canAct,
  statusTick (called from combat()).
- sim/veterancy.ts — OWNER deaths track. rankDamagePct, rankRangeBonus, awardXp, veterancySelfRepair.
- sim/pickups.ts — OWNER deaths track. spawnWreck, spawnLoot, grantPickup, pickupsTick (called from deaths()).
Signatures must not change (other tracks code against them); you may ADD exports.

## Tracks and file ownership
1. COMBAT (M1c): sim/targeting.ts, sim/status.ts, sim/systems/combat.ts, new sim/combat/*.ts helpers if
   wanted, tests __tests__/combat.test.ts, __tests__/status.test.ts. May make small, listed edits to
   sim/damage.ts.
2. DEATHS (M1c): sim/systems/deaths.ts, sim/veterancy.ts, sim/pickups.ts, tests __tests__/deaths.test.ts.
3. BEHAVIOR (M1d): sim/systems/behavior.ts (+ new sim/behavior/*.ts helpers), tests __tests__/behavior.test.ts.
4. COMMANDER (M1d): sim/systems/commander.ts, tests __tests__/commander.test.ts.
5. AI + E2E (M1e): packages/shared/src/ai/** (runner.ts exporting attachBots(sim) — see
   apps/client/src/net/bots.ts for the expected shape), tests __tests__/e2e.test.ts, determinism.test.ts,
   perf.test.ts (or under packages/shared/src/ai/__tests__).

## Extra conventions
- Shield Projector: combat sets `s.fx.absorbUntil = world.tick + DEFENSES.shieldAbsorbHoldTicks` whenever its
  bubble absorbs damage; economy adds `DEFENSES.shieldAbsorbExtraPU` demand while `absorbUntil > tick`.
- Defense numbers live in `DEFENSES` (data/constants.ts); combat numbers in `COMBAT`; Guardians in `GUARDIAN`.
- Power effects (§8.7): turret fire rate × the turret's Grid satisfaction (`satisfactionOf(world, s)` from
  sim/grid.ts; 0 → no fire); Guardian damage × the owner's Main Grid satisfaction (`mainSatisfaction`).
- Coolant (§10.2): a turret with `s.coolant` takes 0.5 water/s from its Grid store (`storeOf(world, s)` from
  systems/economy.ts → `store.take('water', milli)`) and fires 30% faster while water is available.
- Base commit for this work: afc085e (diff against it to see a track's changes).

## Combat & deaths as built (M1c)

- Combat aims `u.turretFacing` only. Behavior should turn the hull (`facing`) toward a target while the unit stands still.
- Combat drops `u.targetId` (and `fx.forceTarget`) the first combat tick after the target becomes invalid, including after it dies. Behavior re-acquires on its next pass.
- Stat-hook names: `damagePct` (percent, units and turrets) and `range` (tiles).
- `pointDefenseInterceptsPod(world, x, y, podOwner)` (combat) rolls Point Defense against drop pods. `spawnVault`, `spawnLoot`, `spawnWreck` and `grantPickup` (pickups) are for royale and the commander.
- `world.cache.onCoreDestroyed(world, core, killerOwner) → boolean` lets royale intercept a Core death (Exile Protocol). Returning true skips elimination.
- `e.fx.selfDestruct = true` before setting hp to 0 means no bounty, XP, wreck or "Unit lost." VOX.

## Behavior & commander as built (M1d)

- Unit orders live in `u.order` / `u.queue` (types.ts `Order`). Systems that hand a unit an order directly (production rally, harvest, AI) set `u.order` and issue the first move. Behavior picks it up from there and starts the next queued order when one finishes.
- Behavior skips commanders, units on `harvest` or `build` orders, units that can't act, and `u.fx.scripted` units. Units inside a transport are skipped; garrisoned units only pick targets (Hold rules).
- Idle units guard `u.fx.anchor`, set when they go idle. Stances are applied only while idle; explicit orders override them.
- Guardians (`tethered` flag): move goals are clamped to the tether. Outside it they get Tether lost and a `return_home` order. Repair Drones (`repairer`) beam with `u.buildTarget`.
- Engineer capture: `canCaptureStructure(world, pid, s)` (exported) is the rule. Capturing changes `s.owner` and calls `markStructuresChanged` for both sides. The Engineer is removed with `removeUnit`; it's consumed, not killed.
- Claims: units channel `pk.claim = { by, progress, total }`; the commander does the same for vaults and caches. `grantPickup` resolves the contents, and royale must resolve cache rolls inside it (M3).
- `repairStep` never heals a structure at 0 HP.
- Test helpers: `benchCommander(w, pid)` removes a commander without respawn; mark hand-aimed test units with `u.fx.scripted = true`.

## AI as built (M1e)

- `Sim.onTick(fn)` runs `fn(world, sim)` at the start of every `step()`, before commands are applied, and returns an unsubscribe function. Commands queued from a hook land that same tick.
- `attachBots(sim, only?)` (`packages/shared/src/ai/runner.ts`) creates one `Bot` per `isBot` player, or only for the listed ids, and returns `{ bots, detach }`. The client (`apps/client/src/net/bots.ts`) and, in M2, the server call it the same way.
- Bot tuning, build orders and army mixes live in `data/ai.ts` (`BOT_LEVELS`, `AI`, `BUILD_ORDERS`, `ARMY_MIX`, `ARMY_COUNTERS`). Ids there are common ids, mapped to the faction's reskins at use.
- `Bot.debug` exposes `{ mode, wave, step, goldKnown, enemyBase, actions }` for the balance lab and tests.
- Tests: `ai/__tests__/bot.test.ts` (runner, APM caps, reaction delay, fog fairness, base layout, waves, defense), `ai/__tests__/match.test.ts` (the M1 end-to-end bot match on the real sandbox) and `ai/__tests__/determinism.test.ts` (a 20-minute 4-bot match run twice in lockstep, checksums every 100 ticks). The 500-unit pathing benchmark stays in `sim/__tests__/nav.perf.test.ts`.
