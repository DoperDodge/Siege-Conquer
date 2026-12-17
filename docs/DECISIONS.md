# Decisions log

Per PLAN.md "How to use this document" rule 4: when something is missing or ambiguous, choose the simplest
option and log it here. Each entry: id · decision · why · where.

| ID | Decision | Why | Where |
|---|---|---|---|
| D-001 | `PLAN.md` stays at the repo root (not `docs/PLAN.md`). | It's the owner's file; moving it would break their links. | — |
| D-002 | `@fallpoint/shared` ships TypeScript source (no build step); the server is bundled with esbuild, the client with Vite. | Simplest monorepo setup; one source of truth for sim code. | `packages/shared/package.json`, `apps/server/build.mjs` |
| D-003 | PRNG is **xoshiro128\*\*** seeded via splitmix32 instead of PCG32. | §21.3 says "e.g., PCG32"; xoshiro128** is the same quality class and needs only 32-bit ops (no 64-bit emulation). One stream per subsystem via `Rng.stream(seed, name)`. | `math/prng.ts` |
| D-004 | Trig tables (`sin` quarter-wave, `atan`) generated once and committed as integer literals. | Guarantees no engine-dependent float trig at runtime (§21.3 lint rule). | `math/tables.gen.ts` |
| D-005 | ECS-lite uses id-ordered `Map`s of plain entity records with integer fields; typed arrays (struct-of-arrays) are used for the hot per-tile grids (occupancy, vision counts, explored, nav, buildable). | Simpler for 60+ unit types with rich state; iteration order is deterministic because ids are monotonic and Maps preserve insertion order. Revisit if profiling (M1 ✅ "500 units < 8 ms/tick") demands SoA for units. | `sim/types.ts` |
| D-006 | Cash and materials are integer **milli-units**; HP is whole points; positions are sub-units (1 tile = 4096). | §21.3/§21.6. | `math/fixed.ts` |
| D-007 | Plans are `Structure` records with `state: 'plan'`; they don't occupy tiles or block movement until construction starts (`building`). | Mindustry behavior; keeps "plans persist server-side" simple. | `sim/types.ts`, `sim/world.ts` |
| D-008 | Command handlers self-register via `defineCommand()` in the system that owns them. | Lets subsystems evolve independently without one giant switch. | `sim/systems/apply.ts` |
| D-009 | Faction income multipliers (Plunder ×1.75 etc.) apply to every income source **except** refunds of cancelled plans/queues, cash transfers between teammates and crafting conversions. Selling a structure counts as income. | §15.1 says "every income source"; refunds and conversions aren't income. | `sim/traits.ts` |
| D-010 | Until a faction's roster is implemented (M4/M5), it uses a **generic archetype roster** (Rifleman, Rocket Trooper, Gun Buggy, Battle Tank, Artillery, Strike Jet, Gunship, Titan Walker) built from the §11.2 baselines. | M1's sandbox needs combat units; §11.3's common units are mostly non-combat. | `data/units.ts`, `data/registry.ts` |
| D-011 | Weapon damage per shot = DPS × cooldown / 20 (default cooldown 0.5 s). | The plan lists DPS; the sim needs discrete shots. | `data/weapons.ts` |
| D-012 | Neutral sites are structures owned by `NEUTRAL (−1)`; invulnerable ones use hp 99,999. | One entity model for capture, vision and rendering. | `data/structures.ts` |
| D-013 | Railway draining/overlap are set both in `railway.json` (`drainingSeconds`, `overlapSeconds`) and should be mirrored as `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` / `RAILWAY_DEPLOYMENT_OVERLAP_SECONDS` service variables. | §22.5; whichever Railway honors, both say the same thing. | `railway.json`, `docs/DEPLOY.md` |
| D-014 | Master palette is based on **Resurrect 64** (Lospec) plus a 4-color magenta team-ramp placeholder. | §19.1 rule 6. | `assets/palettes`, client `render/palette.ts` |
| D-015 | Extra fun/competitive features beyond PLAN.md live in `docs/IDEAS.md` (Overcharge Surges, Afterlife Vote, Medals, Commander Perks, Counter tooltips, Faction Draft, Daily Challenge, Photo Mode). Each is toggleable, data-driven, and scheduled into the milestone whose systems it builds on; none overrides the plan. | User asked for additions that make the game more fun/competitive; §27 lists perks as a backlog idea. | `docs/IDEAS.md` |
