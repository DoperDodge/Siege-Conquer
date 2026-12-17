# FALLPOINT — Game Design & Build Plan

> **Working title — rename freely.**
> A 2D, **true pixel art**, tile-based **battle royale RTS**. Command & Conquer–style armies, sidebar and superweapons, plus a Mindustry-style **flying commander ship that you pilot yourself**. Up to 12 players pick a landing spot, fall from orbit onto a fogged map, build an economy, hunt each other down with an inaccurate Locator, and fight until one core is left standing.

| | |
|---|---|
| **Doc version** | v1.0 (2026-12-16) |
| **Platforms** | Browser: PC (Windows x64 + ARM), iPad, phones. Installable PWA. |
| **Hosting** | Railway (Node.js game server + Postgres + Redis) |
| **Players** | 2–12 per match (FFA or teams), AI bots can fill slots |
| **Match length** | ~20–30 min (Small maps) to ~75–100 min (Worldscar) |

---

## How to use this document (for Claude Code / whoever builds it)

1. **Build in milestone order** (§26). Every milestone has acceptance criteria; don't start the next one until they pass.
2. **Every number is data.** All costs, timers, stats and radii live in `packages/shared/src/data/**`. Numbers in this doc are *starting values for playtesting*, not sacred.
3. **Precedence when things conflict:** §0 Quick Reference → system sections (§3–§14) → faction/map sections (§15–§16). Faction traits are explicit exceptions to system rules.
4. **Don't invent mechanics silently.** If something is missing or ambiguous, choose the simplest option and log it in `docs/DECISIONS.md`.
5. **Never block on art.** Use generated placeholder pixel sprites (§19.6) until real art exists.
6. **Server is the source of truth.** Clients never decide outcomes (§21–§22). This is what makes fog of war cheat-proof.

---

## Table of contents

0. [Quick reference](#0-quick-reference)
1. [Vision & design pillars](#1-vision--design-pillars)
2. [Glossary](#2-glossary)
3. [Match flow & timeline](#3-match-flow--timeline)
4. [Drop phase & landing](#4-drop-phase--landing)
5. [Grace period](#5-grace-period)
6. [Locator Array](#6-locator-array)
7. [The commander ship](#7-the-commander-ship)
8. [Economy: cash, materials, the Grid, power](#8-economy-cash-materials-the-grid-power)
9. [Structures](#9-structures)
10. [Defenses & Guardians](#10-defenses--guardians)
11. [Troops & combat](#11-troops--combat)
12. [Fog of war, vision & terrain](#12-fog-of-war-vision--terrain)
13. [Battle royale systems](#13-battle-royale-systems)
14. [Game modes & lobby settings](#14-game-modes--lobby-settings)
15. [The 10 factions](#15-the-10-factions)
16. [The 10 maps](#16-the-10-maps)
17. [Controls: PC, iPad, phone](#17-controls-pc-ipad-phone)
18. [UI / HUD](#18-ui--hud)
19. [Art direction: true pixel art rules](#19-art-direction-true-pixel-art-rules)
20. [Audio](#20-audio)
21. [Technical architecture](#21-technical-architecture)
22. [Networking, lobbies, reconnection & Railway](#22-networking-lobbies-reconnection--railway)
23. [Data schemas](#23-data-schemas)
24. [AI bots](#24-ai-bots)
25. [Testing, tooling & telemetry](#25-testing-tooling--telemetry)
26. [Milestones & acceptance criteria](#26-milestones--acceptance-criteria)
27. [Extra ideas backlog](#27-extra-ideas-backlog)
28. [Risks & mitigations](#28-risks--mitigations)
29. [Defaults & open decisions](#29-defaults--open-decisions)
- [Appendix A: VOX announcer lines](#appendix-a-vox-announcer-lines)
- [Appendix B: References](#appendix-b-references)

---

## 0. Quick reference

| Topic | Rule |
|---|---|
| Tile size | 16×16 px. Structures snap to tiles; units move smoothly with tile-based pathfinding. |
| Build Area | You can only build inside your Core's large radius and the radii of **Core Towers** (0.8× the Core's) that chain back to it. Chain towers to expand in any direction; break a chain and the ground beyond it is Severed. |
| Sim | Server-authoritative, deterministic fixed-point simulation at **20 ticks/s**. |
| Players | 2–12. FFA, Duos, Trios, Squads (4), custom teams. Bots fill empty slots. |
| Factions | 10, picked in the lobby. Duplicates allowed by default (lobby toggle for "unique factions"). |
| Maps | 10: 2 Small, 3 Medium, 3 Large, 2 XL (biggest is 768×768 tiles). |
| Drop phase | 30 s to pick a landing spot on the map → cores fall from the sky (Mindustry-style landing). |
| Grace period | **5:00** from touchdown. No player-vs-player damage; each core is protected by a **Grace Veil**. |
| Locator | Buildable at **5:00**. Pings every enemy core with an **inaccurate** circle every **2:30**. |
| Cash ($) | Buys troops and command structures. Earned by **mining gold**, **killing enemies**, salvage, captured derricks, caches, eliminations, selling. |
| Materials | Copper, iron, coal, sand, titanium, latex, water, scrap, aetherite → crafted into rubber, steel, silicon, circuits. Build industry, power and **electric defenses + defensive troops (Guardians)**. |
| The Grid | Power-node network. **If an extractor is on your Grid, its output is in your bank.** No conveyors and no pipes: water from pumps flows the same way. Cut the Grid → cut the supply. |
| Commander | Flying ship you pilot (WASD on PC, follow-camera on mobile). Builds, mines, repairs, fights, respawns at the core. |
| Win | Last core (or team) standing. |
| BR layer | **The map is the battle royale:** one big free-for-all where everything can be conquered. **No shrinking zone or storm.** Extras: Orbital Caches, Relics, Core Vaults, Exile Protocol, Most Wanted, Battle Smoke, Superweapons, and Exposure (late-game reveal; lobby toggle, off by default). |
| Reconnect | Seat is held until you're eliminated. Auto-reconnect with a token; full state resync; works across devices. |
| Art | True pixel art: integer scaling only, no rotation of sprites, no sub-pixel rendering, fixed palette, dithered fog. |

---

## 1. Vision & design pillars

**The fantasy:** You're a commander in orbit over a dying world full of rivals. You pick a spot, slam into the ground in a burning core pod, climb out in your ship and race to build an economy before the grace period ends. Then the Locator starts pinging and the whole map turns into a free-for-all: every Derrick, relay, relic site and rival base is there for the taking.

### Pillars

1. **Where you fall matters.** The drop is the first big decision: near gold, near water, near a choke, far from everyone, or right next to the center relics? Every map rewards different drops.
2. **Two economies, one war.** Cash (C&C) buys your army. Materials and power (Mindustry) build your industry and your electric defenses. You need both to reach the top tiers.
3. **Information is ammunition.** Fog of war is real (server-side, cheat-proof). Finding enemies is a skill: scouting, the Locator, decoys, jammers, battle smoke.
4. **Every faction breaks a rule.** Each of the 10 factions bends a core system (economy, fog, base mobility, power, drop, terrain, tunnels…). Matchups feel different, not just reskinned.
5. **Readable true pixel art.** Crisp, consistent, limited palette. A screenshot at any zoom should look hand-made.
6. **Fair and resilient multiplayer.** Server-authoritative, reconnect-safe, survives disconnects and redeploys. Plays well on a phone, an iPad and a PC in the same lobby.

### What this game is not

- Not a MOBA (you build bases, armies scale).
- Not a factory sim (no conveyor spaghetti; the Grid moves materials).
- Not 100-player BR (RTS bases don't scale that far; 12 is the sweet spot).
- Not a shrinking-zone BR. There's no storm and the map never closes in; you win by conquering it.

---

## 2. Glossary

| Term | Meaning |
|---|---|
| **Core** | Your HQ (4×4). Storage, cash stipend, built-in power, commander respawn. Lose it and you're out (unless Exile Protocol, §13.5). |
| **Commander** | The flying ship you pilot. Builds, mines, repairs, fights. |
| **Plan / ghost** | A placed-but-unbuilt structure. Builders (commander, Constructor Drones) build plans with a build beam; cost drains as it builds. |
| **Command structure** | Cash-bought structure (Barracks, War Factory, Refinery…). C&C side. |
| **Industry structure** | Material-built structure (drills, crafters, generators, nodes). Mindustry side. |
| **Grid** | All of your structures connected by power-node links or adjacency. Carries power and materials. |
| **Bank** | Your global material storage (the Core + Depots on the Core's Grid). |
| **PU** | Power Units per second. Generators produce PU, consumers draw PU. |
| **Satisfaction** | supply ÷ demand on a Grid, capped at 100%. Low satisfaction slows everything on that Grid. |
| **Guardians** | Electric defensive troops built from materials. Tethered to your Grid. |
| **Troops** | Offensive units bought with cash (infantry, vehicles, aircraft). |
| **Shroud** | Never-explored area (black). |
| **Fog** | Explored but not currently visible (darkened; shows terrain + last-seen "ghosts" of structures). |
| **Ghost (fog)** | The last-known image of an enemy structure. |
| **Grace Veil** | A bubble around each core during the 5:00 grace period that enemies can't enter or see into. |
| **Ping** | A Locator result: a circle that *contains* an enemy core somewhere inside it. |
| **Build Area** | Where you're allowed to build: your Core's radius plus the radius of every linked Core Tower (§9.1). |
| **Core Tower** | A tough tower whose only job is extending your Build Area (0.8× the Core's radius). Chain them outward. |
| **Severed** | Ground whose tower chain was cut: existing structures keep working, but nothing new can be placed there until it's re-linked. |
| **Territory** | Your Build Area as shown on the map (§13.1). |
| **Exposure** | Optional late-game rule (lobby toggle, **off by default**): every surviving core gets revealed to everyone (§13.1). |
| **Supply** | Population cost of a unit. Capped by Core tier. |
| **Tier (T1/T2/T3)** | Tech level. Unlocked by Tech Lab (T2) and Advanced Lab (T3) plus Core upgrades. |
| **VOX** | The announcer voice ("Construction complete"). |
| **Net worth** | Cash + material value + structure value + army value. Used by Most Wanted. |

---

## 3. Match flow & timeline

```
LOBBY ──► LOADING ──► DROP PHASE (30s) ──► LANDING (~4s) ──► GRACE (5:00) ──► WEAPONS FREE ──► … ──► LAST CORE STANDING
                                                                   │
                                                 Locator unlocks at 5:00, pulses every 2:30
```

The **match clock starts at 0:00 the moment the cores touch down.**

### 3.1 Default timeline (Royale mode)

| Clock | Event |
|---|---|
| −0:34 | Drop phase begins: Orbital View of the whole map (terrain visible, no players). 30 s to pick a landing spot. |
| −0:04 | Drop resolution (conflicts rerouted). Pods enter the atmosphere. |
| **0:00** | **Touchdown.** All cores land simultaneously (±0.3 s stagger for drama). Grace starts. Commanders launch. |
| 0:00–5:00 | **Grace period.** Build, mine, scout, capture neutrals. No PvP damage. Grace Veils up. |
| 4:30 | VOX: "Thirty seconds to weapons free." Veils start flickering. |
| **5:00** | **WEAPONS FREE.** Veils collapse. PvP damage on. **Locator Arrays become buildable.** |
| 6:00 | First Orbital Cache wave announced (lands 45 s later). Repeats every 3–4 min (§13.2). |
| 12:00+ | Most Wanted every 8:00 (needs ≥4 players alive) (§13.6). |
| S/M 30:00 · L 45:00 · XL 60:00 | Exile Protocol disabled (§13.5). |
| S 30:00 · M 45:00 · L 60:00 · XL 75:00 (Worldscar 90:00) | **Exposure**, only if toggled on in the lobby (off by default): every surviving core is revealed to everyone (§13.1). |
| End | Last core or team standing → victory screen + stats. |

### 3.2 Classic Conquest mode differences
A plain C&C-style free-for-all: no Orbital Caches, Relics, Core Vaults, Most Wanted or Battle Smoke. The drop phase, grace period, Locator, superweapons and the optional Exposure toggle work the same.

### 3.3 End of match
- **Victory:** last core/team alive. VOX line, slow-motion final explosion, confetti of pixel gold coins.
- **Placement:** players are ranked by elimination order. Ties (simultaneous) are broken by net worth.
- **Post-match screen:** placement, kills, damage, income graph (cash and materials over time), army value graph, APM, drop location heatmap overlay ("your drop vs. survival time"), MVP unit, a **conquest timelapse** of the whole map (§13.1), and a **Rematch** button that reopens the same lobby.

---

## 4. Drop phase & landing

### 4.1 Orbital View (picking a spot)
- Full map shown in **Tactical View** (§18.6): terrain colors, cliffs, water, forests, ore fields, neutral sites (Derricks, Comms Towers, Relic Sites, Derelict Cores, Aetherite nodes, Mag-Rail stations on XL). **Ore fields are shown approximately** (fuzzy blobs, not exact tiles) because resource layouts are randomized per match within map-defined zones (§16.0).
- No players are shown (unless the lobby's **Drop Intel** setting says otherwise, §14.2).
- Overlay: **valid** landing area (subtle blue checker) vs **invalid** (red hatch). Your core footprint (4×4) and your starting Build Area (the same radius as your Grace Veil) follow the cursor/finger.
- Timer: 30 s. Buttons: **LOCK IN**, **RANDOM SPOT**. Squads see teammates' pins.
- Ambient: other players' pods are shown as anonymous streaks crossing the sky in the background (pure flavor, random directions, no location info).

### 4.2 Landing rules

| Rule | Value |
|---|---|
| Footprint | All 16 tiles of the 4×4 core must be landable: buildable ground, ore or forest (trees get flattened). No water, ice, lava, cliffs, ramps, rubble or rail track. |
| Map edge margin | ≥ 10 tiles from any edge |
| Neutral exclusion | ≥ 12 tiles from Relic Sites, Derelict Cores, Aetherite nodes, Mag-Rail stations and any map-designated no-drop zones |
| Minimum spacing between enemy cores | S 40 · M 56 · L 72 · XL 96 (The Continent) · 128 (Worldscar) tiles |
| Minimum spacing between teammates | 16 tiles (teams may drop together) |

The spacing is always more than 2× the Grace Veil radius, so veils never overlap.

### 4.3 Conflict resolution (blind picks)
1. Picks are **secret**. The UI never tells you a spot is "taken" (that would leak info).
2. When the timer ends, the server processes picks **in lock-in order** (earliest first; unlocked picks last, in random order).
3. If a pick violates spacing with an already-accepted pick, it's moved to the nearest valid spot (spiral search outward) that satisfies all rules.
4. That player sees: **"CONTESTED DROP — REROUTED"** and the camera pans from the original pin to the new one. (Small intel leak, on purpose: you now know someone is close. Fun.)
5. No pick at all → farthest-point sampling picks the valid spot that is farthest from all accepted picks.

### 4.4 Landing animation (Mindustry-inspired, pixel-perfect)
Total ~4 s, skippable for spectators, not skippable for players (everyone lands at the same moment anyway).

| t (s) | Visual | Audio |
|---|---|---|
| 0.0 | Camera centered on landing spot. A small **dithered shadow ellipse** appears on the ground. Sky tint darkens slightly (palette LUT shift). | Rising whistle |
| 0.0–2.5 | Pod descends: shown as **pre-drawn frames at integer sizes** (4× → 3× → 2× → 1× of native, with 2 hand-drawn in-between frames per step, never smooth-scaled). Flame trail made of 1–2 px palette particles. Shadow grows and darkens (dither density increases). | Whistle pitch rises, rumble |
| 2.5 | **Impact.** Pixel-snapped screen shake (amplitude 3 px → 0 over 0.6 s). Expanding shockwave ring drawn with a Bresenham circle (2 px thick, palette white → orange → gone). Dust plume (pre-drawn 8-frame animation). Scorch decal stamped on terrain (5×5 tiles, permanent). Trees/rocks inside the footprint are destroyed; neutral obstacles within 2 tiles take 200 damage. | Boom + debris |
| 2.5–4.0 | Core **unfolds** (6-frame animation: petals open, core rises, lights blink on in team color). Commander ship launches out with a thruster puff. | Mechanical unfold, ship whoosh |
| 4.0 | Player has control. HUD slides in. Grace timer appears: `GRACE 5:00`. | VOX: "Landing confirmed. Establish your base." |

Faction-specific pods (different silhouettes/colors) and landing effects are cosmetic hooks for later (§27).

---

## 5. Grace period

**Duration:** 5:00 from touchdown (lobby range 3:00–10:00).

### 5.1 Rules during grace
- **No player-vs-player damage.** Units can't target enemy units/structures; turrets ignore enemies; abilities that would damage or debuff enemies fizzle.
- **Grace Veil:** a bubble centered on each core, radius **S 18 · M 24 · L 30 · XL 36 (Worldscar 40)** tiles, exactly your starting Build Area (§9.1).
  - Enemy units, commanders and projectiles **cannot enter** (pathing treats the veil as blocked for enemies; anything inside gets gently pushed out).
  - Enemies **cannot see inside** it (veil tiles are shrouded for them). The veil edge is visible to everyone as shimmering pixel static, so you can see *that* a veil is there… which means you've basically found a base. That's fine: the veil only hides what's inside, and scouting the map during grace is a legit strategy.
  - A veil edge appears on a player's minimap only after one of their own units or structures has actually seen it.
- **Allowed:** building anywhere (structures outside your veil are visible to others but can't be damaged during grace), mining, capturing neutral sites (racing for Derricks is a big part of grace), fighting neutral guardians at Relic Sites.
- **Neutral hazards are active** (lava, tides, compactors, trains).

### 5.2 End of grace
- 4:30: VOX "Thirty seconds to weapons free." Veils flicker.
- 5:00: VOX "**Weapons free.**" Veils shatter (pixel-shatter animation). Locator Arrays unlock.
- Units of player A that are standing next to player B's structures at 5:00 can attack immediately; that's the risk/reward of scouting.

---

## 6. Locator Array

The Locator is how you find other bases without walking across the whole map. It's deliberately **inaccurate**.

### 6.1 Stats
| | |
|---|---|
| Size | 3×3 |
| Cost | $2,000 + 120 copper + 40 iron |
| Build time | 40 s (base, at 1.0× build speed) |
| HP | 1,800 |
| Power | 8 PU/s while charging |
| Requires | Comms Array, and match clock ≥ **5:00** (exception: Cipher Collective, §15.8) |
| Limit | 1 per player (unique) |

### 6.2 How a pulse works
- **First pulse:** 30 s after construction completes. **Then every 2:30.** The HUD shows the countdown (`LOC 1:12`).
- If Grid satisfaction drops below 50%, the countdown **pauses**.
- Each pulse pings **every living enemy core** (and Cipher Decoy Cores, §15.8). For each one:
  - Error radius **E = 10 + 0.08 × d** tiles, clamped to **[10, 48]**, where *d* is the distance from your Locator to that core. (Near enemies are found precisely, far ones vaguely.)
  - The circle's **center** is the true core position plus a random offset of length ≤ E (uniform over the disc). The circle is drawn with radius E, so **the core is always somewhere inside the drawn circle**.
  - Each ping shows the enemy's **player color + faction emblem** (who), but not exactly where.
- Ping markers: pulsing dithered ring in the enemy's color on the world and the minimap, bright for 30 s, then a faint "last ping" outline until that player's next ping. Clicking a ping sets a rally/attack-move target to its center.
- **The pinged player is warned:** VOX "Locator sweep detected." (They don't learn who pinged them, except Cipher, §15.8.)

### 6.3 Modifiers (multiply E; stack multiplicatively; final E clamped to [6, 64], except the Phase Scanner relic, which sets E = 2)

| Source | Effect |
|---|---|
| Target has a **Signal Jammer** within 30 tiles of its core | E ×1.5 and 25% chance that core isn't pinged at all this pulse |
| Target is **Fog Disciples** | E ×2 |
| Target is **Plunder** | E ×0.5 ("their gold glitters") |
| Target is **Iron Caravan** | Ping shows where the core was **60 s ago** |
| Your Locator has the **Phased Array** upgrade (Tech Lab, $1,500) | E ×0.7 |
| Your Locator is a **Cipher Data Spire** | E ×0.5, pulses every 1:30 |
| Relic: **Phase Scanner** | Next pulse E = 2 (near-exact) |

### 6.4 Upgrades
- **Phased Array** ($1,500 + 40 silicon, T2): E ×0.7.
- **Deep Scan** ($2,000 + 40 circuits, T3): each ping also shows an **army size bucket** near that core (Small / Medium / Large / Huge), based on supply within 40 tiles of the core.

### 6.5 Counterplay summary
Jammers, Fog Disciples, Caravan movement, Core Relaunch (§13.8), Cipher decoys, killing the enemy Locator (it's big and obvious), and simply having enough defense that being found doesn't matter.

---

## 7. The commander ship

You *are* the commander: a small flying ship you pilot directly, like the core units in Mindustry. It's your builder, your miner, your scout and your last line of defense. Your **army** is controlled C&C-style (select + command).

### 7.1 Generic stats by tier (factions modify these, §15)

| | T1 (start) | T2 (Core T2) | T3 (Core T3) |
|---|---|---|---|
| HP | 400 | 700 | 1,100 |
| Speed | 4.0 tiles/s | 4.5 | 5.0 |
| Build speed | 1.0× | 1.5× | 2.0× |
| Build range | 10 tiles | 12 | 14 |
| Can mine | copper, iron, coal, sand, gold | + titanium | + aetherite |
| Cargo | 30 items / 50 gold | 60 / 100 | 100 / 200 |
| Weapon | Twin blaster, Bullet, 18 DPS, range 6, hits air + ground | 32 DPS, range 7 | 55 DPS, range 8 |
| Vision | 10 | 11 | 12 |
| Detection | — | 4 | 6 |
| Payload | — | — | 5 infantry, or 1 light vehicle, or 1 packed structure ≤ 2×2 (−25% speed while carrying) |
| Armor class | Air | Air | Air |

### 7.2 Abilities

| Input (PC default) | Ability | Details |
|---|---|---|
| W A S D | Fly | Camera follows by default. |
| Shift (while flying) | Boost | +60% speed for 2.5 s, 12 s cooldown. |
| Q | **Signature** | Faction-specific (§15). |
| E | **Flare** | Fire a flare up to 20 tiles away: reveals radius 8 for 6 s, reveals stealthed/burrowed units and dispels Fog Disciple shroud there. 25 s cooldown. Every faction has it, so every faction has *some* answer to fog tricks. |
| (auto) | Shoot | Auto-targets the nearest enemy in range (setting). Right-click an enemy with nothing selected to set a **priority target**. |
| (auto) | Assist mode | If you give no movement input for 3 s, the commander automatically builds/repairs plans within 20 tiles, then returns. Toggle on HUD. Always on for phone controls. |
| Right-click ore (nothing selected) / tap ore on phone | Mine | Mines a tile within 3 tiles: 1 item/s, gold 5/s. Cargo auto-deposits when within 6 tiles of the Core (or a Refinery for gold, +15%). |
| (auto) | Repair | Near damaged own structures: 2% max HP/s, costs materials (25% of structure cost per full repair). |
| T (T3) | Pick up / drop payload | Infantry, light vehicles, or packed small structures. |

### 7.3 Death & respawn
- On death the commander drops its cargo as a loot pile (anyone's commander can grab it).
- Respawn: 10 s + 5 s per previous death (max 40 s), at the Core or any **Outpost Beacon** (player picks on the death screen).
- Killing an enemy commander pays **$400 / $800 / $1,200** (T1/T2/T3).
- While dead, you still control your army and sidebar normally.

### 7.4 Build beam rules (Mindustry-style)
- Placing a structure inside your Build Area (§9.1) creates a **plan** (ghost). Any builder in range builds it; the beam is a 1-px team-colored line with sparkle pixels.
- Cost is **deducted progressively** as the % goes up (cash and materials proportionally). Broke → construction stalls (plan blinks; VOX "Insufficient funds" at most every 20 s).
- **Build speed stacks:** commander 1.0/1.5/2.0 + Constructor Drones 0.5 each, capped at **3.0×** per plan.
- **Plans persist** through commander death, mode switches and disconnects (they're stored server-side).
- Cancelling a plan refunds 100% of what was spent on it.
- Structures under construction have HP proportional to progress (minimum 10%).

---

## 8. Economy: cash, materials, the Grid, power

```
              ┌───────────── CASH ($) ─────────────┐            ┌──────────── MATERIALS ─────────────┐
 gold veins ─►│ Harvesters → Refinery (+15%)       │            │ Drills, Pumps, Tappers on Grid     │◄─ ore, water, rubber trees
 kills ──────►│ Bounties, salvage, eliminations    │            │ → straight into the Bank           │
 neutrals ───►│ Derricks, Orbital Caches, Vaults   │◄ Exchange ►│ Crafters: rubber, steel,           │
 core ───────►│ Core stipend $3–5/s                │            │ silicon, circuits                  │
              └──────────────────┬─────────────────┘            └──────────────────┬─────────────────┘
                                 ▼                                                 ▼
                 TROOPS + COMMAND STRUCTURES (C&C)        INDUSTRY + POWER + DEFENSES + GUARDIANS (Mindustry)

                                 └──── Core upgrades and T2/T3 tech need BOTH ────┘
```

**Design intent:** cash wins fights, materials win sieges, and you can't reach T2/T3 without both.

### 8.1 Starting resources

| Lobby setting | Cash | Copper | Iron | Coal | Sand |
|---|---|---|---|---|---|
| Low | $1,500 | 200 | 50 | 40 | 20 |
| **Normal (default)** | **$2,500** | **300** | **100** | **80** | **50** |
| High | $5,000 | 500 | 200 | 150 | 100 |
| Rich | $10,000 | 1,000 | 400 | 300 | 200 |

Faction multipliers apply to **income only**, never to starting resources.

### 8.2 Cash sources

| Source | Amount (before faction modifiers) |
|---|---|
| Core stipend | $3/s (T1), $4/s (T2), $5/s (T3) |
| Gold delivered to a **Refinery** | $1.15 per gold |
| Gold delivered to the Core (commander, gold drills on Grid) | $1.00 per gold |
| **Kill bounty** (units) | 20% of the victim's cash cost |
| Structure kill | 20% of its cash cost (+ a wreck with 30% of its materials, §8.9) |
| Commander kill | $400 / $800 / $1,200 by tier |
| **Elimination** | 20% of the victim's cash instantly + their Core Vault drop (§13.4) |
| Captured **Derrick** (neutral) | $6/s each |
| Orbital Cache (cash roll) | $1,500–$4,000 (§13.2) |
| Selling a structure | 50% of its cash cost (+75% of its materials) |
| Exchange | Sell materials for 60% of base value (§8.8) |

### 8.3 Gold
- **Gold veins** are clusters of 12–40 gold ore tiles. Each tile holds **400 gold** (S/M maps) or **600** (L/XL).
- Each vein has 1–3 indestructible **Vein Hearts** that regrow adjacent depleted tiles by **+20 gold per 10 s per tile**, up to the cap (C&C-style ore regrowth). Veins are worth fighting over all game.
- **Harvester** ($1,400, 1 free with each Refinery): 600-gold capacity, mines 30 gold/s, armored (1,000 HP), auto-loops to the nearest Refinery. Optional "retreat when damaged" toggle.
  - Rough income: one Harvester on a vein 20 tiles from a Refinery ≈ **$700–800/min**. Stipend at T1 = $180/min.
- **Gold drills:** any drill on gold ore outputs gold; on the Main Grid it converts to cash at $1.00/gold. Cheap and static (and easy to raid).
- **Commander mining:** 5 gold/s, small cargo. Great during grace, bad later.

### 8.4 Materials

| Material | Base value | Source | Main uses |
|---|---|---|---|
| Copper | $1 | Copper ore | Nearly everything basic: nodes, drills, walls, Spark/Arc turrets |
| Iron | $1.5 | Iron ore | Steel, Flak, tank traps, mines |
| Coal | $1 | Coal ore | Fuel, every crafting recipe |
| Sand | $0.5 | Sand & dark-sand floors (drill anywhere sandy) | Silicon |
| Titanium | $4 | Titanium ore (Pneumatic/Laser drill) | Shields, advanced walls/turrets |
| Latex | $1.5 | Rubber trees (Latex Tapper) | Rubber, fuel |
| Water | not tradable | Water tiles (Mechanical/Rotary Pump), Water Extractor | Turret coolant, steam power, drill boost |
| Scrap | $0.5 | Wrecks, scrap heaps (Salvager) | Recycler → random raw |
| Aetherite | $25 (sell only, can't be bought) | Aetherite nodes (contested, usually central) | Core T3, Superweapons |
| **Rubber** | $4 | Vulcanizer | Power infrastructure, Arc Coil, batteries, Guardians, Jammer |
| **Steel** | $5 | Foundry | T2 walls/turrets/structures |
| **Silicon** | $4 | Silicon Smelter | Solar, lasers, tech |
| **Circuits** | $12 | Circuit Fab | T3, shields, advanced defenses |

### 8.5 The Grid (logistics without conveyors)

The Mindustry influence is the ship, power and turrets, not conveyor spaghetti. Materials move through **the Grid**:

1. Two of your structures are **connected** if they share an edge, or if a Power Node links them with a laser (nodes auto-link to everything in range when placed, up to their link limit; you can link/unlink manually).
2. The Grid that contains your Core is your **Main Grid**. Anything an extractor produces on the Main Grid goes **straight into your Bank**, instantly.
3. An **Isolated Grid** (no Core) stores output in its **Depots**. With no Depot, each extractor fills an internal 50-item buffer, then stops. When the Grid reconnects, local storage flushes into the Bank at 50 items/s.
4. Crafters on the Main Grid pull inputs from the Bank and push outputs to it. Each crafter has an on/off toggle and a priority (Low/Normal/High) for when inputs are scarce.
5. Each Grid has its own power balance; linking Grids merges them.
6. **Cutting the Grid:** destroying a node splits the network. Your far drill field stops feeding the Bank and remote turrets may lose power. Nodes are the soft targets raiders hunt, and the reason defending supply lines matters.
7. **Mass Driver** (T2) links two Grids at long range by firing visible material bundles that Flak and Point Defense can shoot down. Made for XL outposts.
8. **Visuals:** links are 1-px laser lines; when materials flow, palette-cycling "flow pixels" travel toward the Core. Purely cosmetic: the sim moves materials instantly, so nothing per-item ever needs to be simulated or networked.
9. **Grid & Build Area overlay** (PC `O`, touch: button) shows links, coverage, isolated Grids (blinking amber), unpowered structures (blinking red), your Build Area edge, Core Tower rings and Severed ground.

**Water rides the Grid too.** Pumps sit on water tiles like Mindustry's pumps, and Water Extractors work anywhere (for a power cost). Their water fills your Grid's water storage (500 in the Core, +1,000 per Water Tank), and anything on the same Grid that uses water draws from it: turret coolant, Steam Turbines, drill Water Boost, Vapor Engines. There are no conduits or pipes to lay. An isolated Grid keeps its own water.

The Brood use **creep** instead of nodes (§15.4).

### 8.6 Crafting recipes

| Crafter | Size | Build cost | Recipe | Power |
|---|---|---|---|---|
| Vulcanizer | 2×2 | 30 Cu | 2 latex + 1 coal → 1 rubber / 2 s | 1 PU/s |
| Foundry | 2×2 | 40 Cu + 20 Fe | 2 iron + 1 coal → 1 steel / 2 s | 3 PU/s |
| Silicon Smelter | 2×2 | 40 Cu + 20 Fe | 2 sand + 1 coal → 1 silicon / 2 s | 4 PU/s |
| Circuit Fab (T2) | 3×3 | 60 steel + 40 Si | 1 copper + 1 silicon + 1 rubber → 1 circuit / 3 s | 6 PU/s |
| Recycler | 2×2 | 30 Cu + 10 Fe | 4 scrap → 1 random raw (Cu 40%, Fe 30%, sand 20%, Ti 10%) / 2 s | 2 PU/s |

### 8.7 Power

- **Satisfaction** per Grid: `s = min(1, (generation + battery discharge) / demand)`. Idle turrets draw 20% of their rating; firing turrets draw 100%.
- **Low power effects** (C&C homage):
  - Production (factories, crafters) speed × s
  - Turret fire rate × s, Guardian damage × s
  - **Comms Array shows static (no minimap) when s < 1**
  - Locator countdown pauses when s < 0.5
  - Energy Barriers drop when s < 0.5
  - VOX "Low power" when the Main Grid is under 100% for 3 s
- The **Core has a built-in generator**: 10 / 15 / 20 PU/s by tier, so every base starts with a little power.
- The sidebar's vertical power bar (§18.2) always shows the Main Grid: generation vs demand.

### 8.8 Exchange
- Command structure (2×2, $800 + 30 Cu).
- **Sell** materials at **60%** of base value; **buy** at **150%**. Bundles of 10 / 100 / max.
- Aetherite can be sold but never bought (T3 requires map control). Water isn't tradable.
- Plunder's **Black Market** replaces it with better rates and a contraband shop (§15.1).

### 8.9 Selling, wrecks & salvage
- **Sell** (C&C wrench): the structure deconstructs over 2 s; refund **50% cash + 75% materials**.
- **Vehicle/aircraft wrecks** last 60 s and hold scrap worth cost ÷ 20 (a $900 tank leaves 45 scrap).
- **Structure wrecks** last 90 s and hold 30% of the structure's material cost as items.
- Wrecks are collected by commanders (hover 2 s), Salvagers, and Plunder Magpies. First come, first served, enemies included.

### 8.10 Faction economy hooks (summary; details in §15)

| Faction | Economic twist |
|---|---|
| Plunder | ×1.75 cash and materials from **every** source; steals cash when damaging enemy economy |
| Fog Disciples | Vapor Engines turn water into power + fog; drills/harvesters inside their shroud are stealthed |
| Iron Caravan | Harvesters refine in the field (75%); every structure can be packed and moved |
| The Brood | No electricity: Biomass economy from corpses and Digesters; bounties ×1.5 |
| Voltwrights | Generators +50%; unused power surplus becomes cash |
| Bulwark | Walls and turrets cost 25% fewer materials |
| Starfall Corps | +25% from Orbital Caches and sees them 30 s earlier |
| Cipher Collective | Paid for intel: cash per enemy core pinged and per enemy structure first revealed |
| Rimebound | Cryo Generators: fuel-free power on snow/ice/permafrost |
| Deepcore Syndicate | Drills work on any ground; +50% on ore, +25% on gold |

---

## 9. Structures

### 9.1 Build Area & Core Towers (where you can build)
You can't build just anywhere. **Every structure** (command, industry, power or defense) must be placed inside your **Build Area**.

**The Core's radius.** Your Core projects a large build radius: **S 18 · M 24 · L 30 · XL 36 (Worldscar 40) tiles**. That's the same size as your Grace Veil, so during grace your whole starting Build Area is protected. Core upgrades grow it: ×1.1 at T2, ×1.2 at T3.

**Core Towers.** To build further out, place a **Core Tower** anywhere inside your current Build Area. It projects its own build radius of **0.8× the Core's radius** (at T1: S 14 · M 19 · L 24 · XL 29 · Worldscar 32 tiles; it grows when the Core is upgraded). Put the next tower near the edge of that circle and keep going: chains push your territory in whatever direction you want (toward a gold vein, a Derrick, the map center or an enemy).

| Core Tower | |
|---|---|
| Size | 2×2 |
| Cost / build time | $500 + 60 Cu · 20 s |
| HP | **4,000** (tough on purpose) |
| Power | None needed |
| Weapons / vision | None / standard structure vision (6) |
| Purpose | Only extends your Build Area (some factions change this, see below) |
| Spacing | At least 6 tiles from your other Core Towers |
| Requires | Nothing; available from the start |

**Linking & Severing**
- A tower only counts while it's **linked**: its center lies inside the Core's radius or inside the radius of another linked tower. Your Build Area = the Core's circle + every linked tower's circle.
- If a tower in the middle of a chain is destroyed or captured, the towers beyond it lose their link and their ground becomes **Severed** (hatched on the map). Everything already built there keeps working, but you can't place new structures or plans there (plans already there pause) until you re-link it by rebuilding or retaking a tower that bridges the gap. VOX: "Territory severed."
- Cutting an enemy's tower chain stops their expansion without assaulting their whole base.
- When your Core moves (Core Relaunch, Exile reboot, the Caravan's Rolling Core), links are recomputed from its new position; towers that no longer chain back to it are Severed.

**Other placement rules**
- Nothing within **12 tiles of an enemy Core**, nothing inside an enemy Grace Veil, and footprints can't overlap.
- Build Areas of different players can overlap; contested ground belongs to whoever builds on it first.
- **Field works ignore the Build Area:** things that units or abilities create in the field (Sapper walls, traps and mines, Raise Rampart, Icepick ice mines, Hailstorm ice walls, Linesman power nodes) can go anywhere.
- **Captured towers:** Engineers can capture enemy Core Towers below 50% HP. The owner loses that radius (which can sever their chain); for you, the tower counts once it's linked to your own area.
- **Placement preview (C&C style):** footprint tiles white = OK, red = blocked or outside your Build Area, **yellow = valid but not connected to a Grid** (it will be unpowered/isolated). While placing, your Build Area edge and every tower's ring are drawn as dithered team-colored circles and Severed ground is hatched; placing a Core Tower previews its new ring.
- Factories have an **exit side**; rotating (R / rotate button) picks one of 4 pre-drawn orientations. Most other structures don't rotate (sprites are drawn once; see §19).

**Faction twists** (details in each faction's section, §15)

| Faction | How the Build Area works for them |
|---|---|
| Plunder | **Claim Flags:** Core Towers cost half and build twice as fast, but have −40% HP |
| Fog Disciples | **Mist is territory:** their Fog Net shroud (bridges and filled triangles) counts as Build Area |
| Iron Caravan | **Wandering claims:** Core Towers pack and move like any Caravan structure (radius 0.6×); packed Wagons can unpack anywhere, even outside the Build Area |
| The Brood | **No Core Towers; creep is their Build Area.** The Core spreads creep to the normal Core radius, Creep Tumors to 0.5× of it |
| Voltwrights | **Conductor Towers:** Core Towers double as Large Power Nodes and get +20% radius while Main Grid satisfaction is 100% |
| Bulwark | **Keep Towers:** +100% HP, block vision, and garrison 4 infantry who fire out with +1 range |
| Starfall Corps | **Orbital Claims:** Core Towers can be dropped from orbit onto any tile they have vision of, even outside the Build Area (+50% cost, radius 0.6×) |
| Cipher Collective | **Hijack:** Netrunners can take over an enemy Core Tower's radius for 90 s |
| Rimebound | **Ice Spires:** Core Towers can stand on water and freeze all water in their radius into buildable ice |
| Deepcore Syndicate | **Tunnel Claims:** Tunnel Entrances can be dug wherever their ground units stand, and each projects a small linked build radius (0.4× the Core's) |

### 9.2 Command structures (cash)

| Structure | Size | Cost | Build | HP | Power | Requires | Function |
|---|---|---|---|---|---|---|---|
| **Core** | 4×4 | — | — | 8,000 / 12,000 / 16,000 | +10/15/20 | — | Storage, stipend, respawn, builds Constructor Drones, upgrades, Relaunch |
| Barracks | 2×3 | $500 + 40 Cu | 15 s | 1,200 | 2 | — | Infantry |
| Refinery | 3×3 | $1,800 + 60 Cu | 25 s | 2,000 | 3 | — | Harvester dock, +15% gold value, 1 free Harvester |
| War Factory | 3×4 | $2,000 + 100 Cu + 60 Fe | 30 s | 2,500 | 6 | Refinery | Vehicles |
| Comms Array | 2×2 | $1,000 + 50 Cu | 20 s | 1,000 | 2 | Barracks | Minimap/radar, vision 14, upgrades below |
| Airpad | 3×3 | $1,500 + 60 Fe + 40 Cu | 25 s | 1,600 | 5 | Comms Array | Aircraft; rearms/repairs 4 aircraft |
| Guardian Bay | 3×3 | $800 + 80 Cu + 40 Fe | 20 s | 1,500 | 4 | Barracks | Builds Guardians (materials only) |
| Repair Depot | 3×3 | $1,200 + 60 Fe | 20 s | 1,500 | 4 | War Factory | Repairs vehicles/aircraft 3% HP/s, heals infantry (costs 25% of unit cost per full repair) |
| Exchange | 2×2 | $800 + 30 Cu | 15 s | 900 | 1 | — | §8.8 |
| **Core Tower** | 2×2 | $500 + 60 Cu | 20 s | 4,000 | — | — | Extends your Build Area by 0.8× the Core's radius; nothing else (§9.1) |
| Outpost Beacon | 2×2 | $1,200 + 60 Cu | 25 s | 1,200 | 2 | Comms Array | Commander respawn point and rally point (doesn't extend the Build Area; Core Towers do) |
| Sensor Tower | 2×2 | $600 + 30 Cu + 20 Si | 15 s | 800 | 2 | Comms Array | **Detection** radius 10 (stealthed + burrowed units) |
| Locator Array | 3×3 | $2,000 + 120 Cu + 40 Fe | 40 s | 1,800 | 8 | Comms Array, clock ≥ 5:00 | §6 |
| Signal Jammer | 2×2 | $1,500 + 40 rubber + 40 Cu | 25 s | 1,000 | 6 | Comms Array | §6.3 |
| Tech Lab | 3×3 | $2,500 + 100 steel + 60 Si | 40 s | 1,800 | 6 | War Factory + Comms Array | Unlocks T2 |
| Advanced Lab | 3×3 | $4,000 + 150 steel + 120 circuits + 60 Ti | 60 s | 2,200 | 10 | Core T2 | Unlocks T3 |
| Superweapon | 4×4 | $6,000 + 300 steel + 200 circuits + 150 aetherite | 90 s | 5,000 | 25 | Advanced Lab + Core T3 | §13.9 (lobby toggle) |

**Comms Array upgrades (T2):**
- **Sweep** ($1,000 + 30 Si): active ability, reveal radius 10 at any explored point for 8 s (reveals stealth, burrow and Disciple shroud). 60 s cooldown.
- **Detection Suite** ($800): the Comms Array gains detection radius 8.

### 9.3 Core tiers

| | T1 | T2 | T3 |
|---|---|---|---|
| Upgrade cost | — | $3,000 + 400 Cu + 200 steel + 100 Si | $6,000 + 600 steel + 300 circuits + 100 aetherite |
| Upgrade time | — | 60 s | 90 s |
| Requires | — | Tech Lab | Advanced Lab |
| HP | 8,000 | 12,000 | 16,000 |
| Stipend | $3/s | $4/s | $5/s |
| Built-in power | 10 PU/s | 15 | 20 |
| Supply cap | 60 | 120 | 180 |
| Storage per material | 1,500 | 4,000 | 10,000 |
| Guardian cap | 12 | 20 | 30 |
| Commander tier | T1 | T2 | T3 |
| Build radius (Core Towers get 0.8× of it) | S 18 · M 24 · L 30 · XL 36 (Worldscar 40) | ×1.1 | ×1.2 |
| Constructor Drone cap | 4 | 6 | 8 |

While upgrading, the Core keeps working but takes +25% damage (it's covered in scaffolding).

### 9.4 Industry structures (materials)

**Extractors**

| Structure | Size | Cost | Output | Power |
|---|---|---|---|---|
| Mechanical Drill | 2×2 | 15 Cu | 0.4 items/s × (ore tiles covered ÷ 4). Copper, iron, coal, sand, gold | — |
| Pneumatic Drill (T2) | 2×2 | 20 Cu + 10 steel | 0.7/s; adds titanium | — |
| Laser Drill (T2) | 3×3 | 40 steel + 20 Si + 10 Ti | 1.6/s × (ore tiles ÷ 9); all ores | 3 |
| Aether Extractor (T3) | 3×3 | 80 steel + 40 circuits | 0.1 aetherite/s, Aetherite nodes only | 8 |
| Mechanical Pump | 1×1 | 10 Cu | 4 water/s on a shallow or deep water tile | — |
| Rotary Pump (T2) | 2×2 | 30 Cu + 20 steel | 4 water/s per water tile it covers (max 16/s) | 1 |
| Water Extractor | 2×2 | 30 Cu + 20 steel | 2 water/s anywhere | 5 |
| Latex Tapper | 2×2 | 20 Cu | 0.2 latex/s per adjacent rubber tree (max 4) | — |
| Salvager | 2×2 | 25 Cu | Auto-collects wrecks within 6 tiles as scrap | 1 |

Any drill can toggle **Water Boost**: +50% output for 1 water/s.

**Logistics & storage**

| Structure | Size | Cost | Notes | Power |
|---|---|---|---|---|
| Power Node | 1×1 | 3 Cu | Range 7, 8 links | — |
| Large Node (T2) | 2×2 | 10 steel + 10 rubber | Range 16, 12 links | — |
| Depot | 2×2 | 40 Cu | +300 per material (Bank if on Main Grid, local storage if isolated) | — |
| Water Tank | 2×2 | 30 Cu | +1,000 water | — |
| Mass Driver (T2) | 3×3 | 80 steel + 40 Si + 20 Ti | Range 60; fires 40 items every 2 s to another Mass Driver; bundles have 50 HP | 5 |

### 9.5 Power structures

| Structure | Size | Cost | Input | Output |
|---|---|---|---|---|
| Combustion Generator | 1×1 | 20 Cu | 0.5/s coal, latex or scrap | 6 PU/s |
| Wind Turbine | 2×2 | 30 Cu + 10 Fe | — | 3–9 PU/s (map wind value) |
| Solar Panel | 1×1 | 10 Cu + 5 Si | — | 1.5 PU/s (×0.2 at night) |
| Steam Turbine (T2) | 2×2 | 40 Cu + 30 steel | 0.5 coal/s + 3 water/s | 30 PU/s |
| Large Solar (T2) | 3×3 | 40 Si + 20 Ti | — | 14 PU/s (×0.2 at night) |
| Geothermal Tap | 3×3 | 60 Cu + 40 steel | Must sit on a vent | 40 PU/s |
| Battery | 1×1 | 10 Cu + 10 rubber | — | Stores 1,000 PU |
| Large Battery (T2) | 3×3 | 40 steel + 40 rubber + 20 Si | — | Stores 15,000 PU |

### 9.6 Production queues (C&C style)
- Queue categories: **Infantry** (Barracks), **Vehicles** (War Factory), **Aircraft** (Airpad), **Guardians** (Guardian Bay), **Drones** (Core).
- One shared queue per category (max 15 items). Extra factories of the same category speed it up: `speed × (1 + 0.5 × (n − 1))`, max 2.5×. Units exit from the **primary** factory (double-click a factory to make it primary, like C&C).
- Cost is paid progressively; broke → paused. Low power → speed × satisfaction.
- Each factory has a rally point. Rally can be another unit (follow) or a Locator ping.
- Guardian Bays support **Maintain N**: automatically rebuilds Guardians up to N using materials.

---

## 10. Defenses & Guardians

These are the "defensive troops powered by electricity": static turrets and walls, plus mobile **Guardians**, all built from **materials**, all running on **power**.

### 10.1 Walls & obstacles

| Structure | Size | Cost | HP | Notes |
|---|---|---|---|---|
| Copper Wall | 1×1 | 6 Cu | 350 | |
| Large Copper Wall | 2×2 | 24 Cu | 1,400 | |
| Steel Wall (T2) | 1×1 | 6 steel | 800 | |
| Large Steel Wall (T2) | 2×2 | 24 steel | 3,200 | |
| Titanium Wall (T2) | 1×1 | 6 Ti | 1,000 | |
| Rubber Bumper | 1×1 | 6 rubber | 500 | Takes −60% splash damage (anti-artillery) |
| Tank Trap | 1×1 | 4 Fe | 400 | Blocks vehicles; infantry walk through |
| Gate | 2×1 | 12 steel | 1,200 | Opens for your/allied units only |
| Energy Barrier (T2) | 2 emitters | 20 steel + 10 circuits each | 600 per emitter | Beam up to 6 tiles between emitters blocks ground units **and** projectiles; 8 PU/s; drops when satisfaction < 50% |
| Landmine | 1×1 | 10 Fe + 5 coal | 50 | 300 explosive damage; invisible to enemies unless detected; max 30 per player |

Standard walls **do not block vision** (Bulwark's do, §15.6).

### 10.2 Turrets

| Turret | Size | Cost | Power | Range | Damage | HP |
|---|---|---|---|---|---|---|
| Spark | 1×1 | 35 Cu | 1 | 5 | Electric 18 DPS, ground. Cheap anti-infantry | 300 |
| Arc Coil | 2×2 | 80 Cu + 30 rubber | 3 | 6 | Electric 30 DPS, chains to 3 targets, ground | 800 |
| Flak Array | 2×2 | 60 Fe + 40 Cu | 3 | 10 | Flak 40 DPS, 1-tile splash, **air only** | 900 |
| Pulse Laser (T2) | 2×2 | 60 steel + 40 Si | 6 | 9 | Energy 45 DPS, ground + air | 1,000 |
| Plasma Mortar (T2) | 3×3 | 100 steel + 60 Si | 8 | 16 (min 5) | Kinetic 180 per shell every 3 s, 2-tile splash, ground | 1,400 |
| Point Defense (T2) | 2×2 | 40 steel + 20 circuits | 4 | 6 | Shoots down missiles, shells, bombs, Mass Driver bundles; **25% chance to destroy each incoming drop pod** | 800 |
| Shield Projector (T2) | 3×3 | 80 Ti + 40 circuits | 10 (+20 while absorbing) | radius 7 | 2,500 HP bubble, regen 50/s; when broken, 12 s reboot | 1,500 |
| Railgun (T3) | 3×3 | 150 Ti + 80 circuits | 20 | 20 | 900 per shot, 4 s charge, pierces in a line, ground | 1,800 |
| Mender | 1×1 | 10 Cu + 5 Si | 1 | radius 6 | Heals structures 8% max HP every 3 s | 200 |

- **Coolant:** any turret can toggle Coolant: uses 0.5 water/s from its Grid → **+30% fire rate**.
- **Targeting priority** per turret: Nearest (default) / Strongest / Weakest / Infantry first / Vehicles first / Air first.
- Turrets get the faction's trait modifiers (e.g., Bulwark +50% HP).

### 10.3 Guardians (electric defensive troops)

Built at a **Guardian Bay** using **materials only** (no cash). They're your home-defense army.

**Rules**
- **Own cap:** 12 / 20 / 30 by Core tier. They cost **0 supply**, so they don't eat your offensive army cap.
- **Tethered to your Grid:** must stay within **10 tiles of any powered structure** of yours. Move orders beyond the tether are clamped to its edge.
- **Tether lost** (e.g., someone cut the Grid): they return automatically; while outside, −50% speed and −5% HP/s.
- **Power upkeep** always; with Grid satisfaction < 100% they fight at × satisfaction.
- Default behavior: **Guard Area** around the nearest powered structure, auto-engage within 8 tiles, return after combat. You can still command them directly.
- Killing a Guardian pays the killer 20% of its material base value.

| Guardian | Type | Cost | HP | Speed | Attack | Upkeep |
|---|---|---|---|---|---|---|
| Spark Drone | Air | 20 Cu + 10 rubber | 120 | 3.5 | Electric 14 DPS, range 4, vs ground | 0.5 PU/s |
| Warden Mech | Ground | 40 Fe + 20 rubber | 900 | 1.2 | Shock melee 25 DPS; **Taunt**: enemies within 4 tiles target it for 3 s (20 s cd) | 1 PU/s |
| Repair Drone | Air | 20 Cu + 20 Si | 150 | 3.0 | Repairs structures 25 HP/s; auto-rebuilds Rebuild Ghosts if materials allow | 0.5 PU/s |
| Lancer Sentinel (T2) | Ground | 40 steel + 30 Si | 450 | 1.0 | Energy lance 90 dmg / 2 s, range 8, anti-armor | 1.5 PU/s |
| Aegis Drone (T2) | Air | 30 Ti + 20 circuits | 300 | 3.0 | Projects a radius-3 shield (400 HP) over allies | 2 PU/s |

### 10.4 Rebuild Ghosts
When one of your structures dies, a **Rebuild Ghost** (visible only to you) stays for 3 minutes. One button ("Rebuild All" / phone: wrench) queues every ghost as plans again. Repair Drones do this automatically within their tether.

---

## 11. Troops & combat

Troops are the offensive army, bought with **cash** and produced C&C-style from factories via the sidebar.

### 11.1 Armor classes & movement classes
- **Armor classes:** Infantry, Light, Heavy, Air, Structure, Wall.
- **Movement classes:** Foot, Wheeled, Tracked, Hover (crosses water), Air (ignores terrain), Burrowed (moves underground; Deepcore/Brood only).
- **Tile occupancy (C&C rule):** up to **5 infantry per tile** at sub-cell spots (center + 4 corners). Vehicles take 1 tile (large ones 2×2). Air units only soft-separate.
- **Crush:** Tracked/Heavy vehicles crush enemy infantry they drive over (infantry auto-dodge 50% of the time if idle). T3 units also crush walls ≤ 1×1.

### 11.2 Archetype baselines
Every faction unit is defined as **archetype + modifiers + abilities**, which keeps 60+ units balanceable.

| Archetype | Armor | HP | Speed (t/s) | Range | DPS | Vision | Cost | Build | Supply |
|---|---|---|---|---|---|---|---|---|---|
| Light infantry | Infantry | 100 | 1.4 | 5 | 10 | 7 | $100 | 8 s | 1 |
| Anti-tank infantry | Infantry | 110 | 1.2 | 6 | 22 (Explosive) | 7 | $250 | 12 s | 1 |
| Special infantry | Infantry | 120 | 1.4 | 5 | varies | 8 | $400–800 | 15–20 s | 2 |
| Light vehicle | Light | 280 | 2.8 | 6 | 16 | 9 | $350–500 | 12 s | 2 |
| Main battle vehicle | Heavy | 750 | 1.6 | 6 | 35 | 8 | $900 | 20 s | 3 |
| Artillery | Light | 320 | 1.1 | 16 (min 4) | 40 splash | 7 | $1,100 | 22 s | 3 |
| Light aircraft | Air | 250 | 3.5 | 6 | 20 | 10 | $1,000 | 18 s | 3 |
| Heavy aircraft | Air | 600 | 2.4 | 7 | 45 | 10 | $1,600 | 26 s | 4 |
| T3 super unit | Heavy | 3,200 | 1.0 | 8 | 110 | 10 | $3,200 | 45 s | 8 |

**Tiers:** T1 units need only their factory; T2 units need a Tech Lab; T3 units need an Advanced Lab.

### 11.3 Common units (every faction; factions reskin them)

| Unit | Class | Cost | From | Role |
|---|---|---|---|---|
| Engineer | Infantry | $400 | Barracks | Captures neutral sites; captures enemy non-Core structures below 50% HP (consumed); repairs bridges; defuses mines |
| Scout Bike | Light | $300 | War Factory | 3.2 t/s, vision 12, Flare ability (like the commander's, 40 s cd) |
| Harvester | Heavy | $1,400 | War Factory | Gold harvesting (§8.3) |
| Skylifter | Air | $900 | Airpad | Carries 8 infantry or 1 light vehicle |
| Constructor Drone | Air | $250 | Core | Builder 0.5×, 150 HP, 3.5 t/s; cap 4/6/8 by Core tier |

Capturing an enemy **production** structure lets you build that faction's **T1 units** from it (C&C tech stealing). Cores, Locators and Superweapons can't be captured.

### 11.4 Damage matrix (damage type × armor class)

| Damage \ Armor | Infantry | Light | Heavy | Air | Structure | Wall |
|---|---|---|---|---|---|---|
| Bullet | 1.0 | 0.6 | 0.25 | 0.5 | 0.25 | 0.15 |
| Explosive | 0.4 | 1.0 | 1.2 | 0.6 | 0.8 | 0.6 |
| Fire | 1.4 | 0.6 | 0.3 | 0 | 0.8 | 0.3 |
| Electric | 1.2 | 1.0 | 0.6 | 0.8 | 0.5 | 0.2 |
| Energy | 0.6 | 1.0 | 1.1 | 1.0 | 0.7 | 0.6 |
| Kinetic (artillery) | 0.8 | 0.8 | 0.7 | 0 | 1.2 | 1.0 |
| Cryo | 0.8 | 0.8 | 0.6 | 0.8 | 0.4 | 0.3 |
| Acid | 1.0 | 0.8 | 0.6 | 0.4 | 1.0 | 0.8 |
| Flak | 0.2 | 0.2 | 0.1 | 1.5 | 0.1 | 0 |

Only weapons flagged `targetsAir` can shoot aircraft (and commanders).

### 11.5 Veterancy (C&C style)
XP = cash value of what a unit kills, split by damage share over the victim's last 10 s.

| Rank | XP needed | Bonus | Pixel marker |
|---|---|---|---|
| Veteran | 1× own cost | +10% damage, +10% HP | 1 chevron |
| Elite | 2× own cost | +20% damage, +20% HP, self-repair 1%/s out of combat | 2 chevrons |
| Heroic | 4× own cost | +30% damage, +30% HP, +1 range, self-repair 2%/s | gold star |

### 11.6 Orders & stances
- **Orders:** Move, Attack, Attack-move, Force-move (ignore enemies), Force-fire (attack ground/ally), Patrol, Guard (unit or structure), Stop, Deploy/Undeploy, Enter/Unload, Capture, Harvest, Waypoint queue.
- **Stances:** Aggressive (chase anything seen), **Guard** (default: engage within 8 tiles, then return), Hold Ground (never moves), Hold Fire (default for stealth units).
- **Formations:** group moves keep relative spacing and travel at the slowest member's speed (toggle).

### 11.7 Status effects

| Effect | Meaning |
|---|---|
| Slow | −X% speed |
| Stun | Can't move or act |
| Chill / Frozen | Rimebound: 3 Chill stacks = Frozen (can't act, takes Shatter bonus) |
| Burning | 2% max HP/s for 5 s; extinguished by water/Waterbearers; infantry panic-run 1 s |
| EMP | Vehicles, structures, aircraft and Guardians disabled; infantry immune |
| Revealed | Visible through fog and stealth |
| Clouded | −50% vision |
| Haunted | Visible to Fog Disciples through fog |
| Hacked | Temporarily controlled by Cipher |
| Corroded | −15% armor per stack (Acid) |
| Entrenched | Bulwark: +30% armor, +1 range |
| Tether lost | Guardians outside the Grid |

### 11.8 Stealth & detection
A **stealthed** unit is invisible to an enemy unless: it's inside one of their **detection** radii (Sensor Tower, Comms Array with Detection Suite, commander T2+, some units), an enemy unit is within 1.5 tiles, it fired in the last 2 s, or a Flare/Sweep covers it. **Burrowed** units ignore the 1.5-tile proximity rule; only detection and Flares/Sweeps reveal them.

### 11.9 Garrisons & transports
- Garrisonable buildings (city ruins, Bulwark Keep): infantry inside get +1 range and take 50% damage. Fire weapons deal ×2 to garrisons. Destroying the building ejects (and damages) everyone inside.
- Transports: Skylifter (common) and faction transports. Units inside are invisible and take 50% of the transport's overkill damage when it dies.

### 11.10 Supply
Supply cap by Core tier: **60 / 120 / 180** (×lobby unit cap setting). Guardians, Constructor Drones and Harvesters cost 0 supply (Harvesters are capped at 8 per player).

---

## 12. Fog of war, vision & terrain

### 12.1 Visibility states (per player, per tile)

| State | What you see | Rendering |
|---|---|---|
| **Shroud** | Nothing (never explored) | Solid black with a dithered edge |
| **Fog** | Terrain as last seen, **ghosts** of enemy structures as last seen, no units | Palette-darkened (LUT shift, not alpha) + light dither |
| **Visible** | Everything | Normal |

### 12.2 Vision radii (tiles)
Infantry 7 · light vehicles 9 · heavy vehicles 8 · aircraft 10 · Scout Bike 12 · commander 10/11/12 · most structures 6 · Core 12 · Comms Array 14 · Sensor Tower 10 (+ detection) · turrets = their range + 1.

### 12.3 Line of sight
- **Elevation:** 2 levels (low ground, high ground) + ramps. Units on low ground **can't see onto high ground** beyond 1 tile past the cliff edge, unless an air unit or a unit/structure on the high ground provides vision there. Ranged units on high ground get **+1 range** against targets on low ground.
- **Forests** block line of sight through them; units inside a forest see 2 tiles.
- **Tall grass:** infantry inside are stealthed against enemies more than 2 tiles away.
- **Smoke** (abilities, burning areas, dust trails) blocks line of sight while it lasts.
- Implementation: recursive shadowcasting per vision source on the tile grid with elevation and blockers; results cached per (source tile, radius) and invalidated when terrain changes (§21.6).

### 12.4 What fog hides
- Enemy units: hidden unless visible.
- Enemy structures: visible while seen; afterwards a **ghost** stays in fog showing the last-known state (C&C behavior). *Exception: Fog Disciples (§15.2), whose structures never leave ghosts.*
- Enemy plans: visible only while in vision.
- Sounds: combat in fog is heard **muffled** (low-pass) within hearing range; big explosions are heard further away as rumbles. You can hear a fight you can't see.
- Battle Smoke markers (§13.7) cut through fog on purpose.

### 12.5 Cheat-proofing
The **server decides visibility** and only sends each client what that client may see (§21.5). A hacked client can't reveal what it never received. This is the main reason for the server-authoritative architecture.

### 12.6 Terrain table (speed multipliers)

| Terrain | Foot | Wheeled | Tracked | Hover | Buildable | Notes |
|---|---|---|---|---|---|---|
| Grass / dirt | 1.0 | 1.0 | 1.0 | 1.0 | Yes | |
| Road | 1.1 | 1.25 | 1.15 | 1.1 | Yes | |
| Sand | 0.9 | 0.8 | 0.9 | 1.0 | Yes | Drill-able for sand |
| Snow | 0.9 | 0.85 | 0.9 | 1.0 | Yes | |
| Mud / swamp | 0.65 | 0.5 | 0.7 | 1.0 | No | |
| Shallow water | 0.6 | 0.4 | 0.5 | 1.0 | Pumps only | Extinguishes burning |
| Deep water | ✗ | ✗ | ✗ | 1.0 | Pumps only | |
| Thin ice | 0.9 | 0.9 | 0.9 | 1.0 | No | Cracks under a Heavy unit that stays on the same ice tile for 2 s → it falls in (destroyed). Rimebound immune |
| Forest | 0.7 | ✗ | ✗ | ✗ | No | Blocks LOS; commanders/drones can clear a tree (3 s) |
| Tall grass | 0.9 | 1.0 | 1.0 | 1.0 | Yes | Infantry stealth |
| Rubble / ruins | 0.8 | 0.6 | 0.8 | 1.0 | No | Some ruins garrisonable |
| Cliff | ✗ | ✗ | ✗ | ✗ | No | Elevation edge |
| Ramp | 0.9 | 0.9 | 0.9 | 0.9 | No | |
| Lava | ✗ | ✗ | ✗ | 10% HP/s | No | |
| Vent | 1.0 | 1.0 | 1.0 | 1.0 | Geothermal only | |
| Ore tiles | 1.0 | 1.0 | 1.0 | 1.0 | Yes | |
| Rail track | 1.0 | crossings only | crossings only | 1.0 | No | Trains crush anything on the track |

Air units ignore terrain.

### 12.7 Day/night & weather (map properties)
- Some maps run a **day/night cycle** (8 min day / 4 min night): at night vision −2 (min 3), solar ×0.2, palette swapped to a dusk/night LUT (pixel-correct, no alpha overlay).
- Map weather events (blizzards, sandstorms, ash fall, tides) are defined per map in §16.

---

## 13. Battle royale systems

### 13.1 Free-for-all on a conquerable map (no shrinking zone)
The battle royale is **the map itself**: everyone drops onto one big shared map, it's every player for themselves, and the last core standing wins. **There is no storm or shrinking zone.** The whole map stays open all game, and the fight is over who controls it.

**Everything on the map can change hands**

| What | How you take it |
|---|---|
| Neutral sites: Derricks, Comms Towers, Bank Vaults, Mag-Rail stations, the Ancient Spire, the Fallen Star | Engineer capture (clear any guards first) |
| Relic Sites | Clear the Sentinels to take the Relic; the site re-arms every 8 min, so holding the area pays |
| Resource ground: gold veins, ore fields, Aetherite nodes, geothermal vents, oases | Chain Core Towers until it's inside your Build Area, then build on it and defend it (Harvesters and commanders can mine anywhere) |
| Enemy structures | Engineers capture non-Core structures below 50% HP; captured factories build that faction's T1 units |
| Eliminated players' bases | Their structures turn Derelict: capture them with Engineers or salvage them with commanders (§13.4) |
| Enemy Core Towers | Capture with Engineers (below 50% HP) to take their ground, or destroy one to sever the chain behind it |
| Enemy Cores | Can't be captured, only destroyed |

**Territory:** your territory is your **Build Area** (Core + linked Core Towers, §9.1), tinted in your color on the minimap and in Tactical View. You only see enemy territory where you've seen their Core or Core Towers (it follows fog and ghosts, so Fog Disciples never show any). The scoreboard shows your own map control %. The post-match screen plays a **conquest timelapse**: the whole map coloring in as players expanded, clashed and fell.

**What keeps a match moving without a storm**
- Locator pings (§6), Orbital Caches (§13.2), Core Vaults (§13.4), Most Wanted (§13.6), Battle Smoke (§13.7) and superweapons (§13.9) all pull players toward each other.
- **Exposure** (lobby toggle, **off by default**): when switched on, at **S 30:00 · M 45:00 · L 60:00 · The Continent 75:00 · Worldscar 90:00** every surviving core is revealed to everyone with an exact, permanent marker, and superweapon cooldowns are halved. VOX warns 60 s ahead. It's a stalemate breaker for groups that want a guaranteed finish, not a zone: nobody is forced to move.

Expected match lengths: Small 20–30 min · Medium 30–45 · Large 45–60 · The Continent 60–80 · Worldscar 75–100. With Exposure off (the default), a stubborn final two can run past these; switching it on caps the long tail.

### 13.2 Orbital Caches (supply drops)

| Map class | First wave | Interval | Caches per wave |
|---|---|---|---|
| Small | 6:00 | 4:00 | 1 |
| Medium | 6:00 | 4:00 | 2 |
| Large | 6:00 | 3:30 | 2 |
| XL | 6:00 | 3:00 | 3 (Worldscar 4) |

- **Announced 45 s before landing** with an exact marker for all players (minimap icon + a column of light in the world, visible through fog).
- Landing spots: valid land, ≥ 25 tiles from any core, weighted toward areas between players.
- Lands with a mini drop animation; anything underneath takes 300 damage.
- **Claim:** any unit or commander within 1 tile for 4 s; taking damage interrupts; the timer pauses while multiple teams contest it.

| Roll | Contents |
|---|---|
| 35% | Cash $1,500–$4,000 (scales with match time) |
| 25% | Material crate (steel, silicon, circuits, titanium; scales with time) |
| 15% | A Relic (§13.3) |
| 15% | Reinforcements: 3 Veteran units from your T2 roster (T1 if you have no Tech Lab) |
| 10% | Intel: instant ping (E ×0.5) of the 2 nearest enemy cores |

### 13.3 Relics (one-use power items)
Found in Orbital Caches and at **Relic Sites** (neutral sites guarded by dormant Sentinels worth ~1,500 HP total; each cleared site yields 1 relic and re-arms 8 min later). You hold up to **2 relics** (use: `Y` / `Shift+Y`, phone: relic button).

| Relic | Effect |
|---|---|
| Orbital Strike Beacon | 1,500 damage, radius 3, anywhere you have vision |
| Cloak Field | Your structures within radius 10 of a point become invisible for 90 s (even to units looking at them) |
| Chrono Battery | Main Grid satisfaction locked at 100% for 60 s, batteries filled |
| Prototype Walker | Spawns your faction's T3 unit at your commander, even without T3 tech |
| Phase Scanner | Your next Locator pulse is near-exact (E = 2) |
| Nanite Cloud | All your structures heal 30% over 10 s |
| Signal Scrambler | Pick a player you've pinged: their Locator is offline for 5 min |
| Gold Seeder | Creates a 16-tile gold vein with a Vein Heart on explored land |
| Mercenary Contract | 6 neutral mercs (rifle squad + 2 gun jeeps) fight for you for 3 min |
| Emergency Thrusters | Free Core Relaunch with 5 s prep |

### 13.4 Elimination & Core Vaults
- When a Core dies (and Exile isn't triggered), the player is **eliminated**.
- The killer (last hit) instantly gets **20% of the victim's cash**.
- A **Core Vault** drops at the ruins holding **50% of the victim's cash + 50% of their materials**. For its first 30 s it emits a beacon **visible to everyone**. Any commander, Harvester or Plunder Magpie claims it by channeling 5 s (interrupted by damage). Expect third parties.
- The victim's units self-destruct after 10 s. Their structures become **Derelict** (neutral): commanders can salvage them (4 s → 30% of materials) and Engineers can capture them.
- Team modes: a team is out when all its members' Cores are destroyed.

### 13.5 Exile Protocol (one comeback)
- Conditions: lobby toggle on, not used yet, and before 30:00 on Small/Medium maps, 45:00 on Large, 60:00 on XL.
- When your Core dies your commander becomes an **Exile** for **90 s** (if it was dead, it respawns once at the ruins).
- Fly to a neutral **Derelict Core** site and channel **10 s** → you reboot there as a T1 Core with **$1,500 + 30% of your previous materials** and a fresh Build Area around it. Your old structures stay Derelict. Your Core Vault still drops for the killer.
- Fail the timer → eliminated.
- Derelict Core sites per map: S 1 · M 2 · L 3 · XL 5. Each works once. Anyone can **salvage** one (20 s channel → 300 steel + 100 circuits) to deny it.

### 13.6 Most Wanted
From 12:00, every 8:00, if at least 4 players are alive: the player with the highest **net worth** becomes **Most Wanted**. Their **exact** core position is revealed to everyone for 15 s, and their units/structures pay **+50% bounty** for 3 min. VOX: "A bounty has been placed on [name]." Lobby toggle.

### 13.7 Battle Smoke
When **≥ 1,500 total damage** happens inside any 12×12-tile area within 8 s, every player sees a **Battle Smoke** marker there (fuzzed ±5 tiles) for 20 s: a minimap icon plus a tall pixel smoke column drawn over fog. One marker per area per 20 s. It tells everyone where the fights are, so they can third-party. Lobby toggle.

### 13.8 Core Relaunch (move your base)
- Available from 10:00. Cost **$2,500 + 150 steel**, **20 s** prep (core vulnerable, production halted, thruster glow visible to anyone who can see it).
- The core launches (reverse landing animation); you pick a spot that is explored, valid land and ≥ 30 tiles from any enemy core. It lands 10 s later (normal landing animation; anything under it takes 500 damage).
- Everything else you built stays put and stays yours, but Core Towers that no longer chain back to the Core's new position become Severed (§9.1), so plan the move.
- Cooldown 10:00. Starfall's first Relaunch is free. The Iron Caravan can't Relaunch (they drive instead).
- Breaks enemy Locator intel and lets you abandon a lost position for better ground, at a real price.

### 13.9 Superweapons (shared rules)
- Lobby toggle (default **on** for Medium+ maps, **off** on Small maps). One per player.
- When one is completed, **every player** gets: VOX "Warning: [faction] superweapon detected", a ping on its location (E = 16), and a **countdown timer** at the top of the screen (pure C&C).
- Charge **8:00** to the first shot, **7:00** between shots. Charging pauses when Grid satisfaction < 100%.
- On fire: 5 s global VOX warning "Superweapon launch detected." The target isn't revealed unless the weapon says so.
- Each faction's superweapon is in §15.

### 13.10 Kill feed, spectating, eliminated players
- **Kill feed** (top-right of the game view): eliminations, superweapons, Most Wanted, plus events involving you. Full feed is a toggle.
- **Placement banner** on elimination: `#5 OF 12`.
- Eliminated players can spectate. **FFA:** they watch the player who eliminated them (or anyone, with the lobby's spectator delay) and **can't chat to living players** (anti-ghosting). **Team modes:** they watch living teammates live.
- Lobby spectator slots see everything with a delay (0 / 30 / 120 s).

---

## 14. Game modes & lobby settings

### 14.1 Modes

| Mode | Rules |
|---|---|
| **Royale** (default) | Free-for-all on one conquerable map, last core standing. Caches, Relics, Core Vaults, Most Wanted, Battle Smoke, Exile, Superweapons (Medium+), optional Exposure (off by default). **No shrinking zone.** |
| **Squads Royale** | Teams of 2/3/4. Shared vision, teammates' pins visible during drop, cash transfers between teammates, can take control of a disconnected teammate's base after 60 s. |
| **Classic Conquest** | Plain C&C style: no Caches, Relics, Vaults, Most Wanted or Battle Smoke (§3.2). Superweapons on; Exposure optional (off by default). |
| **Duel** | 1v1 on Small maps with Classic rules. Ranked-ready. |
| **Skirmish** | Versus AI bots, any map, any rules (can be played solo). |
| **Custom** | Every setting editable. |

### 14.2 Lobby settings

| Setting | Options | Default |
|---|---|---|
| Mode | Royale / Squads / Classic / Duel / Custom | Royale |
| Map | 10 maps or Random (filtered by player count) | Random |
| Max players | 2–12 | Map's recommended max |
| Teams | FFA / 2s / 3s / 4s / custom | FFA |
| Starting resources | Low / Normal / High / Rich | Normal |
| Grace period | 3:00–10:00 | **5:00** |
| Locator interval | 1:30–4:00 | **2:30** |
| Exposure (late-game reveal, §13.1) | On / Off | **Off** |
| Orbital Caches | Off / Low / Normal / High | Normal |
| Superweapons | On / Off | On (Off on Small maps) |
| Exile Protocol | On / Off | On |
| Most Wanted | On / Off | On |
| Battle Smoke | On / Off | On |
| Drop Intel | Hidden / Anonymous flares / Full | Hidden |
| Unique factions | On / Off | Off |
| Fog of war | Standard / Explored map / Off | Standard |
| Unit cap | 50 / 75 / 100 / 150% | 100% |
| Game speed | 0.75× / 1.0× / 1.25× | 1.0× |
| Fill with bots | Off / Easy / Normal / Hard | Off |
| Spectators | Off / On (delay 0 / 30 / 120 s) | On, 120 s |
| Pauses per player | 0–3 (60 s each) | 0 public, 2 private |
| Caretaker AI after disconnect | 1 / 3 / 5 min | 3 min |
| Abandon after disconnect (FFA) | 5 / 10 / 20 min / Never | 10 min |
| Visibility | Public / Private (code only) + optional password | Public |

### 14.3 Recommended maps by player count

| Players | Maps |
|---|---|
| 2 | Scrapyard Bowl, Glasswater Atoll |
| 3–4 | Glasswater Atoll, Rustline Junction, Verdant Hollow |
| 5–6 | Verdant Hollow, Frostline Pass, Cinder Basin |
| 7–8 | Cinder Basin, Dustsea Expanse, Shattered Metropolis |
| 9–12 | Shattered Metropolis (max 10), The Continent, Worldscar |

---

## 15. The 10 factions

Picked in the lobby. Each faction **bends one core system**, has a unique commander line, a 6-unit roster on top of the common units (§11.3), unique structures and a superweapon. All faction abilities that would hurt or debuff enemies are disabled during grace.

### 15.0 Overview

| # | Faction | Rule it bends | Strength | Weakness | Complexity |
|---|---|---|---|---|---|
| 1 | **Plunder** | Economy (×1.75 everything) | Snowballing, raids, theft | Fragile, pays double bounties, easy to find | ★☆☆ |
| 2 | **Fog Disciples** | Fog of war | Unscoutable bases, invisible armies | Weak structures; flares, sweeps and fire | ★★★ |
| 3 | **Iron Caravan** | Static bases | Mobile base, dodges Locators, free field repairs | Weak static defense | ★★☆ |
| 4 | **The Brood** | Power (they don't use it) | Numbers, fights that feed themselves | Fragile; creep reveals them; fire | ★★☆ |
| 5 | **Voltwrights** | Power → cash | Power economy, brutal at home | Weak when stretched off the Grid | ★★☆ |
| 6 | **Bulwark** | Defense | Walls, entrenchment, turtling | Slow, no combat aircraft | ★☆☆ |
| 7 | **Starfall Corps** | Deployment (the drop) | Drop structures and troops anywhere in vision | Needs vision + Uplink; pricey | ★★☆ |
| 8 | **Cipher Collective** | Information (Locator) | Fast exact pings, decoy cores, hacking | Fragile frontline | ★★★ |
| 9 | **Rimebound** | Terrain (water → ice) | Ice bridges, slowing everything | Hot maps, fire | ★★☆ |
| 10 | **Deepcore Syndicate** | Movement (tunnels) | Tunnels, drill-anywhere economy | No aircraft at all | ★★☆ |

**Balance target:** every faction within a 45–55% win-rate band in bot-vs-bot simulations (§25.3) before human playtests. Every rule-bending mechanic must have an explicit counter listed.

---

### 15.1 PLUNDER — *"Everything's for sale. Especially yours."*
Sky-pirate salvage fleets that strip worlds for loot. **Palette:** brass gold, crimson, tar black. **Silhouettes:** sails, hooks, patchwork armor.

**Commander:** Skiff → Corsair → Galleon (+10% speed, −10% HP).
**Signature (Q) — Smash & Grab:** hover over an enemy Refinery, Exchange, Depot, Core or Harvester for 3 s to steal up to **$300 / $600 / $1,000** (by tier) from their cash (then ×1.75). 45 s cooldown.

**Traits**
- **Golden Hoard (headline):** **×1.75 cash and materials from every income source**: gold, stipend, bounties, salvage, Derricks, caches, Vaults, Exchange sales, theft and everything extractors produce. (Crafting is a conversion, not income, so it isn't multiplied. Starting resources and storage caps aren't multiplied.)
- **Plunder Rights:** +20% damage vs economy targets (Harvesters, Refineries, drills, Depots, Exchanges); 10% of that damage is stolen from the owner's cash (if they have it).
- **Claim Flags (Build Area):** Plunder's Core Towers are pirate flags: half cost, twice as fast to build, but −40% HP. Plant them fast, lose them fast.

**Drawbacks**
- **Wanted:** enemies earn **×2 bounty** for killing Plunder units and structures.
- **Glittering Hoard:** enemy Locator pings on Plunder use E ×0.5, and they're usually the Most Wanted target.
- **Glass cannons:** all Plunder troops −15% HP.

**Unique structure — Black Market** (replaces the Exchange): sells materials at **85%**, buys at **120%**, and sells **Contraband** (hold max 3):
- Smoke Bomb ($300): smoke cloud radius 4 for 12 s (blocks LOS).
- Sticky Mine ($400): attach to an enemy vehicle; 400 damage after 5 s.
- Bribed Informant ($1,500): instant ping of one random enemy core (E ×0.7).
- Fence the Goods: sell one held Relic for $2,000.

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Deckhand | Light inf | T1 | $90 | Scattergun: range 4, +50% vs infantry within 2 tiles. Each kill drops $10 extra loot |
| Scrapjack | Light veh | T1 | $450 | 2.9 t/s buggy. **Harpoon** (range 6): hooked vehicle/Harvester slowed 50% for 6 s and dragged 2 tiles |
| Cutthroat | Special inf | T2 | $600 | Stealthed while not moving. **Heist:** enter an enemy Refinery, Exchange or Core to steal 25% of their cash (max $4,000, then ×1.75). Consumed |
| Broadside | Main veh (Hover) | T2 | $1,000 | Crosses water. Side cannons: +60% damage vs targets on its flanks, −40% head-on (rewards circling micro) |
| Magpie | Light air | T2 | $900 | Auto-collects caches, Vaults, cash drops and wrecks within 10 tiles; claims 2× faster; weak gun |
| Kraken | T3 (Hover) | T3 | $3,400 | Hover dreadnought, crosses water, carries 6 infantry. **Grapple:** pulls up to 3 enemy units toward it (range 8, 20 s cd) |

**Superweapon — The Gilded Broadside:** a money cannon. Load it with up to **$10,000** at any time. It deals **0.8 damage per dollar** in a 6-tile radius (falling off to 25% at the edge): $5,000 → 4,000 damage at the center. **30% of the dollars fired scatter as gold coin drops** around the impact that anyone can collect.

**Plays like:** a snowballing economy and constant raids. **Countered by:** early aggression, Jammers can't save them from the ×0.5 pings, and every kill on them pays double.

---

### 15.2 FOG DISCIPLES — *"What you cannot see, you cannot fight."*
A mist-worshipping order with vapor engines and lantern-eating beasts. **Palette:** pale lavender, slate grey, ghost teal. **Silhouettes:** cloaks, censers, round vapor tanks.

**Commander:** Wisp → Shade → Haar. **Passive — Mistcloak:** stealthed while stationary inside Disciple shroud.
**Signature (Q) — Fog Bank:** drop a fog cloud (radius 5, 20 s) within 12 tiles; it counts as Disciple shroud. 30 s cooldown.

**Traits**
- **Eternal Mist (headline):** every Disciple structure has a **Shroud Aura** (radius = half its footprint + 3 tiles; walls only 1 tile). For enemies, aura tiles are **always shroud, even if explored before**: no terrain memory, no ghosts. Enemies only see inside with vision sources **physically inside** the shroud, and even then only within 3 tiles (Fog Blind). **The moment they leave, the fog returns** (within 1 s).
- **Fog Net:** two anchors within **Link Range** (12 tiles; 16 with *Thickened Mist* at T2; 20 with *Endless Haar* at T3) form a **Fog Bridge**: a 5-tile-wide corridor of shroud between them. When **three** anchors are all linked to each other, the **triangle between them fills with shroud**. Every Disciple structure except walls is an anchor (Mist Pylons are cheap anchors).
  - Algorithm: Delaunay triangulation of anchor centers; keep edges ≤ Link Range; a triangle fills only if all 3 of its edges are kept. Recompute only when anchors are added/removed (§21.6).
- **Fog Blind:** enemy units inside Disciple shroud have vision capped at 3 tiles and don't benefit from shared vision of units outside it.
- **Shrouded Harvest:** Disciple drills, Harvesters and Constructor Drones inside their shroud are stealthed.
- Enemy Locator pings on Disciples use **E ×2**.
- **Mist is territory (Build Area):** Fog Net bridges and filled triangles count as Disciple Build Area, so their territory grows wherever their mist reaches (Core Towers work normally too, and act as anchors).

**Drawbacks**
- Structures −25% HP.
- Each anchor costs +0.5 PU/s. If Main Grid satisfaction < 50%, **bridges and triangles collapse** (auras stay).
- **Flares, Sweeps and fire dispel the shroud** where they are, while they last. Burning tiles can't hold mist.

**Unique structures**
- **Mist Pylon** (1×1, 8 Cu, 0.5 PU/s, 150 HP): cheap net anchor.
- **Vapor Engine** (2×2, 40 Cu + 20 Fe): burns 2 water/s → 12 PU/s and emits a radius-4 mist that counts as shroud.

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Acolyte | Light inf | T1 | $110 | Mist-bolt (Electric). Stealthed while stationary inside own shroud |
| Lantern Eater | Light veh (beast) | T1 | $500 | Attacks apply **Clouded** (−50% vision, 8 s); ×2 damage vs Comms Arrays, Locators, Sensor Towers and scouts |
| Mistwalker | Special inf | T2 | $500 | Permanently stealthed; ignores the 1.5-tile proximity reveal (only detection/Flares/Sweeps find it). First shot from stealth ×2 damage |
| Censer Crawler | Main veh | T2 | $1,100 | Projects a radius-6 **mobile shroud** around itself (counts as Disciple shroud). 1.2 t/s. Your army walks inside the fog |
| Shroud Moth | Light air | T2 | $850 | Leaves a fog trail (12 s). Units it hits are **Haunted** (visible to Disciples through fog for 20 s) |
| Wraith Engine | T3 | T3 | $3,200 | +50% speed in Disciple shroud; untargetable for 2 s after leaving shroud (6 s cd); heavy energy lance |

**Superweapon — The Great Shroud:** for 60 s every enemy's vision shrinks to 3 tiles around their units and 5 around their structures, their minimaps go dark, and **all of their explored map and ghosts are erased**. They forget the world.

**Plays like:** ambushes, invisible expansions, an unscoutable base. **Countered by:** Flares, Sweeps, Sensor Towers, fire, and brute-forcing into the fog with a big army.

---

### 15.3 IRON CARAVAN — *"Home is wherever we stop."*
Nomad clans riding colossal crawlers across a dying world. **Palette:** rust orange, bleached canvas, turquoise. **Silhouettes:** wheels, tarps, tow chains.

**Commander:** Kite → Dust Hawk → Sky Barge.
**Signature (Q) — Tow Line:** tow a packed Wagon or a friendly vehicle at the commander's speed (Q again to release).

**Traits**
- **Rolling Core (headline):** the Core can **Pack** (12 s) into a giant crawler, drive at 0.6 t/s and **Unpack** (12 s) anywhere valid. While packed: no production, no stipend, Core armor +50%.
- **Pack Up:** every Caravan structure (except walls, nodes and 1×1 turrets) can pack into a **Wagon** (8 s), drive at 1.0 t/s and redeploy anywhere for free (8 s unpack + 8 s settling before it works).
- **Trail-Blind:** enemy Locator pings show where the Caravan Core was **60 s ago**.
- **Field Repairs:** packing a structure and redeploying it restores it to full HP (once every 2 min per structure). A battered outpost can roll away and come back whole.
- **Field Smelters:** Harvesters can refine on the spot (toggle) at 75% value, skipping the Refinery trip.
- **Wandering Claims (Build Area):** the Rolling Core keeps projecting its build radius while it drives. Caravan Core Towers pack and move like any other Caravan structure (radius 0.6× instead of 0.8×). **Packed Wagons can unpack anywhere**, even outside the Build Area; only new construction needs it.

**Drawbacks**
- No Railgun and no Shield Projector; turrets cost +25% materials; walls +50%.
- Core HP −20%.
- Can't use Core Relaunch (they drive instead).

**Unique structure — Caravanserai** (3×3, $1,000 + 60 Cu): market + repair hub (vehicles within 5 tiles repair 2%/s), launches Kite Bombers, and its Wagon carries 4 infantry.

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Lancer Rider | Light inf (mounted) | T1 | $150 | 2.2 t/s. **Charge:** dash 4 tiles, +100% damage on first hit (10 s cd) |
| Waterbearer | Special inf | T1 | $250 | Heals infantry 8 HP/s nearby; extinguishes fire; gives nearby turrets free Coolant (+30%) |
| Dune Skimmer | Light veh | T1 | $420 | +50% speed on sand/dirt; dust trail blocks enemy LOS behind it for 4 s |
| Siege Wagon | Artillery | T2 | $1,200 | Unpack (2 s) to fire, range 18; pack to move |
| Kite Bomber | Light air | T2 | $950 | Drops caltrops (slow 40%, 10 s) and firebombs. Launches from Airpad or Caravanserai |
| Juggernaut Crawler | T3 | T3 | $3,600 | Mobile fortress with **2 hardpoints**: mount any of your 2×2 turrets (pay its materials). Internal battery runs them 120 s; recharges near your Grid |

**Superweapon — Exodus Engine:** instantly jumps the Core **and every Caravan structure within 15 tiles of it** to any explored, valid location (≥ 30 tiles from enemy cores). Each arriving structure deals 400 damage in a 3-tile ring. An escape tool, or a way to drop an entire base on someone's doorstep.

**Plays like:** never where you left them. **Countered by:** hitting them while packed (no production), early pressure before their base is self-sufficient, and out-scouting the stale pings.

---

### 15.4 THE BROOD — *"We are many. We are hungry."*
A bio-swarm that grows its bases like coral and feeds on the dead. **Palette:** acid green, chitin purple, bone white. **Silhouettes:** organic curves, carapaces, pulsing sacs.

**Commander:** Drone Mother → Brood Matriarch → Hive Leviathan.
**Signature (Q) — Spawn Brood:** spawn 4 Broodlings (20 s lifetime) at the commander. 30 s cooldown.

**Traits**
- **Biomass, not power (headline):** the Brood **never use electricity**. Everything that would draw PU draws **Biomass/s** instead (same numbers, same satisfaction rules; their turrets are reskinned as organic growths, and the Core's built-in 10/15/20 output is Biomass). Biomass comes from:
  - **Corpses:** any unit (any team) that dies on Brood creep yields Biomass = 10% of its cost.
  - **Digesters:** eat any raw material, 1 item → 2 Biomass.
  - **Spore Pods:** 3 Biomass/s each.
- **Creep is their Build Area (no Core Towers):** Brood structures must be built on **creep**. The Core spreads creep out to the normal Core build radius; Creep Tumors spread it to 0.5× the Core radius (S 9 · M 12 · L 15 · XL 18 · Worldscar 20); creep grows 1 tile / 4 s. Burned creep can't be built on until it regrows. Connected creep also **replaces the Grid** (shares Biomass and materials). On creep, Brood units get +25% speed and regenerate 1% HP/s.
- **Overrun:** Broodlings come in pairs; Brood infantry supply cost halved.
- **Feeding Frenzy:** bounties ×1.5.

**Drawbacks**
- All units −30% HP.
- Structures off creep wither (−2% HP/s).
- **Creep is terrain:** anyone who has explored an area sees the creep, so the base's size is obvious.
- Fire deals ×2 to Brood structures and burns creep away (regrows after 20 s).

**Unique structures**
- **Creep Tumor** (1×1, 15 Cu, 400 HP): spreads creep to 0.5× the Core radius; must be placed on existing creep. The Brood's version of a Core Tower: cheap and fragile instead of tough, so they spread wide but lose ground easily.
- **Digester** (2×2, 40 Cu): eats materials → Biomass; also eats corpses within 6 tiles.
- **Spore Pod** (1×1, 20 Cu): 3 Biomass/s.
- Reskins: Spawning Pit (Barracks), Beast Den (War Factory), Roost (Airpad), Gold Grub (Harvester).

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Broodling (pair) | Light inf | T1 | $130 / pair | Melee swarmers. On death, 25% chance to leave a biomass blob (+20) |
| Spitter | AT inf | T1 | $200 | Acid spit: **Corroded** (max 2 stacks) |
| Carapace Beetle | Main "vehicle" (beast) | T1 | $650 | Tanky ram with knockback; regenerates 3%/s on creep |
| Burrower | Special inf | T2 | $450 | **Burrow:** invisible, immobile; ambush +100% first hit. T3 upgrade *Tunnel Crawl*: moves while burrowed at 0.6 t/s |
| Gorgefly | Light air | T2 | $800 | Eats corpses (heals + Biomass); drops Spore Mines (slow 30% + Acid) |
| Hive Titan | T3 | T3 | $3,000 | Walking hive: spawns a Broodling pair every 15 s (max 8 alive); bursts into 8 Broodlings on death |

**Superweapon — Brood Bloom:** fire a seed pod at any explored location within 120 tiles of a Brood structure. After 6 s it bursts: **24 Broodlings + 2 Carapace Beetles** and a temporary creep patch (radius 10, 90 s) that slows enemies 30%.

**Plays like:** overwhelming numbers and fights that pay for themselves. **Countered by:** fire, splash damage, Arc Coils, and refusing to fight on their creep.

---

### 15.5 VOLTWRIGHTS — *"The grid provides."*
An electricians' guild whose cities hum. **Palette:** electric cyan, copper, navy. **Silhouettes:** coils, insulators, glowing cables.

**Commander:** Spark → Dynamo → Thunderbird.
**Signature (Q) — Overcharge:** a target structure or unit gets **+100% output / fire rate / production** for 8 s. 30 s cooldown.

**Traits**
- **Overcurrent (headline):** all generators **+50%** output; Power Nodes **+60%** range.
- **Sell the Surplus:** every 10 PU/s of unused Main Grid surplus pays **$1/s** (max $15/s) once batteries are full.
- **Electric Army:** Voltwright vehicles and aircraft run on charge. Inside any Voltwright power field (node range of their Grid, or a parked Coil Rover) they're always charged. Outside, the battery lasts **120 s of activity**, then they drop to 50% speed and fire rate. Full recharge in 10 s inside a field.
- **Live Wires:** enemy ground units crossing an energized node-to-node link take 30 Electric damage (1 s cooldown per unit). Power lines are fences.
- **Conductor Towers (Build Area):** Voltwright Core Towers double as Large Power Nodes (power and materials ride the tower chain) and get +20% radius while Main Grid satisfaction is 100%.

**Drawbacks**
- EMP lasts ×2 on them.
- When Main Grid satisfaction < 100%, their troops also slow (× satisfaction).
- Electric Army battery limits deep raids.

**Unique structures**
- **Tesla Coil** (2×2, 60 Cu + 40 rubber, 5 PU/s, range 7): chain lightning to 4 targets, 50 DPS on the primary, ground.
- **Capacitor Bank** (3×3, 60 steel + 60 rubber): stores 20,000 PU. **Discharge** (60 s cd): EMP pulse radius 8 disables enemy vehicles/structures for 5 s and empties the bank.

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Arc Trooper | Light inf | T1 | $150 | Chain-lightning rifle (Electric, 3 bounces) |
| Linesman | Special inf | T1 | $200 | Field engineer: builds Power Nodes (3 Cu each) anywhere, even outside the Build Area (field work); repairs vehicles 15 HP/s |
| Coil Rover | Light veh | T1 | $500 | Mobile pylon: parked 1 s → radius-8 power field (powers the Electric Army and Guardian tethers) |
| Tesla Tank | Main veh | T2 | $1,000 | Chain-lightning cannon. **Ground Out:** deploys into a static coil (+50% range, immobile) |
| Stormcrow | Heavy air | T2 | $1,500 | Slow zeppelin; lightning hits all enemy ground units beneath it (radius 3) |
| Thunder Walker | T3 | T3 | $3,400 | Rail-cannon mech; +1% damage per 10 PU/s of Main Grid surplus (max +60%) |

**Superweapon — Thunderhead Array:** a lightning storm (radius 10) at any explored point for 30 s: a bolt every 0.5 s for 250 Electric damage, and enemy structures inside are EMP'd (unpowered) for 45 s.

**Plays like:** a power economy that turns into cash, deadly inside its fields. **Countered by:** cutting nodes, EMP, fighting far from their Grid.

---

### 15.6 BULWARK — *"Let them break upon us."*
Mountain fortress-builders. **Palette:** granite grey, steel blue, banner red. **Silhouettes:** blocky stone, banners, battlements.

**Commander:** Mason → Castellan → Citadel (−15% speed, +25% HP).
**Signature (Q) — Raise Rampart:** instantly raise a 5-tile line of Copper Walls (costs 30 Cu) facing the cursor/finger. 20 s cooldown.

**Traits**
- **Fortify (headline):** walls and turrets **+50% HP** and cost **−25% materials**; repair speed +50%.
- **Entrench:** troops that stay still for 3 s become **Entrenched**: +30% armor, +1 range. Moving breaks it.
- **Bastion Walls:** Bulwark walls **block vision**, and infantry can stand on Large Walls (garrison, +1 range).
- **Keep Towers (Build Area):** Bulwark Core Towers have +100% HP (8,000), block vision like Bastion Walls, and garrison 4 infantry who fire out with +1 range. Their territory is very hard to cut.

**Drawbacks**
- Troops −20% speed and +10% cost.
- **No combat aircraft.** Only the Skylifter, Constructor Drones and the unarmed **Gyro Observer** scout ($400, T1).

**Unique structures**
- **Gatehouse** (3×1, 30 steel): a 2,400 HP gate that's also a Bastion Wall.
- **Keep** (3×3, $1,200 + 80 steel): garrisons 10 infantry (+1 range, −50% damage taken).

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Shieldwall Trooper | Light inf | T1 | $140 | Front shield blocks 60% of frontal damage |
| Mortar Team | Special inf | T1 | $300 | Indirect fire, range 12 (min 3), needs vision |
| Sapper | Special inf | T2 | $450 | Builds Tank Traps/Copper Walls in the field; demolition charge ×3 vs walls and gates; carries 2 mines |
| Rampart Walker | Main veh | T2 | $1,100 | Deploys into a 3-tile Bastion Wall (blocks movement and vision); undeploys in 2 s |
| Siege Crawler | Artillery | T2 | $1,300 | Range 20 (outranges most turrets); 0.9 t/s |
| Bastion Colossus | T3 | T3 | $3,800 | Deploys into a fortress: 4 auto-turrets, +100% armor; undeploy 5 s |

**Superweapon — Aegis Dome:** everything you own within 12 tiles of a target point (anywhere you have vision) becomes **invulnerable for 15 s** and reflects 25% of incoming damage.

**Plays like:** a turtle that creeps forward behind walls. **Countered by:** air, artillery that outranges their turrets, superweapons, and out-expanding them across the map.

---

### 15.7 STARFALL CORPS — *"Death from above. Delivery included."*
An orbital military that lives on dropships and hates touching the ground. **Palette:** white, signal orange, black. **Silhouettes:** sleek hulls, fins, drop pods.

**Commander:** Lancet → Falcon → Orbital Carrier.
**Signature (Q) — Beacon Drop:** plant a drop beacon where the commander is (max 3, 300 HP, stealthed except within 4 tiles). Extends Orbital Delivery to 8 tiles around it.

**Traits**
- **Orbital Delivery (headline):** Starfall structures can be **dropped from orbit** onto any tile inside their Build Area that their units, structures or beacons can see, with no builder needed there, instead of being beam-built: +15% cost, lands after 6 s, 100 impact damage in 1 tile. Normal building still works.
- **Drop Pods:** infantry and light vehicles are delivered by pod straight to the factory's rally point if it's in vision (8 s descent). Enemies who can see the target area get a red target marker (counterplay), and Point Defense can shoot pods down.
- **Orbital Requisition:** Orbital Caches give Starfall +25%, and they see cache announcements 30 s before everyone else.
- **Second Drop:** the first Core Relaunch is free.
- **Orbital Claims (Build Area):** Core Towers can be dropped from orbit onto any tile they have vision of, **even outside the Build Area** (+50% cost, radius 0.6×, lands after 6 s). Dropped towers stay linked through the Orbital Uplink, so Starfall can leapfrog across the map.

**Drawbacks**
- All troops +10% cost; ground vehicles −15% HP.
- Losing the **Orbital Uplink** disables Orbital Delivery and Drop Pods until it's rebuilt, and Severs every Orbital Claim tower that isn't also chained back to the Core normally.

**Unique structure — Orbital Uplink** (3×3, $1,500 + 60 Cu + 30 Si, 6 PU/s): required for Orbital Delivery and Drop Pods.

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Drop Trooper | Light inf | T1 | $160 | **Jump Jet:** hop 6 tiles (12 s cd); landing stuns 1 s in a 1-tile radius |
| Lander Buggy | Light veh | T1 | $480 | Rocket buggy, always pod-delivered; burst rockets (Explosive) |
| Pathfinder | Special inf | T2 | $500 | Plants drop beacons (3 max) that extend Orbital Delivery |
| Gyro Gunship | Heavy air | T2 | $1,100 | VTOL gunship; strong vs ground; hovers over anything |
| Kestrel Interceptor | Light air | T2 | $1,000 | Fast anti-air jet. Patrol mode auto-engages air within 12 tiles |
| Atlas Orbital Mech | T3 | T3 | $3,500 | Only delivered by orbital drop: 600 impact damage radius 3; heavy autocannons |

**Superweapon — Kinetic Lance:** a tungsten rod from orbit. A 3 s warning marker is visible to anyone who can see the target. Then **3,000 damage** at the center falling to 500 at 5 tiles, leaving a crater (rubble terrain) for 90 s.

**Plays like:** opens a front anywhere it has vision. **Countered by:** killing the Uplink, Point Defense, denying vision (Fog Disciples are a nightmare for them).

---

### 15.8 CIPHER COLLECTIVE — *"We already know where you are."*
Hacker cells merged with a rogue AI. **Palette:** phosphor green on black, magenta glitch accents. **Silhouettes:** antennas, server racks, scanline dithers.

**Commander:** Packet → Daemon → Oracle.
**Signature (Q) — Spoof:** a hologram copy of your commander (15 s) that mirrors your movement; enemy units and turrets target it. 25 s cooldown.

**Traits**
- **Signal Supremacy (headline):** Cipher's Locator is the **Data Spire**: pulses every **1:30** with **E ×0.5**, and can be **built from 4:00** so it's online the instant weapons go free (it can't pulse before 5:00).
- **Ghost Cores:** up to 2 **Decoy Cores** that show up on enemy Locator pings exactly like real Cipher cores, and look real when seen until they take 10% damage or get hit by a Flare/Sweep.
- **Intercept:** whenever an enemy Locator pings Cipher, Cipher gets a reverse ping on that Locator (E = 15).
- **Data Trading:** +$200 per enemy core pinged per pulse (decoys don't pay) and +$50 per enemy structure revealed for the first time.
- **Hijack (Build Area):** Netrunners can hijack an enemy Core Tower (8 s channel): for 90 s its radius counts as Cipher Build Area instead of the owner's, which can sever the owner's chain behind it. Build behind their lines while it lasts.

**Drawbacks**
- Combat troops −15% HP; vehicles +10% cost.
- EMP lasts ×2 on Cipher structures.

**Unique structures**
- **Data Spire** (replaces the Locator Array; same cost and size).
- **Decoy Core** (4×4, $800 + 40 Cu, 1,000 HP): no function; looks like a Core. Max 2.

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Glitch Trooper | Light inf | T1 | $140 | Glitch rounds: target's next attack delayed 1.5 s; 3 stacks = 2 s stun |
| Netrunner | Special inf | T1 | $350 | **Hack** (4 s channel, range 5, 30 s cd): enemy turret fights for Cipher for 20 s; enemy Comms Array → steal their minimap for 30 s; enemy vehicle → disabled 8 s; enemy Core Tower → hijacked for 90 s (8 s channel) |
| Mirage Projector | Light veh | T2 | $900 | Projects up to 6 holograms of nearby allied units (1 HP, no damage) |
| Firewall Rig | Main veh | T2 | $1,000 | Deploys a 7-tile energy line for 6 s that blocks enemy projectiles (not units). 20 s cd |
| Leech Drone | Light air | T2 | $750 | Latches onto an enemy structure: shares its vision and drains 5 PU/s from that Grid until killed (200 HP) |
| Overmind Walker | T3 | T3 | $3,600 | **Commandeer** (12 s channel): permanently takes control of an enemy vehicle (not T3 or commanders); 45 s cd |

**Superweapon — Blackout Protocol:** for 60 s every enemy loses their minimap and their Locator countdown resets, and every enemy turret within 14 tiles of the target point is hacked to fight for Cipher for 20 s.

**Plays like:** information control and deception; wins fights before they start. **Countered by:** Sensor Towers, Flares on suspicious cores, killing the Data Spire, straight brawls.

---

### 15.9 RIMEBOUND — *"The cold always wins."*
Glacier clans with cryo-tech. **Palette:** ice white, glacial blue, deep navy. **Silhouettes:** crystals, fur, frosted armor.

**Commander:** Frostling → Glacier Hawk → Winter Ark.
**Signature (Q) — Flash Freeze:** freeze water tiles in radius 4 into thick ice (walkable for 3 min), **or** root enemy units in radius 2 for 1.5 s. 25 s cooldown.

**Traits**
- **Permafrost (headline):** Rimebound structures spread **Permafrost** in radius 4: enemy ground units on it move **−30%**; Rimebound units move +15% on ice, snow and permafrost.
- **Ice Bridges:** Cryo Pylons and the commander freeze water into walkable ice, creating **new paths across rivers, lakes and seas**. Ice melts after 3 min unless a Cryo Pylon maintains it. Rimebound units never crack thin ice; enemy Heavy units still can.
- **Cold Fusion:** **Cryo Generators** make power from cold with no fuel.
- **Shatter:** Rimebound damage vs Frozen targets ×1.5.
- **Ice Spires (Build Area):** Rimebound Core Towers can be placed on water. While standing, they freeze all water in their radius into thick ice, and Rimebound can build on that ice. Lakes and seas become their territory.

**Drawbacks**
- Hot maps (Cinder Basin, Dustsea Expanse): Cryo Generators −40% and Permafrost radius halved.
- Troops −10% speed off ice/snow/permafrost.
- Fire deals +50% damage to Rimebound units.

**Unique structures**
- **Cryo Pylon** (2×2, 40 Cu + 20 Fe, 2 PU/s): keeps water frozen within radius 6 while powered; Permafrost radius 6.
- **Cryo Generator** (2×2, 30 Cu + 20 Fe): 10 PU/s on snow/ice/permafrost (its own permafrost counts after 20 s, so it works anywhere eventually).

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Frost Trooper | Light inf | T1 | $120 | Cryo rifle: Chill stacks (3 = Frozen 1.5 s) |
| Icebreaker | Main veh | T1 | $800 | Ram: instantly shatters Frozen infantry; +100% damage vs Frozen; never cracks ice |
| Icepick Sapper | Special inf | T2 | $400 | Plants ice mines (Frozen 3 s); freezes a 6-tile line of water into a bridge |
| Hailstorm Battery | Artillery | T2 | $1,200 | Ice shards raise 3-tile ice walls on impact for 8 s (blocks movement) |
| Snowhawk | Light air | T2 | $950 | Fast strafing, applies Chill; +30% speed in blizzards |
| Frost Colossus | T3 | T3 | $3,500 | Freezes water under itself (walks across seas); Chill aura radius 4; Shatter Stomp |

**Superweapon — Absolute Zero:** radius 12: enemy units **Frozen for 10 s** (Shatter ×2 during it), enemy structures unpowered for 30 s, and all water becomes thick ice for 5 min.

**Plays like:** terrain control; water maps become theirs and everyone else moves through syrup. **Countered by:** fire, hot maps, air, and breaking their Cryo Pylons so the ice melts under them.

---

### 15.10 DEEPCORE SYNDICATE — *"The surface is for targets."*
Mining barons who live underground. **Palette:** ochre, coal black, lamp yellow. **Silhouettes:** drills, hard hats, headlamps.

**Commander:** Borehawk → Excavator → Mother Lode. The commander can use Tunnel Entrances.
**Signature (Q) — Seismic Ping:** reveals ore, burrowed units and enemy tunnels in radius 15 for 5 s. 30 s cooldown.

**Traits**
- **Tunnel Network (headline):** build up to **6 Tunnel Entrances** anywhere on land. Any of your units can enter one and exit any other after **2 s + 1 s per 40 tiles**. Inside they're invisible and invulnerable. If an entrance is destroyed, its occupants eject at the nearest other one (or take 50% damage if none are left). On XL maps this turns a multi-minute march into seconds.
- **Deep Drill:** Deepcore drills work on **any** ground tile, extracting **Deep Ore** (random copper/iron/coal/sand) at 35% of normal rate. On real ore they get **+50%**, on gold **+25%**.
- **Seismic Sense:** enemy ground units moving within 10 tiles of any Deepcore drill or Tunnel Entrance appear as **tremor markers** (approximate, through fog).
- **Tunnel Claims (Build Area):** Tunnel Entrances can be dug wherever one of their ground units is standing, **even outside the Build Area**, and each projects a small build radius (0.4× the Core's) that's always linked through the tunnel network. Max 6, so pick them carefully.

**Drawbacks**
- **No aircraft at all** (besides the commander and Constructor Drones).
- Surface structures −15% HP.
- Using a tunnel exit kicks up dust visible through fog to anyone within 30 tiles for 3 s.

**Unique structures**
- **Tunnel Entrance** (2×2, $600 + 40 Cu, 1,200 HP). Max 6.
- **Bore Rig** (3×3, 60 steel + 30 Si, 4 PU/s): pulls 0.8 items/s of a chosen raw material (not titanium or aetherite) from anywhere.

| Unit | Class | Tier | Cost | Role & abilities |
|---|---|---|---|---|
| Miner | Light inf | T1 | $130 | Pick + shotgun; mines gold veins on foot (5 gold/s, carries 50); plants charges on structures |
| Drill Tank | Main veh | T1 | $850 | Drill ×2 vs structures and walls. **Dig Through:** tunnels through cliff/rock tiles (2 s per tile), making permanent new paths |
| Sapper Mole | Special inf | T2 | $500 | Burrows and travels underground (0.8 t/s, invisible); surfaces anywhere to plant an 800-damage breaching charge |
| Rock Hauler | Main veh (APC) | T2 | $1,000 | Carries 8 infantry; burrows and travels underground (1.0 t/s, invisible) |
| Quake Crawler | Artillery | T2 | $1,200 | Seismic shockwave down a 10-tile line; passes under walls; 0.5 s stun |
| Behemoth Bore | T3 | T3 | $3,800 | Burrows at 3 t/s and erupts beneath a target: 1,200 damage radius 3, then fights on the surface; 60 s burrow cooldown |

**Superweapon — Seismic Detonator:** a 10 s earthquake in radius 14: structures lose 15% max HP every 2 s (Cores capped at 40% total), units are stunned 3 s, and impassable fissures open for 120 s.

**Plays like:** invisible movement, surprise breaches and an economy that works anywhere. **Countered by:** air (they have none), Sensor Towers, and camping their tunnel exits.

---

## 16. The 10 maps

### 16.0 How maps work

**Format: macro layout + seeded fill.** Each map is a `MapDef` (§23) that defines the *macro layout* (regions, cliffs/plateaus, rivers, roads, rails, lava channels, forests, neutral sites, resource zones, events). At match start the server combines it with a **seed** to procedurally fill tile details: ore patch shapes and amounts inside resource zones, tree scatter, rubble, decals, which candidate Derricks exist. Every match on the same map plays differently, but the strategic layout stays learnable.

- **Authoring:** draw the macro layout in **Tiled** (free map editor; object layers for regions/sites, tile layers for hand-painted overrides). A build script converts Tiled JSON → `MapDef`. Hand-painted tiles always override generated ones.
- **Validation (runs at build time and on every seed):**
  - All landable areas reachable by ground, or by the map's crossing mechanic (tides, Mag-Rail, bridges).
  - At least **2× max players** valid drop spots exist with the spacing rule.
  - **Fairness check:** sample 200 random drop configurations; for each, compute resources within 40 tiles of every core. Reject the seed if the richest/poorest ratio exceeds 1.6× (median config).
- **Size classes:** Small 96–128 · Medium 160–192 · Large 256–320 · XL 512–768 tiles square.

**Neutral sites by map class**

| Class | Derricks ($6/s) | Comms Towers | Relic Sites | Derelict Cores | Aetherite nodes | Gold veins |
|---|---|---|---|---|---|---|
| Small | 2 | 0 | 1 | 1 | 2 | 6–8 |
| Medium | 4 | 2 | 2 | 2 | 3 | 10–14 |
| Large | 6 | 3 | 3 | 3 | 4 | 16–22 |
| XL (The Continent) | 10 | 6 | 5 | 5 | 6 | 30–40 |
| XL (Worldscar) | 16 | 8 | 7 | 5 | 8 (+ meteors) | 50–60 |

- **Derrick:** captured by an Engineer, pays $6/s.
- **Comms Tower:** captured by an Engineer, gives permanent vision radius 20 around it.
- **Relic Site / Derelict Core:** §13.3, §13.5.

**Travel times** (infantry 1.4 t/s with a 1.3× path factor; tanks ≈ ×0.9, buggies ≈ ×0.5, aircraft fly straight at ≈ ×0.3):

| Map | Tiles | Nearest enemy (typical) | Average enemy | Corner to corner |
|---|---|---|---|---|
| Scrapyard Bowl | 96² | 0:40 | 0:50 | 2:05 |
| Glasswater Atoll | 128² | 0:50 | 1:05 | 2:50 |
| Rustline Junction | 160² | 1:00 | 1:20 | 3:30 |
| Verdant Hollow | 176² | 1:05 | 1:35 | 3:50 |
| Frostline Pass | 192² | 1:10 | 1:35 | 4:10 |
| Cinder Basin | 256² | 1:30 | 2:05 | 5:35 |
| Dustsea Expanse | 288² | 1:40 | 2:20 | 6:20 |
| Shattered Metropolis | 320² | 1:40 | 2:30 | 7:00 |
| **The Continent** | **512²** | **2:20** | **4:05** | **11:10** |
| **Worldscar** | **768²** | **3:15** | **6:10** | **16:50** |

XL maps are genuinely huge: an infantry army needs several minutes to reach anyone, and a cross-map march on Worldscar takes ~17 minutes. That's what Mag-Rails, tunnels, aircraft, Core Tower chains, Orbital Delivery, Outpost Beacons and Core Relaunch are for.

**ASCII legend** (thumbnails are layout sketches, not to scale): `^` cliff/mountain · `~` water · `:` tidal sandbar / special ring · `T` forest · `'` tall grass · `.` open ground · `$` gold · `*` aetherite/relic · `#` scrap/ruins · `=` rail/road/bridge · `L` lava · `v` vent · `o` derrick · `M` Mag-Rail station · `,` swamp · `;` dunes

---

### 16.1 Scrapyard Bowl — Small · 96×96 · 2–4 players
**Biome:** industrial junkyard inside a crater bowl. **Weather:** none. **Day/night:** no.

```
^^^^^^^^^^^^^^^^^^^^^^^^
^ ..$$  ##  ##  $$..   ^
^ ..  ##   ..   ##  .. ^
^ $$ .. #======# .. $$ ^
^ ..  # = $$$$ = #  .. ^
^ ..  # = $*$$ = #  .. ^
^ $$ .. #======# .. $$ ^
^ ..  ##   ..   ##  .. ^
^ ..$$  ##  ##  $$..   ^
^^^^^^^^^^^^^^^^^^^^^^^^
```

- **Signature — The Compactor:** the central 12×12 pit holds the richest gold vein and one of the map's two Aetherite nodes (the other sits by the Relic Site on the north rim). Every **3:00** its walls slam shut (10 s warning: sirens, flashing tiles): everything inside takes 2,000 damage, then the pit spits out loot (~150 scrap + $500). High-risk mid control.
- **Resources:** copper-rich, scrap heaps everywhere (Salvagers shine), little water (2 small pools), only 4 rubber trees (rubber is scarce).
- **Neutrals:** 2 Derricks, 1 Relic Site (north rim), 1 Derelict Core (south rim).
- **Role:** the 1v1/2v2 map and the first map to build (§26).

### 16.2 Glasswater Atoll — Small · 128×128 · 2–4 players
**Biome:** tropical islands, lagoons, coral. **Day/night:** yes.

```
~~~~~~~~~~~~~~~~~~~~~~~~
~~ TT..$  ~~~~~~  $..TT~
~ ....  ::::~~::::  ...~
~~ ..~~~~~ .$*. ~~~~.. ~
~~~~::::  o.$$.o  ::::~~
~ ....  ~~~~~~~~~~  ...~
~~ TT..$ :::~~::: $..TT~
~~~~~~~~~~~~~~~~~~~~~~~~
```

- **Signature — Tides:** every **3:00** the tide flips (30 s telegraphed transition). **Low tide** exposes sandbars (walkable, shallow-water speed). **High tide** floods them into deep water: only hover, air, Rimebound ice and Deepcore tunnels cross. Ground units caught on a flooding sandbar are pushed to the nearest land and take 20% max HP damage.
- **Resources:** rubber trees everywhere (latex-rich), sand plentiful, gold moderate (best on the central reef), unlimited water, low iron.
- **Neutrals:** 2 offshore Derricks (reachable at low tide, by hover or by air), 1 Relic Site (central reef), 1 Derelict Core.
- **Notes:** a showcase for Plunder hovercraft and Rimebound ice bridges.

### 16.3 Rustline Junction — Medium · 160×160 · 4–6 players
**Biome:** rust wasteland with an old rail network and mesas. **Weather:** dust haze (cosmetic). **Day/night:** no.

```
.....^^.....====....^^...
..$..^^..===....===..^^.$
.o..====.....o.....====..
..==...==..^^^^..==...==.
.=.......==^*$^==.......=
..==...==..^^^^..==...==.
.o..====.....o.....====..
$..^^..===....===..^^..$.
.....^^.....====....^^...
```

- **Signature — The Loot Train:** every **6:00** an armored neutral train (engine + 4 cars, 2,000 HP each, 2 neutral guns per car) runs the figure-8 loop over 90 s. Destroying a car drops a crate ($1,000 + materials). The train **crushes anything on the tracks** (horn and flashing crossings 10 s before). Vehicles cross tracks only at level crossings; infantry anywhere.
- **Resources:** iron and coal rich (old mines), gold under the mesas, little water (3 wells).
- **Neutrals:** 4 Derricks along the tracks, 2 Comms Towers (on mesas), 2 Relic Sites, 2 Derelict Cores.

### 16.4 Verdant Hollow — Medium · 176×176 · 4–6 players
**Biome:** jungle valley split by a river, ruined temple at the center. **Day/night:** yes (night jungle is scary).

```
TTTTTT..TTTT~~TTTT..TTTTT
TT..$..TTT...~~..TTT..$TT
TT.''''..TT..~~.TT..''''T
..TTTT....TT.==..TTT....T
TTT..$...^^*^^~~...$..TTT
..TTTT....TT.~~..TTT....T
TT.''''..TT..~~.TT..''''T
TT..$..TTT...~~..TTT..$TT
TTTTTT..TTTT~~TTTT..TTTTT
```

- **Signature — Wildfire:** forests burn. Fire weapons, firebombs and big explosions ignite forest; fire spreads to adjacent forest (15%/s), burns 20 s and leaves ash (open ground, vehicles can pass, line of sight opens). A rain shower every ~10 min puts fires out. You reshape the map by burning it.
- **Resources:** huge rubber groves, abundant water, moderate copper, gold hidden in clearings, low iron.
- **Neutrals:** 4 Derricks, 2 Comms Towers, 2 Relic Sites (temple + waterfall cave), 2 Derelict Cores.
- **Notes:** infantry map; tall-grass ambushes; Fog Disciples and the Brood love it; fire counters both.

### 16.5 Frostline Pass — Medium · 192×192 · 4–6 players
**Biome:** alpine ridges, snowfields, a frozen lake, hot springs. **Day/night:** yes.

```
^^^^^......^^^^^^......^^
^^..$...^^^^.....^^^..$.^
...^^^.....:::::....^^^..
.$..^^^..~~~~~~~~..^^^.$.
....^^..~~~~~*~~~~..^^...
.$..^^^..~~~~~~~~..^^^.$.
...^^^.....:::::....^^^..
^^..$...^^^^.....^^^..$.^
^^^^^......^^^^^^......^^
```
(`:` = avalanche slopes, central `~` = thin-ice lake)

- **Signature — Blizzards & Avalanches:** a **blizzard** every 7:00 for 60 s: vision −50% everywhere (min 3), aircraft −30% speed. **Avalanche slopes** (marked) trigger when heavy explosions or artillery hit them: a 6-tile-wide slide sweeps downhill (800 damage, buries units) and blocks the pass with snowdrift for 60 s. Weaponize the mountain.
- **Thin ice lake:** the shortcut across the middle cracks under Heavy units.
- **Resources:** **titanium-rich** mountains (early titanium), moderate coal, gold in the passes, water from hot springs and the lake.
- **Neutrals:** 4 Derricks, 2 Comms Towers (peaks), 2 Relic Sites, 2 Derelict Cores.

### 16.6 Cinder Basin — Large · 256×256 · 6–8 players
**Biome:** volcanic basin, black rock, lava rivers radiating from a central volcano. **Hot map.**

```
....v.....LL.....v.......
.$.....LL...LL......$....
...LLL.....^.....LLL.....
.v....LL..^^^..LL....v...
LLLL....L^^*^^L....LLLLL.
.v....LL..^^^..LL....v...
...LLL.....^.....LLL.....
.$.....LL...LL......$....
....v.....LL.....v.......
```

- **Signature — Eruptions:** every ~9:00 the volcano erupts. 60 s warning (channels glow), then **one lava spoke shifts** to one of its 2–3 pre-authored alternate paths: everything in the new channel is destroyed and the old channel cools into a new basalt path. Followed by 90 s of **ash fall**: solar −80%, vision −2.
- **Geothermal vents:** free 40 PU/s spots, heavily contested.
- **Resources:** very rich coal and iron, gold along the lava (risky), **scarce water** (few springs; Water Extractors needed), 4 Aetherite nodes on the crater rim.
- **Neutrals:** 6 Derricks, 3 Comms Towers, 3 Relic Sites, 3 Derelict Cores.

### 16.7 Dustsea Expanse — Large · 288×288 · 6–8 players
**Biome:** dunes, mesas, salt flats, oases, buried ruins. **Hot map. Day/night:** yes.

```
;;;;;;..^^^;;;;;;..~..;;;
;$;;;;..^^^;;;;;;;;;;;$;;
;;;~..;;;;;;=====;;;;;;;;
;;;;;;;;=====;;;;=====;;;
^^^;;;;;;;;;;*;;;;;;;;^^^
;;;=====;;;;;;;;;;=====;;
;;;;;;;;=====;;;;;;;~..;;
;$;;;;;;;;;^^^;;;;;;;;$;;
;;;..~..;;;^^^;;;;;;;;;;;
```
(`=` = dry riverbed highway, `~` = oases)

- **Signature — Sandstorm Fronts:** every 6:00 a 40-tile-wide sandstorm wall crosses the map edge-to-edge over 120 s. Inside: vision 2, solar 0, ground units −20% speed, aircraft −50% (Caravan Dune Skimmers ignore the slow).
- **Buried Ruins:** 8 dig sites. A commander or Engineer excavates for 20 s → loot (30% Relic, otherwise cash/materials) or a dormant neutral guardian wakes up.
- **Water is the war:** 5 oases are the only natural water. Water Extractors use +50% power on this map.
- **Resources:** unlimited sand, moderate copper, gold veins in the mesas, titanium in the salt flats, extra Derricks.
- **Neutrals:** 6 Derricks, 3 Comms Towers, 3 Relic Sites, 8 Buried Ruins, 3 Derelict Cores.

### 16.8 Shattered Metropolis — Large · 320×320 · 6–10 players
**Biome:** ruined megacity cut by canals. **Day/night:** yes (streetlights in team colors at night).

```
#=#=#=#=#=#=#=#=#=#=#=#=#
=.#.=.#.=~~~=.#.=.#.=.#.=
#=#=#=#=#~=~#=#=#=#=#=#=#
=.#.=.$.=~~~=.*.=.$.=.#.=
~~~=~~~~~~~~~~~~~~~=~~~~~
=.#.=.$.=.#.=~~~=.$.=.#.=
#=#=#=#=#=#=#~=~#=#=#=#=#
=.#.=.#.=.#.=~~~=.#.=.#.=
#=#=#=#=#=#=#=#=#=#=#=#=#
```

- **Signature — Urban warfare:**
  - **Garrisonable ruins:** infantry inside get +1 range and −50% damage; fire ×2 against them.
  - **Destructible bridges** (3,000 HP) over 3 canals; Engineers repair them in 10 s.
  - **The Subway:** 8 neutral stations on 4 lines. Anyone's units can enter and exit at a connected station (2 s + 1 s per 40 tiles). Public: enemies use it too, and exits are visible when used.
  - **Skyscraper husks** block line of sight.
  - **Bank Vaults** (4 neutral sites): crack one by Engineer capture or by dealing 3,000 damage → $3,000.
- **Resources:** scrap everywhere, salvage piles for copper, gold in parks and vaults, iron mainly via scrap recycling, water from the canals.
- **Neutrals:** 6 Derricks (fuel depots), 3 Comms Towers (rooftop antennas), 3 Relic Sites, 3 Derelict Cores, 4 Bank Vaults.

### 16.9 The Continent — XL · 512×512 · 8–12 players
**Biome:** a whole continent: **tundra (north), jungle (east), desert (south), swamp (west)**, central highlands. **Day/night:** yes.

```
^^^^^^^^^^^^^^^^^^^^^^^^^   N: tundra  (titanium, thin-ice lakes, blizzards)
^.$..~~..M...~~...$..M..^   E: jungle  (rubber, forests, wildfire + rain)
,,,,,......^^^^......TTTT   S: desert  (sand, oases, sandstorms)
,,~~,,.M..^^**^^..M..TT$T   W: swamp   (mud, water everywhere, fog banks)
,$,,,,....^^**^^.....T$TT   C: highlands + Ancient Spire, all Aetherite
,,~~,,.M..^^^^^^..M..TTTT
,,,,,.....;;;;;;......TTT
..M..$..;;;;$;;;;;..$..M.
;;;;;;;;;;;;;;;;;;;;;;;;;
```

- **Signature — Mag-Rail network:** 8 stations in a ring + 2 spokes to the center. Capture a station with an Engineer; a line works for you only while you hold **both ends**. Units entering an owned station arrive at another owned station on that line after 6 s + 1 s per 60 tiles. Lines can be cut by destroying rail pylons (Engineers repair).
- **Regional weather:** each biome runs its own event (blizzard N, wildfire + rain E, sandstorm S, fog banks W). Fog banks: vision −3 for 90 s.
- **The Ancient Spire** (center): capture with an Engineer (20 s channel, guarded by ~6,000 HP of neutral Sentinels). The owner's Locator pulses every 1:30, and they see Orbital Cache landing spots 30 s before everyone else.
- **Resources:** region-specific (titanium N, rubber E, sand/titanium S, water/coal W); **Aetherite only in the central highlands** (6 nodes).
- **Neutrals:** 10 Derricks, 6 Comms Towers, 5 Relic Sites, 5 Derelict Cores, 8 Mag-Rail stations.

### 16.10 Worldscar — XL · 768×768 · 8–12 players (custom up to 16, stretch goal)
**Biome:** a planet-scale impact crater: Outer Rim mountains → the **Shatterbelt** (meteor-strewn ring of the richest ore) → the scorched Basin → the Crater Lake with the **Fallen Star** island. **Day/night:** yes. **The marathon map.**

```
^^^^^^^^^^^^^^^^^^^^^^^^^
^^....*.....M.....*....^^
^..:::::::::::::::::::..^
^.::...........$.....::.^
^M::..$...~~~~~...$..::M^
^.::.....~~~*~~~.....::.^
^.::...$..~~~~~..$...::.^
^..:::::::::M::::::::::.^
^^^^^^^^^^^^^^^^^^^^^^^^^
```
(`:` = the Shatterbelt)

- **Signature 1 — Meteor showers:** every 5:00, 6–10 meteors hit random points (20 s warning marker visible to all): 1,500 damage radius 3, and each leaves a fresh rich ore deposit (20% chance of Aetherite).
- **Signature 2 — Jet-stream sky lanes:** 4 marked air corridors; aircraft and commanders inside them move +50%.
- **Signature 3 — Orbital Elevator ruins:** a Mag-Rail-style network of 12 stations on 3 rings (same rules as §16.9). Without it this map would be miserable.
- **The Fallen Star** (center island, reachable by hover/air/ice/tunnel or one long bridge): capturing it gives its owner a Relic every 5 min while held and +25% Aetherite extraction.
- **Resources:** the Shatterbelt is the richest zone in the game; titanium in the Outer Rim; gold in the Basin; water in the lake.
- **Neutrals:** 16 Derricks, 8 Comms Towers, 7 Relic Sites, 5 Derelict Cores, 12 stations, 8 Aetherite nodes (+ meteor deposits).

---

## 17. Controls: PC, iPad, phone

### 17.0 Input architecture
- Every device feeds an **adapter** (KeyboardMouse, TouchPhone, TouchTablet, Pencil, later Gamepad) that emits device-independent **intents**: `Select`, `BoxSelect`, `Command`, `PlacePlan`, `ConfirmPlans`, `Pan`, `Zoom`, `FlyVector`, `Ability`, etc. Gameplay code only sees intents.
- **Layouts** (auto-picked, switchable in Settings at any time):
  - **Phone layout** (Mindustry mobile scheme): touch-primary device with short side < 600 CSS px.
  - **Tablet layout** (C&C sidebar + touch gestures): touch-primary device with short side ≥ 600 CSS px.
  - **Desktop layout** (C&C sidebar + keyboard/mouse).
- Hybrid is normal: an iPad with a Magic Keyboard/trackpad gets desktop bindings *and* touch at the same time.
- All bindings are rebindable. Two desktop presets ship: **Commander** (default) and **Classic RTS**.
- Browser gotchas: in fullscreen on Chromium, use the Keyboard Lock API so Esc/F-keys reach the game; elsewhere `preventDefault()` on bound keys. Never bind anything to Ctrl+W/Ctrl+T/Ctrl+N (can't be blocked).

### 17.1 PC — "Commander" preset (default)

| Action | Input |
|---|---|
| Fly commander | **W A S D** (ignored while Ctrl or Alt is held, so Ctrl+A etc. don't fly) |
| Boost | Shift while flying (Shift alone stays a modifier for queueing/selection) |
| Signature ability / Flare | Q / E |
| Payload pick up / drop (T3) | T |
| Use relic 1 / 2 | Y / Shift+Y |
| Camera follow on/off | F |
| Snap camera to commander | Space |
| Jump to last alert / to Core | Backspace / Home |
| Pan camera (detaches follow) | Arrow keys, screen edge, middle-mouse drag |
| Zoom (integer pixel scales) | Mouse wheel |
| Tactical View | M |
| Grid & Build Area overlay | O |
| Select / box select | LMB / LMB drag |
| Add/remove from selection | Shift+LMB |
| Select all of that type on screen | Double-click or Ctrl+LMB |
| Select commander | ` (backtick) |
| Select all combat units | Ctrl+A |
| Select idle builders | N |
| Control groups | 1–0 recall · Ctrl+# assign · Shift+# add · double-tap # to center |
| Smart command (move/attack/capture/repair/harvest/enter) | RMB |
| Attack-move | Ctrl+RMB on ground |
| Force-fire | Ctrl+RMB on an ally/structure · Ctrl+Alt+RMB on ground |
| Force-move | Alt+RMB |
| Queue waypoints/orders | Shift+RMB |
| Stop / Hold / Guard / Patrol | V / H / G / P (then RMB) |
| Selected units' abilities 1–3 | Z / X / C |
| Sidebar tabs | F1 Command · F2 Industry · F3 Power · F4 Defense · F5 Infantry · F6 Vehicles · F7 Air · F8 Special |
| Quick build | B, then the letter shown on the cameo |
| Rotate placement | R |
| Keep placing after one | Hold Shift |
| Line placement (walls, nodes, drills) | LMB drag while placing |
| Cancel placement | RMB or Esc |
| Repair mode / Sell mode | J / K |
| Ping (teams) | Alt+LMB |
| Chat: team / all | Enter / Shift+Enter |
| Scoreboard | Hold Tab |
| Menu | Esc (when nothing to cancel) / F10 |

When nothing is selected, **RMB on an enemy** sets the commander's priority target and **RMB on ore** makes it mine.

### 17.2 PC — "Classic RTS" preset
For players who'd rather not pilot. The commander becomes a normal selectable unit (` to select, RMB to move) with Assist mode always on. Changes from the Commander preset:

| Action | Input |
|---|---|
| Pan camera | Arrow keys / edge / middle drag (optional: WASD) |
| Attack-move | A, then LMB (or Ctrl+RMB) |
| Stop | S |
| Build hotkeys | While a sidebar tab is open, the cameo letters work directly (no B needed) |

### 17.3 iPad — tablet layout (C&C look, touch-first)

| Gesture | Action |
|---|---|
| Tap unit/structure | Select |
| Tap ground / enemy with a selection | Smart command (move / attack / capture…) |
| Tap empty ground with nothing selected | Deselect |
| One-finger drag on the map | Pan camera |
| Long-press (0.35 s) + drag | Box select |
| **Apple Pencil drag** | Box select (finger pans, Pencil selects) |
| **Apple Pencil hover** | Tooltips, placement ghost, weapon range rings |
| Pinch | Zoom (snaps to integer scales; pinch out past the smallest → Tactical View) |
| Two-finger tap | Cancel / deselect |
| Double-tap a unit | Select all of that type on screen |
| Long-press a unit | Info card |

- **Commander flight:** default **Follow Camera** (Mindustry style: the ship flies toward the camera center; a lock button parks it). Option: floating virtual joystick on the left thumb.
- **Control-group strip** (1–9) above the selection panel: tap = select, long-press = assign, double-tap = center.
- **Command card buttons:** A-Move, Force Fire, Queue (toggle), Stop, Hold, Guard, Patrol, unit abilities.
- **Sidebar cameos:** tap = queue a unit / pick a structure; long-press = info; **drag a cameo onto the map to place a structure** (the ghost floats above the finger so it isn't hidden). Or tap a structure cameo, tap the map to drop ghosts, then ✓ to confirm (Mindustry-style). Line-drag for walls and nodes. Rotate button.
- **Keyboard/trackpad attached:** desktop bindings work immediately, touch keeps working.

### 17.4 Phone — Mindustry mobile scheme
Replicates how Mindustry's mobile input works (camera-follow ship, plan-then-confirm building, separate command mode), adapted to this game.

**Camera & commander**
- One-finger drag **pans the camera; the commander flies toward the camera center** (it follows the camera rather than being steered). Pinch zooms. A lock button stops the ship from following.
- **Tap an enemy** → the commander targets it. **Auto-target** (setting, default on) picks the nearest enemy when idle.
- **Long-press empty ground** (no mode active) → manual fire toward your finger while held.
- **Tap an ore tile** (or double-tap, per setting) → the commander mines it.
- Assist mode is always on: the commander builds plans in range automatically.

**Building** (bottom-right build panel: category column on the far right, item grid beside it)
1. Tap a category, tap an item.
2. **Tap the map to add plans** (ghosts). Tap a plan again to remove it.
3. **Press and drag** a plan to shift all pending plans together.
4. **Long-press then drag** (≥ 3 tiles) to lay a line of plans (walls, nodes, drills along ore).
5. **Rotate** button; **diagonal** toggle for lines.
6. **✓ Confirm** commits all pending plans. **✗ Cancel** clears them. **⏸** pauses building.

**Deconstruct:** hammer button → tap structures (or long-press + drag a rectangle) → ✓. On command structures the hammer is the C&C *Sell* (refund rules apply).

**Command mode** (units button toggles it): tap a unit to select; long-press + drag for a rectangle; tap ground to move; tap an enemy to attack; Queue toggle for waypoints; **Select All Army** button; A-Move toggle. Toggle off to go back to panning.

**Troops:** unit categories live in the same build panel (Infantry · Vehicles · Air · Guardians · Drones). Tap an icon = queue 1, long-press = queue 5; a clock-wipe ring shows progress. Long-press a factory, then tap the map, to set its rally point.

**Other:** commander Q/E buttons sit above Cancel; a compact command card appears when units are selected; Relic button (top center); minimap top-right (tap = full map; tap on the full map to jump; long-press = ping); quick-chat wheel ("Attack here", "Defend", "Need help", "Enemy spotted", "GG"); **left-handed mode** mirrors everything. Haptics on Android (`navigator.vibrate`); iOS Safari has no vibration API.

### 17.5 Settings that matter for controls
Rebinding, hold-vs-toggle for modifiers, edge-pan speed, drag/long-press thresholds, auto-target on/off, double-tap-to-mine, joystick vs follow-camera, left-handed mode, confirm-before-sell, "smart cast" for abilities (cast on press vs cast on release), camera follow default.

---

## 18. UI / HUD

### 18.1 Principles
- All HUD is **pixel art at an integer scale**: `hudScale = max(1, floor(min(screenW / 640, screenH / 360)))` (1080p → 3, 1440p → 4, 4K → 6, iPad Pro → 4, big phones → 3). A Settings slider can go one step smaller or bigger.
- **World zoom is separate:** world scale `s` is an integer 1–6 (more tiles visible at lower `s`). Below `s = 1` you get the Tactical View (§18.6).
- In-match HUD is drawn in the game canvas (pixel-perfect). Out-of-match menus (lobby, settings, profile) are DOM/React styled with the same pixel font and 9-slice panels.

### 18.2 Desktop & iPad layout (C&C style)

```
┌─────────────────────────────────────────────────────────────┬──────────────────────┐
│ 07:42  WEAPONS FREE  ⦿ 7 ALIVE  LOC 1:12  CACHE in 0:45      │ ┌──────────────────┐ │
│ [☢ PLUNDER 5:12] [☢ CIPHER 2:03]        superweapon timers   │ │  RADAR / MINIMAP │ │
│                                         ┌──────────────────┐ │ │  (static if no   │ │
│                                         │ KILL FEED        │ │ │  Comms Array or  │ │
│                                         │ A ▸ B's Locator  │ │ │  low power)      │ │
│                                         └──────────────────┘ │ └──────────────────┘ │
│                                                              │  $ 004,350   +42/s   │
│                       GAME VIEW                              │  Cu 812 Fe 240 ▸more │
│                                                              │▮[REPAIR][SELL][GRID] │
│                                                              │▮[CMD][IND][PWR][DEF] │
│                                                              │▮[INF][VEH][AIR][SPC] │
│                                                              │▮ ┌──────┐ ┌──────┐   │
│ ┌──────────────────────────────┐                             │▮ │cameo │ │cameo │   │
│ │ SELECTION PANEL / CMD CARD   │  [1][2][3]…[9] groups       │▮ └──────┘ └──────┘   │
│ │ portrait · HP · vet · stance │                             │▮ ┌──────┐ ┌──────┐   │
│ │ [Z][X][C] [V][H][G][P]       │  [Q][E] commander  [relics] │▮ │ 54%  │ │ ×3   │   │
│ └──────────────────────────────┘                             │▮ └──────┘ └──────┘ ▲▼│
└──────────────────────────────────────────────────────────────┴──────────────────────┘
 ▮ = vertical power bar (generation vs demand marker; flashes red on low power)
```

### 18.3 Sidebar details
- **Width:** 128 native px (~20% of a 640-wide HUD). Cameos are 56×40 px, 2 columns, scroll arrows (▲▼) or wheel/drag.
- **Radar:** needs a powered **Comms Array**; boot-up animation when built; **static noise** when the Grid is underpowered or the Array is destroyed (C&C homage). Shows fog, ghosts, pings, caches, Battle Smoke, territory tint, veil edges you've seen.
- **Credits counter** ticks digit by digit with a soft click; income rate (+$/s) beside it. Materials strip shows the 4 most-used materials, ▸more expands the full list with rates (+/−/s).
- **Power bar** (left edge): segmented vertical bar; generation level + a demand marker; yellow at 75–99% satisfaction, flashing red under 75%.
- **Buttons:** Repair mode, Sell mode, Grid/Build Area overlay.
- **Tabs:** CMD (command structures), IND (extractors, crafters, storage, logistics), PWR, DEF (walls, turrets, Guardians), INF, VEH, AIR, SPC (superweapon, relaunch, faction specials).
- **Cameo states:** available; **producing** (clock-wipe overlay + %); **queued ×N** badge; **placing** (highlighted while a structure ghost follows the cursor); **disabled** (dithered grey + tooltip reason: "Requires Tech Lab", "Needs 40 steel", "Available at 5:00"); **hotkey letter** in the corner. Structures don't have a C&C-style "READY" state: you place a plan and builders construct it on site (§7.4).
- **Placement:** choose a structure → ghost follows the cursor with the C&C footprint grid (white/red/yellow, §9.1) → click to place a plan (Shift to keep placing). Builders then build it.

### 18.4 Phone layout (Mindustry style)

```
┌─────────────────────────────────────────────────────────────────┐
│ [MENU] 07:42  7 ALIVE  GRACE 3:12  LOC 1:12  [RELIC]  ┌────────┐│
│                                                       │MINIMAP ││
│                                                       └────────┘│
│                          GAME VIEW                              │
│                                                                 │
│ [Q] [E]                              ┌──────────────────┬────┐  │
│ [BREAK] [ROTATE] [DIAG]              │ item grid 4×3    │ C  │  │
│ [X] [PAUSE] [UNITS] [OK]             │ (scrolls)        │ A  │  │
│                                      │ selected: info   │ T  │  │
│ $4,350 +42/s  PWR ▮▮▮▮▯              │ [cost] [hotkey]  │ S  │  │
│                                      └──────────────────┴────┘  │
└─────────────────────────────────────────────────────────────────┘
 BREAK = deconstruct/sell (hammer) · ROTATE · DIAG = diagonal lines · X = cancel plans
 PAUSE = pause building · UNITS = command mode · OK = confirm plans · CATS = category column
```
In the real UI these are pixel icons (hammer, arrows, check, cross), in the same spots Mindustry players expect.

### 18.5 Top bar & alerts
- Match clock, **phase label** (`GRACE 3:12` → `WEAPONS FREE` → `EXPOSURE in 12:00` when enabled), players/teams alive, **Locator countdown**, cache countdown.
- **Superweapon timers** row (C&C style): one per built superweapon in the match, showing faction emblem + time to ready.
- **Kill feed** (§13.10) and big center banners for: Weapons Free, eliminations, Most Wanted, superweapon launches, your placement.
- **Alerts** (with Backspace / tap-to-jump): base under attack, structure lost, Harvester under attack, Grid cut ("Outpost isolated"), Core Tower lost / territory Severed, Locator sweep detected, low power, cache incoming, Exposure in 60 s (when enabled).

### 18.6 Tactical View (strategic zoom)
Pixel art can't be zoomed out smoothly, so the far zoom switches to a **clean strategic map** (Supreme Commander style):
- Terrain as flat palette colors, 1 tile = 2–4 screen px.
- Units as team-colored blips by class (infantry dot, vehicle square, aircraft triangle, commander diamond), structures as team-colored outlines, plus pings, caches, smoke, territory tint, veils.
- **Fully playable:** box-select and command in Tactical View. Essential on XL maps.
- Also used for the drop phase's Orbital View (§4.1) and the spectator overview.

### 18.7 Selection panel & command card
Portrait cameo, HP bar, veterancy, status icons, stance buttons, abilities with cooldown wipes, cargo/payload slots, and for groups a grid of mini-icons (click to narrow selection). Structures show their production queue, toggles (coolant, crafter on/off, priority, Water Boost), Grid status and upgrade buttons.

### 18.8 Menus (outside matches)
- **Main menu:** Play (Quick Play · Browse Lobbies · Create Lobby · Join by Code) · Skirmish · Tutorial · Profile · Settings. A "**Rejoin match**" banner appears when a reconnect token is valid (§22.4).
- **Lobby browser:** name, mode, map thumbnail, players x/y, ping, password lock, in-progress flag.
- **Lobby room:** slot list (name, faction picker with emblem and one-line trait, color, team, ready), map preview with player count, settings panel (host edits, others view), chat, host tools (kick, add bot, lock slot, transfer host), big READY button, countdown when all ready.
- **Faction picker:** emblem, palette strip, headline trait, difficulty stars, a 3-line "how it plays", plus the full roster on demand.
- **Post-match:** §3.3.

### 18.9 Accessibility
Colorblind team palettes plus **pattern markers** (stripes/chevrons on structure roofs, unit pennant shapes) so color is never the only signal; UI scale step; subtitles for VOX; reduce screen shake; reduce flashing (lightning, explosions); hold-to-toggle options; left-handed phone layout; full rebinding.

---

## 19. Art direction: true pixel art rules

### 19.1 The rules (enforce in code review and with lint scripts)
1. **Native tile = 16×16 px.** All art is authored at native resolution.
2. **Integer scaling only**, nearest-neighbor everywhere: CSS `image-rendering: pixelated`, renderer `antialias: false`, textures `scaleMode: nearest`, `roundPixels: true`.
3. **Render the world into a native-resolution render target, then upscale by an integer.** Sprite positions are rounded to whole native pixels at render time (the sim keeps fixed-point precision).
4. **No sprite rotation.** Infantry have 8 pre-drawn directions; vehicles, turrets, aircraft and commanders 16 (draw 9, mirror 7 when symmetric). Projectiles use pre-baked 16-direction frames or 1–3 px shapes.
5. **No fractional scaling, ever.** Effects that "grow" (drop pod, shockwave) use pre-drawn frames or integer steps.
6. **Fixed master palette** of 48–64 colors (start from an existing Lospec palette such as Resurrect 64, then tune). Every pixel must be on-palette.
7. **Team colors by palette swap:** sprites use a reserved 4-color "team ramp" (placeholder magenta shades) that a shader swaps for the player's ramp.
8. **No alpha gradients.** Transparency = ordered dithering (4×4 Bayer). Shadows = dithered darkening. Fog = palette LUT darkening + dithered edges.
9. **No blur glows.** Light = hand-drawn pixel halos and palette-indexed light masks (night, muzzle flashes).
10. **Animation at 8–12 fps** (frame-based), independent of the 60 fps render loop. Screen shake moves in whole pixels.
11. **UI uses bitmap pixel fonts** (5×7 body, 7×9 headers), 9-slice pixel panels and 1-px outlines. No smooth vector text inside the match.
12. **Particles are 1×1 or 2×2 px palette squares**; explosions are pre-drawn sheets.

### 19.2 Sprite size guide

| Asset | Canvas | Frames |
|---|---|---|
| Terrain tile | 16×16 | Autotile sets (47-tile blob or 16-tile Wang) for cliffs, water, sand, snow, creep, ice, lava |
| Infantry | 12×12 (body ~6×9) | 8 dirs × idle 2, walk 4, shoot 2, die 4 |
| Light vehicle | 16×16 | 16 dirs × move 2, separate turret layer |
| Main vehicle / artillery | 20×20 | 16 dirs, turret layer |
| Aircraft | 20×20 | 16 dirs + ground shadow sprite (offset by altitude) |
| T3 units | 32×32 | 8–16 dirs |
| Commander | 16 / 20 / 24 px by tier | 16 dirs + thruster frames |
| Structures | footprint × 16 (+ up to 8 px top overhang) | idle 2–4 frames, damaged variant, team-color lights, 3 construction stages |
| Cameos | 56×40 | 1 per buildable |
| Icons | 8×8 / 12×12 / 16×16 | |

### 19.3 Readability
- Every unit must read at world scale 1: the team ramp covers ≥ 15% of a unit's pixels; silhouettes per class are distinct (infantry upright, vehicles boxy, aircraft winged, beasts organic).
- Health bars only when selected, hovered or damaged (1-px pixel bars).
- Faction silhouette language (§15 headers) keeps 10 factions distinguishable at a glance.

### 19.4 Effects
- **Palette cycling** (classic technique) for water shimmer, lava flow, power-link flow pixels, radar static noise.
- Decals: scorch marks, craters, tread tracks (fade by dithering out over 30 s).
- Weather: snow/sand/ash as 1-px particles in screen space; blizzards/sandstorms add a dithered tint layer.

### 19.5 Asset pipeline
- Author in **Aseprite** (or the free LibreSprite fork) → export sheets + JSON → atlas packer → `assets/atlases/*.png|json` (prefer 2048², max 4096² for older iPads).
- **Lint script** (CI): every pixel on-palette, canvas sizes match the guide, direction/frame counts complete, team ramp present.
- **If you use AI-generated art:** downscale to native size with nearest-neighbor, quantize to the master palette, then hand-fix. The linter rejects anything off-palette, which keeps "fake pixel art" out.

### 19.6 Placeholder art generator (so gameplay never waits on art)
A script generates palette-correct placeholder sprites from the data files: infantry = tiny 3×5 figures, vehicles = rectangles with a turret line, aircraft = chevrons, structures = footprint boxes with the faction accent color and a letter, all in 8/16 directions. Milestones M0–M3 run entirely on these.

---

## 20. Audio

- **Music:** chiptune meets modern production (FL Studio with chiptune synth plugins works well). **Dynamic layers:** Orbital View/drop theme → Grace (calm build-up) → Weapons Free (drums enter) → combat layers that rise with nearby fighting → a showdown theme when 3 or fewer players remain. Ten short faction leitmotifs used in victory stingers and the faction picker.
- **SFX:** crunchy 8/16-bit style (prototype in jsfxr/sfxr, refine later). Categories: weapons, explosions, construction (build-beam hum, completion clunk), UI (C&C-style sidebar clicks, credit ticks), ambience per biome.
- **Spatial:** stereo pan by screen position, distance attenuation, **audio fog**: events in fog are muffled (low-pass), big explosions within 60 tiles arrive as distant rumbles.
- **VOX announcer:** one neutral voice at launch (TTS placeholder, record later). Later, faction VOX packs (Plunder gruff pirate, Cipher glitchy synthetic, Brood chittering hive voice…). Line list: Appendix A.
- **Tech:** Web Audio; unlock on first touch/click (iOS requirement); max 32 voices with priority (your events > visible > fogged); volume sliders (master/music/SFX/VOX), mono option.

---

## 21. Technical architecture

### 21.1 Stack

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript** (strict) everywhere | One simulation codebase shared by server, client prediction, replays and bots |
| Monorepo | pnpm workspaces | `apps/client`, `apps/server`, `packages/shared`, `tools/*` |
| Client build | Vite | Fast dev server, easy PWA |
| Renderer | **PixiJS** (WebGL2; WebGPU optional) | Fast sprite batching, render textures, nearest-neighbor control |
| Menus | React (lobby, settings, profile, post-match) | Familiar, quick to build; in-match HUD stays in the canvas |
| Server | Node.js LTS + Express (HTTP) + `ws` (WebSocket) | Simple, proven on Railway |
| Match isolation | `worker_threads`, one worker per match | CPU isolation, a crashing match can't take down others |
| Database | Postgres (Railway) + Drizzle ORM | Profiles, match history, stats |
| Cache/state | Redis (Railway) | Lobby registry, match snapshots, leases, rate limits |
| Geometry | `delaunator` | Fog Disciples' Fog Net triangulation |
| Maps | Tiled → `MapDef` converter | Free editor, JSON output |
| Tests | Vitest, Playwright, headless bot clients | §25 |
| Deploy | Railway, multi-stage Dockerfile | §22.5 |

Why not an off-the-shelf multiplayer framework's automatic state sync: we need **deterministic fixed-point simulation** (replays, crash recovery) and **fog-filtered, delta-compressed binary snapshots** per client. A custom protocol over `ws` is simpler than bending a generic sync layer to both.

### 21.2 Repository layout

```
fallpoint/
├─ apps/
│  ├─ client/
│  │  └─ src/
│  │     ├─ render/      # world renderer, tile chunks, fog shader, effects, tactical view
│  │     ├─ hud/         # pixel HUD: C&C sidebar, phone build panel, selection, minimap
│  │     ├─ input/       # device adapters → intents (kbm, touch-phone, touch-tablet, pencil)
│  │     ├─ net/         # socket, codec, interpolation, commander prediction, reconnect
│  │     ├─ menus/       # React: main menu, lobby browser/room, settings, post-match
│  │     └─ audio/
│  └─ server/
│     └─ src/
│        ├─ gateway/     # Express, WS upgrade, sessions/tokens, rate limits, /healthz
│        ├─ lobby/       # lobbies, codes, quick play
│        ├─ match/       # worker entry, tick loop, interest management, snapshotter
│        ├─ persist/     # Postgres + Redis adapters, snapshots, leases
│        └─ bots/        # server-side AI players
├─ packages/
│  └─ shared/
│     └─ src/
│        ├─ sim/         # deterministic simulation (ECS-lite systems)
│        ├─ data/        # factions, units, structures, maps, balance constants
│        ├─ net/         # protocol schema + binary codec
│        ├─ math/        # fixed-point, trig tables, isqrt, PRNG
│        └─ mapgen/      # MapDef + seed → tiles, validators
├─ tools/
│  ├─ tiled-import/      # Tiled JSON → MapDef
│  ├─ sprite-lint/       # palette/size/frame/direction checks
│  ├─ placeholder-art/   # generates placeholder sprites from data
│  └─ balance-lab/       # headless bot-vs-bot batch sims
├─ assets/               # sprites, tiles, ui, audio, fonts, palettes
├─ docs/                 # PLAN.md, DECISIONS.md, PROTOCOL.md
├─ Dockerfile
├─ railway.json
└─ pnpm-workspace.yaml
```

### 21.3 Deterministic simulation
- **Fixed-point:** 1 px = 256 sub-units, 1 tile = 4,096. All positions/velocities are integers (`int32` covers 768 tiles easily). Angles are 0–1023 with sin/cos lookup tables. Integer `isqrt`, table-based `atan2`.
- **Lint rule:** no `Math.random`, no float trig, no `Date.now()` inside `packages/shared/src/sim`.
- **Seeded PRNG** (e.g., PCG32 in 32-bit int math), one stream per subsystem so adding a feature doesn't reshuffle others.
- **Deterministic iteration:** entities processed in id order; arrays/Maps only, never rely on object key order.
- **ECS-lite:** hot data in typed arrays (struct-of-arrays): position, velocity, hp, owner, type, state flags. **System order per tick:**
  1. Apply validated commands
  2. Production & construction
  3. Economy: extraction, crafting, Grid flows, power/satisfaction
  4. Unit behaviors: targeting, stances, abilities
  5. Path requests (time-sliced)
  6. Movement & collision
  7. Combat: weapons, projectiles, damage, statuses
  8. Deaths, bounties, wrecks, veterancy
  9. BR systems: caches, vaults, Most Wanted, Exposure, map events, timers
  10. Vision (every 2nd tick)
  11. Snapshot building (server only)
- **Checksum** of key state every 100 ticks (determinism tests, replay verification, desync dumps).
- **Payoffs:** replays = seed + settings + command log; crash/redeploy recovery = last snapshot + commands since; the same code powers client prediction, offline skirmish and the balance lab.

### 21.4 Server tick budget
- 20 Hz (50 ms). Target for a **12-player XL match: ≤ 25 ms per tick on one vCPU** (p95): movement/collision 6 · combat 4 · pathfinding 4 (time-sliced) · economy 1 · vision 4 (every other tick) · snapshots 5 · other 1.
- Overrun policy: log it, increase path time-slicing, drop distant clients to 5 Hz snapshots. Never slow the simulation clock.

### 21.5 Interest management (fog-aware networking)
- Per player (or team) every 2 ticks: **visible set** = own entities + entities on tiles that team currently sees. Diff against what that client already has → `enter` / `update` / `leave`.
- `update` sends only changed fields (bitmask: position, hp, facing, anim state, target, flags).
- **Structures:** once seen, the client keeps a **ghost**; the server only sends updates while visible. For Fog Disciples (and the Great Shroud), the server sends `forget` instead, deleting the ghost.
- **Fog deltas:** tiles whose visibility state changed for that player (RLE-compressed bit deltas). Explored only grows (except Disciple shroud and Great Shroud).
- **Events** (sounds/effects) are filtered by vision and hearing range; fogged events become `muffled` events with coarse positions (rounded to 8 tiles).
- **Never sent:** enemy cash/materials, queues, plans out of vision, other players' Locator results, hidden units.

### 21.6 Pathfinding, vision, economy internals
**Pathfinding**
- One nav grid per movement class (Foot, Wheeled, Tracked, Hover, Burrowed; Air doesn't path).
- **HPA\***: 16×16-tile clusters with entrance nodes; only affected clusters rebuild when structures/terrain change (craters, ice, burned forest, fissures).
- **Flow fields** for group orders to a shared target (one field serves 100 tanks), LRU-cached per (target cluster, movement class).
- Local steering: separation + simple velocity obstacles; infantry sub-cell slots (5 per tile); vehicles reserve their next tile (C&C-style) to reduce jams; stuck detection → repath.
- Path requests are queued and time-sliced (≈ 4 ms/tick budget); units play an "acknowledged" animation while waiting.
- Connected-component ids per movement class make "unreachable" checks instant (e.g., an island at high tide → path to the closest reachable point).

**Vision**
- Per team: `visCount: Uint16Array(w*h)` (how many sources see each tile) and an `explored` bitset.
- A source updates only when it changes tile or radius: subtract its old footprint, add the new one.
- Line of sight: recursive shadowcasting with elevation and blockers; footprints cached per (tile, radius) and invalidated by a terrain version counter.
- **Disciple shroud mask:** per Disciple player, a bitset rebuilt only when anchors change: Delaunator triangulation → keep edges ≤ Link Range → rasterize auras + capsules (bridges) + filled triangles. For enemies, tiles in the mask are visible only from sources inside the mask, capped at 3 tiles.
- Grace Veils are a hard mask during grace.

**Economy**
- Grids via union-find over structures (adjacency + node links), updated incrementally on add/remove.
- Per Grid each tick: power balance → satisfaction → production/crafting rates; extraction goes to the Bank (Main Grid) or local Depots.
- Quantities in integer milli-units (1/1000 item, 1/1000 PU) so the economy stays deterministic.

**Build Area**
- Per player, a link graph of Core Towers. Linked set = flood fill from the Core over towers whose centers fall inside an already-linked circle, plus faction sources (Disciple shroud, Brood creep, Starfall Orbital Claims while the Uplink stands, Deepcore tunnels, Cipher hijacks).
- A per-player `buildable` bitset (union of linked circles + sources), rebuilt only when a tower is added, destroyed or captured, a faction source changes, or the Core moves or upgrades. Placement validation and Severed flags read from it.
- The owner receives it as tile deltas (like fog); enemies only learn it through towers they've seen (territory tint).

### 21.7 Client rendering pipeline
1. **Tile layer:** chunked render textures (32×32 tiles = 512×512 px), built on demand, LRU cache (~64 chunks), invalidated on terrain change.
2. Decals (scorch, craters, tracks).
3. Ground units and structures (y-sorted), dithered shadows.
4. Aircraft and commanders (with offset shadows).
5. Effects: projectiles, particles, explosions.
6. **Fog layer:** a 1-texel-per-tile state texture; the shader dithers tile edges with a Bayer matrix and applies palette-LUT darkening (fog) or black (shroud).
7. Overlays: selection, ranges, plans, Grid links, pings, territory tint.
8. Native-resolution target → **integer upscale** to the screen.
9. HUD drawn at `hudScale` on top.

- **Interpolation:** entities render 100–150 ms behind the newest snapshot (adaptive to jitter), interpolated in fixed-point and rounded to whole pixels.
- **Commander prediction:** your own ship is simulated locally with the shared movement code; on each snapshot, rewind to the server state and replay unacknowledged inputs; corrections are smoothed over 100 ms (in whole pixels).
- **Instant feedback:** move markers and unit acknowledgments play locally before the server confirms.
- **Mobile:** 60 fps target; 30 fps battery saver; particle caps; atlases ≤ 4096² (prefer 2048²).

### 21.8 Performance targets (test devices)

| Device | Target |
|---|---|
| iPhone 17 Pro Max (Safari, iOS 26) | 60 fps with 300 visible units |
| iPad Pro 13" M5 (Safari, Pencil, Magic Keyboard) | 60 fps (120 Hz optional) with 500 visible units |
| Desktop, RTX 3070 Ti (Chrome/Opera) | 120+ fps |
| Windows on ARM laptop, Snapdragon X Elite (Chromium) | 60 fps |
| Mid-range Android (~2020) | 30 fps, reduced effects |
| Server, 12-player XL | ≤ 25 ms/tick p95 on one vCPU |

---

## 22. Networking, lobbies, reconnection & Railway

### 22.1 Topology
- **MVP (one Railway service):** Express serves the built client + HTTP API; the same process accepts WebSockets; each match runs in its own worker thread. Plus Railway **Postgres** and **Redis**.
- **Scale-out:** a `lobby` service + N `game-k` services, **each with exactly 1 replica and its own public domain**. The lobby picks the least-loaded game service (heartbeats in Redis) and hands clients `wss://game-k.<domain>/match/<id>`.
- **Why:** Railway's load balancer spreads traffic randomly across replicas and doesn't support sticky sessions, so a WebSocket match must never sit behind multiple replicas of one service.

### 22.2 Protocol
- One WebSocket per client, **binary frames**. Custom codec in `packages/shared/src/net` (DataView, varints, quantized values). JSON only for lobby/chat/rare messages. Versioned.
- **Handshake:** `HELLO {protocolVersion, buildHash, device, sessionToken?}` → `WELCOME` or `VERSION_MISMATCH` (client prompts a reload).
- **Heartbeat:** server pings every 2 s; no pong within 6 s = disconnected. RTT feeds the ping display and interpolation delay.
- **Commands** carry `seq` + `clientTick`, apply on the next server tick, and are acked in snapshots. No rollback for RTS orders; only the commander is predicted.
- **Validation:** ownership, cost, tech, placement legality, cooldowns, and target visibility (you can't target what you can't see, except ground).
- **Rate limits:** commands ≤ 30/s per client (burst 60), chat 1/s. Repeated invalid commands → warning → kick.

| Client → Server | Server → Client |
|---|---|
| `HELLO`, `PONG`, `ACK` | `WELCOME`, `VERSION_MISMATCH`, `PING` |
| `LOBBY_CREATE/JOIN/LEAVE/SLOT/READY/HOST_ACTION/CHAT` | `LOBBY_STATE`, `LOBBY_CHAT` |
| `DROP_PICK`, `DROP_LOCK` | `MATCH_INIT` (map id, seed, settings, public player list), `DROP_PHASE`, `DROP_RESULT` |
| `CMD` (unit orders, batched) | `FULL_SYNC` |
| `CMDR_INPUT` (fly vector, boost, aim/priority target, mine tile) | `SNAPSHOT` (delta: entities, fog, your private state) |
| `PLAN_ADD` (batch), `PLAN_REMOVE`, `PLAN_SHIFT`, `DECONSTRUCT`, `SELL` | `EVENTS` (VOX, sounds, effects, kill feed, alerts) |
| `STRUCT_CONFIG` (toggles, priorities, links) | `LOCATOR_PULSE` (your pings only) |
| `PRODUCE`, `PRODUCE_CANCEL`, `SET_RALLY`, `SET_PRIMARY`, `UPGRADE` | `CACHE_ANNOUNCE`, `EXPOSURE` |
| `SUPERWEAPON_FIRE`, `RELIC_USE`, `RELAUNCH`, `EXCHANGE_TRADE` | `ELIMINATED`, `MATCH_END` |
| `PING_MARK`, `CHAT`, `REJOIN`, `HANDOFF_CLAIM` | `CHAT`, `SERVER_MOVING` |

### 22.3 Lobbies
- **Create** → lobby id + a **6-character code** (alphabet without 0/O/1/I/L) + share link `/join/ABC123`.
- Lobby room features: §18.8. Host migration if the host leaves before start.
- Lobby state lives in the owning instance's memory and is mirrored to Redis, so the browser works across services and survives restarts.
- **Ready check:** all humans ready → 5 s countdown. Host can force-start after 30 s if ≥ 2 players are ready.
- **Quick Play:** a queue per mode that fills a lobby to the target size within 60 s, then fills with bots (if allowed) or starts smaller.
- No joining matches in progress (it's a BR); spectators can, if the lobby allows.

### 22.4 Reconnection
**Token:** when a match starts, each player gets a `reconnectToken` (128-bit random, stored hashed server-side) bound to (match, player). The client stores `{matchId, playerId, token, serverUrl, savedAt}` in localStorage.

**While a player is disconnected**
1. Everyone sees a **LINK LOST** icon next to them.
2. Their simulation keeps running: production queues continue; units finish their orders, then Guard; the commander goes on **Autopilot** (returns home, hovers, defends, Assist-builds).
3. After the Caretaker delay (default 3 min) a defensive **Caretaker AI** runs repairs, turrets and Guardian maintenance (no attacks, no spending beyond that).
4. FFA: after the Abandon delay (default 10 min) the player is **Abandoned**: production stops, the core stays killable and they still count as alive until it dies.
5. Teams: after 60 s teammates can take control of the base.

**Client side**
- Auto-reconnect with backoff (0.5 s, 1 s, 2 s, 4 s, then every 5 s) behind a "Reconnecting…" overlay.
- `REJOIN {token}` → `FULL_SYNC`: map id + seed, explored bitset (RLE), visible entities, your full private state (cash, materials, queues, plans, **control groups** (stored server-side), camera position, timers, last 50 chat lines, active alerts) → back to deltas. **Target: in control again in < 3 s.**
- **Closed the tab?** Reopening the site shows a **Rejoin match** banner; it auto-rejoins if the disconnect was < 10 min ago.
- **Switch devices:** Menu → *Continue on another device* shows a 6-character **handoff code** (valid 2 min) + QR. Entering it elsewhere claims the seat and kicks the old device. Start on the iPad, finish on the PC.

**Server side:** a match snapshot every 15 s to Redis, plus the command log since that snapshot, so a crashed or redeployed instance can restore the match (§22.5).

### 22.5 Railway deployment
**Build:** multi-stage Dockerfile: (1) pnpm install, (2) build `shared`, client (Vite) and server, (3) slim Node LTS runtime with the server bundle + client `dist` served as static files.

**Environment:** `PORT` (set by Railway), `DATABASE_URL`, `REDIS_URL`, `PUBLIC_URL`, `NODE_ENV`, `ADMIN_TOKEN`, `MATCH_SNAPSHOT_INTERVAL_S=15`, `MAX_MATCHES_PER_INSTANCE`.

**Health check:** `/healthz` returns 200 only once the instance is ready (including restoring any migrating matches).

**Graceful redeploys (important):**
- Railway's **draining time** (the gap between SIGTERM and SIGKILL) defaults to 0. Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` (e.g., 60) so the old instance has time to save matches. `RAILWAY_DEPLOYMENT_OVERLAP_SECONDS` keeps the old deployment running after the new one goes live, while new traffic goes to the new one. These settings are captured when a deployment is created, so set them **before** the deploy that needs them.
- **On SIGTERM:** stop accepting new lobbies/matches → pause each match (< 1 s) → write a final snapshot to Redis → release the match lease → send `SERVER_MOVING` → close sockets with code 1012 (service restart).
- Clients reconnect to the same URL (Railway now routes them to the new deployment) with their tokens. The new instance acquires the lease, restores snapshot + command log and continues. Players see a 2–5 s "Reconnecting…" blip.
- **Match leases:** `SET match:<id>:lease <instance> NX PX 30000`, renewed every 10 s, so only one instance ever runs a given match.
- **Before Redis exists** (early milestones): only deploy when `/admin/status` shows 0 active matches; anything running during a deploy is lost.

**WebSockets on Railway** work on the normal public domain, but long-lived sockets can still drop without any deploy, so the reconnect path must be seamless and routine.

**Scaling:** never more than 1 replica per game service; add game services instead (§22.1). Cap concurrent matches per instance (start with 1 XL, or 3 Large, or 6 Small per vCPU, then measure).

**Observability:** structured logs with match id; tick time p50/p95/p99; bandwidth per client; reconnect counts; `/admin/status` behind `ADMIN_TOKEN`.

### 22.6 Bandwidth
~150–300 visible entities per client, delta-encoded at 10 Hz ≈ **8–20 KB/s per client**; a 12-player match ≈ 1–2 Mbps outbound. Weak connections drop to 5 Hz. Measure from M2 on; egress costs money.

### 22.7 Security & fair play
- Server authority + fog filtering: no map hacks, no resource hacks.
- Tokens: random, hashed at rest, scoped to one match.
- Validation, rate limits, kick on abuse; report, mute and block.
- FFA anti-ghosting (§13.10).
- Accounts: guest-first (nickname + device token). Optional accounts later (e.g., email magic link or Discord OAuth) for ranked and cross-device profiles.

---

## 23. Data schemas

All game content is data. Code implements **systems** and **trait hooks**; data picks numbers and which hooks a faction uses.

```ts
// packages/shared/src/data/types.ts
type TileXY = { x: number; y: number };
type Polygon = TileXY[];
type Polyline = TileXY[];
type ArmorClass = 'infantry' | 'light' | 'heavy' | 'air' | 'structure' | 'wall';
type DamageType = 'bullet' | 'explosive' | 'fire' | 'electric' | 'energy' | 'kinetic' | 'cryo' | 'acid' | 'flak';
type MoveClass = 'foot' | 'wheeled' | 'tracked' | 'hover' | 'air' | 'burrowed';
type MaterialId = 'copper' | 'iron' | 'coal' | 'sand' | 'titanium' | 'latex' | 'water' | 'scrap'
  | 'aetherite' | 'rubber' | 'steel' | 'silicon' | 'circuits';
type FactionId = 'plunder' | 'fog_disciples' | 'iron_caravan' | 'brood' | 'voltwrights'
  | 'bulwark' | 'starfall' | 'cipher' | 'rimebound' | 'deepcore';

interface Cost { cash?: number; materials?: Partial<Record<MaterialId, number>> }

interface WeaponDef {
  id: string; damageType: DamageType; damage: number; cooldownTicks: number;
  range: number; minRange?: number; splashRadius?: number;
  targetsAir: boolean; targetsGround: boolean;
  projectile?: { speedTilesPerSec: number; arc?: boolean; interceptable?: boolean };
  chain?: { bounces: number; falloffPct: number };
  onHit?: { status: string; stacks?: number; durationTicks: number }[];
}

interface AbilityDef {
  id: string; hotkeySlot: 'Q' | 'E' | 'Z' | 'X' | 'C';
  cooldownSec: number; cost?: Cost; targeting: 'none' | 'point' | 'unit' | 'structure' | 'self';
  range?: number; params: Record<string, number | string | boolean>; // implemented in code by id
}

interface UnitDef {
  id: string; faction: FactionId | 'common'; archetype: string; tier: 1 | 2 | 3;
  name: string; cost: Cost; buildTimeSec: number; supply: number;
  producedAt: 'barracks' | 'war_factory' | 'airpad' | 'core' | 'guardian_bay';
  armor: ArmorClass; move: MoveClass; hp: number; speed: number; vision: number;
  detection?: number; stealth?: 'none' | 'stationary' | 'permanent' | 'burrow';
  weapons: WeaponDef[]; abilities: AbilityDef[];
  transport?: { slots: number; accepts: ('infantry' | 'light')[] };
  flags?: string[];                 // 'crushes', 'canCapture', 'harvester', 'guardian', 'tethered', ...
  sprite: { sheet: string; directions: 8 | 16; size: number };
  hotkey?: string;
}

interface StructureDef {
  id: string; faction: FactionId | 'common';
  category: 'command' | 'industry' | 'power' | 'defense' | 'special';
  name: string; size: [number, number]; cost: Cost; buildTimeSec: number; hp: number;
  powerUse?: number; powerGen?: number; storage?: Partial<Record<MaterialId, number>>;
  requires?: string[]; unique?: boolean; minMatchTimeSec?: number;
  extractor?: { outputs: string[]; ratePerSec: number; terrain?: string };
  crafter?: { inputs: Partial<Record<MaterialId, number>>; outputs: Partial<Record<MaterialId, number>>; cycleSec: number };
  turret?: WeaponDef; shield?: { radius: number; hp: number; regenPerSec: number };
  node?: { range: number; links: number };
  buildArea?: { radiusMult: number; minSpacing?: number }; // Core Tower: { radiusMult: 0.8, minSpacing: 6 }
  produces?: string[]; garrison?: number;
  sprite: { sheet: string; rotations: 1 | 4 };
  hotkey?: string;
}

interface TraitDef { id: string; params: Record<string, number | string | boolean> }

interface FactionDef {
  id: FactionId; name: string; tagline: string; palette: string[]; difficulty: 1 | 2 | 3;
  commander: { tierNames: [string, string, string]; statMods: Record<string, number>; signature: AbilityDef };
  traits: TraitDef[]; drawbacks: TraitDef[];
  uniqueStructures: string[]; roster: string[]; reskins: Record<string, string>;
  superweapon: string;
}

interface MapDef {
  id: string; name: string; sizeClass: 'S' | 'M' | 'L' | 'XL'; width: number; height: number;
  players: { recommended: [number, number]; max: number };
  biome: string; dayNight: boolean; hot?: boolean; cold?: boolean; windPU: [number, number];
  layout: {
    plateaus: Polygon[]; ramps: Polyline[]; water: Polygon[]; rivers: Polyline[];
    roads: Polyline[]; rails?: Polyline[]; lava?: { path: Polyline; alternates: Polyline[] }[];
    forests: Polygon[]; tallGrass: Polygon[]; special: { type: string; area: Polygon }[];
  };
  resourceZones: { resource: string; area: Polygon; richness: number; patches: [number, number] }[];
  neutralSites: { type: 'derrick' | 'comms_tower' | 'relic_site' | 'derelict_core' | 'aetherite_node'
    | 'magrail' | 'bank_vault' | 'dig_site' | 'spire' | 'fallen_star'; at: TileXY | TileXY[] }[];
  noDropZones: Polygon[];
  events: { id: string; params: Record<string, number | string> }[]; // tides, loot_train, eruption, ...
  staticOverride?: Partial<{ startSec: number; phases: number; warnSec: number; shrinkSec: number; holdSec: number; finalRadius: number }>;
  tiledOverrides?: string;
}
```

**Trait hook points** (code registers a handler per trait id; data turns them on with params):
`modifyIncome` (Plunder ×1.75, Brood bounty ×1.5) · `modifyCost` · `modifyStats` · `onDamageDealt` (Plunder theft) · `onUnitDeath` (Brood biomass, Hive Titan burst) · `locatorError` (Plunder ×0.5, Disciples ×2) · `locatorStaleSec` (Caravan 60) · `onLocatorPulse` (Cipher pay + intercept) · `visionMask` (Disciple shroud) · `placementRule` (Brood creep, Starfall orbital) · `powerModel` (Brood biomass) · `surplusToCash` (Voltwrights) · `terrainEffect` (Rimebound permafrost/ice) · `transitNetwork` (Deepcore tunnels) · `extractorRule` (Deepcore deep drill) · `staticDamage` (Caravan −50%) · `structurePacking` (Caravan) · `buildAreaRule` (every faction's Build Area twist, §9.1).

---

## 24. AI bots

Bots fill lobbies, power Skirmish and the tutorial, drive the balance lab and load tests.

- **Same rules as humans:** bots are server-side virtual players that issue the same commands through the same validation and see only their own fog. Difficulty never grants vision. (An optional "Brutal" level may get +15% income, clearly labeled.)
- **Architecture:** utility-scored managers running every 0.5–1 s:
  - **Economy:** Harvesters, extractors, crafting balance, power headroom, Exchange use.
  - **Build:** data-driven opening build orders per faction (JSON) with branches (e.g., "enemy air seen → Flak"); expands with Core Tower chains toward gold, Derricks and Aetherite, and guards the chain links.
  - **Defense:** turrets/Guardians toward threatened sides; Rebuild Ghosts.
  - **Army:** composition targets vs. scouted enemy types; attack timing by army value.
  - **Scout/Intel:** early scouting, Locator, chasing pings, contesting caches.
  - **Royale:** picking capture targets and expansion spots, Relaunch decisions, Battle Smoke third-partying, Vault grabbing, Exile.
  - **Micro:** focus fire, pull back damaged units, use abilities.
  - **Faction hooks:** Disciple net-building, Caravan packing under threat, Starfall orbital drops, Cipher decoys and hacks, Deepcore tunnel placement, Rimebound ice bridges.
- **Difficulty knobs:** APM cap (Easy 20 · Normal 60 · Hard 150), reaction delay (2 s · 1 s · 0.3 s), build-order quality, micro on/off, aggression.

---

## 25. Testing, tooling & telemetry

### 25.1 Automated tests (CI on every PR)
- **Unit:** fixed-point math, PRNG, damage matrix, economy formulas, Grid union-find, power satisfaction, Locator error math (§6.2), Fog Net triangulation cases (2 anchors → bridge, 3 mutual → triangle, edge > range → no link), placement rules, Build Area linking/severing (chain of 3 towers, destroy the middle one → the last is Severed; rebuild it → re-linked), drop conflict resolution.
- **Determinism:** run a 20-minute bot match twice with the same seed and inputs → identical checksums every 100 ticks. Also Node vs browser (Playwright) to catch engine differences.
- **No-leak fog test:** a harness asserts that every entity in every message sent to a client is visible to that client (or is that client's own). This test is the anti-cheat guarantee.
- **Protocol:** encode/decode round-trips and fuzzing.
- **Pathfinding:** unreachable targets, dynamic obstacles (new walls, burned forests, ice), performance benchmarks.

### 25.2 Integration & load
- **Headless bot clients** (Node) that connect over real WebSockets and play.
- **Soak:** 12 bots on Worldscar for 90 min: tick p95, memory, bandwidth.
- **Network chaos proxy:** 50–300 ms latency, jitter, 1–5% loss, random disconnects. Reconnect must succeed in < 3 s.
- **Redeploy drill** (staging): SIGTERM mid-match → every client resumes, final checksums continue.

### 25.3 Balance lab
`tools/balance-lab` runs thousands of accelerated headless matches (bots, no rendering) across faction pairs and maps and reports win rates, match length, income curves, unit usage. Target: every faction 45–55%.

### 25.4 Manual device matrix
iPhone 17 Pro Max (Safari), iPad Pro 13" (Safari + Pencil + Magic Keyboard), Windows desktop (Chrome/Opera at 1080p and 1440p), Windows on ARM laptop (Chromium), one mid-range Android phone (Chrome).

### 25.5 Telemetry (anonymous, opt-out)
Match summaries (map, mode, factions, placements, duration, drop locations, time to first contact, cause of elimination, income curves, Locator/superweapon usage), heatmaps (drops, deaths, Battle Smoke), client fps by device, reconnect counts and durations.

---

## 26. Milestones & acceptance criteria

Build in this order. Don't start a milestone until the previous one's ✅ criteria pass.

### M0 — Foundations
- Monorepo, CI (lint, typecheck, tests), Dockerfile, Railway deploy of a hello-world (static page + WebSocket echo).
- Pixel renderer: native render target + integer upscale, chunked tilemap (256² test map), camera, integer zoom levels, Tactical View stub.
- Input adapters (keyboard/mouse, phone touch, tablet touch, Pencil) → intents. Commander flies (WASD and follow-camera).
- Placeholder art generator (§19.6).
- ✅ 60 fps on iPhone and iPad with a 256² map and 1,000 placeholder sprites. Screenshots at every zoom level show no blurry or half pixels. Commander control feels right on all three layouts.

### M1 — Simulation core (offline sandbox)
- Deterministic sim: fixed-point, PRNG, ECS-lite, tick loop, checksums.
- Units, movement classes, HPA* + flow fields, collision, combat, damage matrix, projectiles, core status effects, veterancy.
- Structures: Build Area + Core Towers (linking, Severed), placement rules, plans + build beam, production queues.
- Economy: stipend, gold, Harvesters/Refinery, drills, the Grid, crafting, power/satisfaction.
- Fog of war (vision counts, LOS, explored, ghosts) + dithered fog renderer.
- Sandbox vs. a simple AI using common units only.
- ✅ 500 units pathing on a 256² map in < 8 ms/tick. Determinism test passes. Build → harvest → produce → fight loop works end to end.

### M2 — Multiplayer, lobbies, reconnection, Railway
- Match workers, binary protocol, interest management, snapshots + interpolation, commander prediction.
- Lobbies: create, browse, join by code/link, slots, faction picker (placeholder), ready, start.
- Reconnection: tokens, full sync, Autopilot, Caretaker, Rejoin banner, handoff code.
- Redis snapshots + leases, graceful SIGTERM, Railway draining configured.
- ✅ 4 humans on a phone, an iPad and 2 PCs play 20 min. Cutting one client's network for 30 s → back in control < 3 s after it returns. Closing and reopening the tab → Rejoin works. A redeploy mid-match → everyone resumes within 5 s with no lost state. The no-leak fog test passes.

### M3 — Match flow & battle royale layer
- Drop phase (Orbital View, lock-in, conflicts, auto-pick) + landing animation.
- Grace + veils → Weapons Free; Locator Array (pings + all modifier plumbing); Jammer; Comms Array Sweep.
- Elimination, Core Vault, placements, kill feed, post-match screen.
- Orbital Caches, all 10 Relics, Exile Protocol, Most Wanted, Battle Smoke, Exposure (lobby toggle, off by default), Core Relaunch, territory overlay + post-match conquest timelapse.
- ✅ A full Royale match with bots on Scrapyard Bowl runs start to finish. Every timer in §3.1 fires on time. Locator math matches §6.2 in tests.

### M4 — Vertical slice: 4 factions, 3 maps, real UI
- **Factions:** Plunder, Fog Disciples, Bulwark, Voltwrights (traits, rosters, unique structures, commanders, superweapons).
- **Maps:** Scrapyard Bowl (S), Verdant Hollow (M), Cinder Basin (L) with their events.
- Final controls: Commander + Classic presets, tablet layout, phone layout (§17).
- C&C sidebar HUD, phone build panel, radar rules, VOX text + placeholder voice, first real art pass for the 4 factions, audio pass 1.
- Normal-difficulty bots for the 4 factions.
- ✅ Blind playtest with 6+ people across devices: basic controls understood after one tutorial card. Fog Net passes all §25.1 cases. No faction outside 40–60% in the balance lab.

### M5 — Content complete
- Factions: Iron Caravan, The Brood, Starfall Corps, Cipher Collective, Rimebound, Deepcore Syndicate.
- Maps: Glasswater Atoll, Rustline Junction, Frostline Pass, Dustsea Expanse, Shattered Metropolis, The Continent, Worldscar (Mag-Rails, Spire, Fallen Star, meteors, sky lanes).
- All superweapons, neutral sites and map events.
- ✅ Balance lab: all factions 45–55% over 10k sims. 12-bot Worldscar soak for 90 min with tick p95 < 25 ms.

### M6 — Polish & onboarding
- **Tutorial ("Boot Camp"):** 5 short missions: fly & build · economy & the Grid · army control · finding enemies with the Locator · conquering neutral sites with Engineers.
- Easy/Hard bots; Skirmish mode.
- Art pass 2 (all factions), audio pass 2 (music layers, recorded VOX), VFX polish.
- Replays (seed + command log) with spectator tools (full vision, player POV, production tab) and a **killcam** (the last 15 s before your core fell, reconstructed from the replay log).
- Settings and accessibility complete.
- ✅ New players finish the tutorial in < 15 min. 50 random replays re-simulate with matching checksums.

### M7 — Launch readiness
- Multi-service scale-out (lobby + game services); load test 20 concurrent matches.
- Optional accounts, profiles, match history; optional ranked (OpenSkill-style rating works for FFA and teams).
- Reports/mutes, telemetry dashboards.
- ✅ 48-hour public beta with no lost matches and > 99% reconnect success.

### First coding sessions (suggested order inside M0–M1)
1. Repo, CI, Dockerfile, Railway hello-world → 2. fixed-point math + PRNG → 3. tilemap renderer + integer scaling → 4. commander flight (all 3 layouts) → 5. structure placement + build beam → 6. unit movement + pathfinding → 7. combat → 8. economy + Grid + power → 9. fog of war → 10. networking.

---

## 27. Extra ideas backlog

Ideas that would make the game better but aren't needed for launch:

- **Horde co-op ("Last Core"):** up to 4 players defend a shared map against Mindustry-style waves. Reuses everything.
- **Diplomacy toggle:** temporary ceasefire pacts (5 min, can't renew with the same player), shared-vision deals, tributes.
- **Commander perks:** choose 1 of 3 small perks before the drop (Prospector: +20% commander mining; Pathfinder: +2 vision; Foreman: +25% build speed).
- **Cosmetics:** pod skins, landing effects and trails, commander and core skins, pixel emotes, victory poses, kill-feed banners.
- **Mutator playlists:** Gold Rush (double gold), Blackout (no minimaps), Tiny Titans (T3 only, Rich start), Fog Party (everyone has Disciple shroud), Faction Roulette (random faction on Exile).
- **"Play of the Match"** highlight reel from replay data.
- **In-game map editor** + community map browser (MapDef export).
- **Caster tools:** production tab, army value graphs, picture-in-picture player cams.
- **Seasons & clans:** seasonal leaderboards, clan tags.
- **Gamepad support** (Steam Deck, controllers on iPad).
- **Native wrappers** later (Capacitor for app stores, Tauri/Electron for desktop stores) once the web build is solid.
- **Faction VOX packs** and unit barks.
- **More relics** (weather control, temporary Mag-Rail anywhere, decoy army).

---

## 28. Risks & mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Scope (10 factions, 60+ units, 10 maps) | Never ships | Archetype + modifier data model, placeholder art generator, 4-faction/3-map vertical slice first, cut list below |
| XL performance with 12 players | Lag, crashes | HPA* + flow fields, typed arrays, worker per match, soak tests from M1/M2, XL unit caps |
| Fog-aware netcode | Hidden info leaks | One interest-management module + the no-leak test (§25.1) |
| Determinism bugs | Broken replays/recovery | Float/`Math.random` lint ban in sim, checksum tests in CI, desync dumps |
| Asymmetric balance | Unfun metas | Balance lab, telemetry, data-only balance patches, explicit counters per faction |
| Redeploys & dropped sockets | Lost matches | Draining + snapshots + leases + routine reconnect (§22.4–22.5) |
| iOS Safari quirks | Mobile issues | Installable PWA (standalone), audio unlock on first touch, atlas ≤ 4096², memory budget |
| Complex RTS on a phone | Frustration | Mindustry-proven patterns, command mode, Assist mode, big touch targets, phone playtests from M0 |
| BR + RTS pacing without a shrinking zone | Long mid-games, stalemates | Locator, caches, Most Wanted, Battle Smoke, superweapons, the optional Exposure toggle; tune timers with telemetry |
| Art volume & consistency | Messy visuals | Palette/size rules, linter, finish one faction fully before scaling |

**Cut list (if time runs out):** Worldscar → post-launch; superweapons → 4 at launch; Squads → post-launch; handoff code → post-launch; replays/killcam → post-launch.

---

## 29. Defaults & open decisions

These defaults are what the plan assumes. Change any of them early; they ripple.

| Decision | Default | Alternatives |
|---|---|---|
| Title | FALLPOINT (working) | Anything |
| Max players | 12 (16 on Worldscar as a stretch) | 8 for lower server cost |
| Logistics | The Grid (no conveyors) | Add Mindustry conveyors as a faction/mutator later |
| Duplicate factions in a lobby | Allowed | Unique-factions toggle exists |
| Shrinking zone / storm | None: free-for-all on a conquerable map | — |
| Exposure (late-game reveal) | Off (lobby toggle) | On |
| Superweapons | On for Medium+ maps | Off by default |
| Accounts at launch | Guest only | Email/Discord login |
| Engine | PixiJS + custom deterministic sim | Phaser (more batteries, less control) |
| Hosting | Railway, one service → multi-service later | — |
| Ranked at launch | No | OpenSkill-based ranked queue |
| Monetization | None planned (cosmetic hooks exist) | — |

---

## Appendix A: VOX announcer lines

**Match flow:** "Select landing zone." · "Drop confirmed." · "Contested drop. Rerouting." · "Landing confirmed. Establish your base." · "Thirty seconds to weapons free." · "Weapons free." · "Locator online." · "Locator sweep detected." · "Enemy located." · "Exposure in sixty seconds." · "All cores exposed." · "Orbital cache inbound." · "Cache secured." · "A bounty has been placed on [name]." · "A bounty has been placed on you." · "Warning: superweapon detected." · "Superweapon launch detected." · "Superweapon ready." · "Player eliminated." · "You have been eliminated." · "Exile protocol engaged." · "Core rebooted." · "Last core standing." · "Victory."

**Base:** "Construction complete." · "Unit ready." · "Insufficient funds." · "Insufficient materials." · "Low power." · "Power restored." · "Base under attack." · "Harvester under attack." · "Structure lost." · "Outpost isolated." · "Grid restored." · "Core Tower online." · "Core Tower lost." · "Territory severed." · "Building captured." · "Unit lost." · "Commander down." · "Commander online." · "Upgrade complete." · "Core relaunch initiated." · "Storage full." · "Reinforcements have arrived."

---

## Appendix B: References

- Mindustry mobile input (camera-follow ship, plan → confirm building, command mode): https://raw.githubusercontent.com/Anuken/Mindustry/master/core/src/mindustry/input/MobileInput.java
- Railway deployment teardown (overlap & draining): https://docs.railway.com/deployments/deployment-teardown
- Railway scaling (replicas, no sticky sessions): https://docs.railway.com/deployments/scaling
- Tiled map editor: https://www.mapeditor.org
- delaunator: https://github.com/mapbox/delaunator
- PixiJS: https://pixijs.com
- Lospec palette list: https://lospec.com/palette-list

