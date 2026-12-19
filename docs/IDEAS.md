# FALLPOINT+ — additions beyond PLAN.md

PLAN.md is still the spec, and these ideas never override it. Each one is a small, data-driven layer on top
of systems that already exist. Each idea has a lobby toggle or setting, so purists can turn it off. Each is
scheduled into a milestone, and none of them lands before the milestone it depends on. They are logged as
D-015 in `docs/DECISIONS.md`.

| # | Idea | Why it's more fun / more competitive | Builds on | Milestone | Default |
|---|---|---|---|---|---|
| 1 | **Overcharge Surges**: every 4 min (from Weapons Free), one random captured-or-neutral **Derrick or Comms Tower** surges for 90 s. It pays ×2, everyone sees it on the minimap, and VOX says "Power surge detected." | Gives the mid-game, which has no shrinking zone, a reason to fight over the map (§28 risk). It's readable, short, and you can contest it. | Neutral sites (§13.1), caches timer plumbing | M3 | On (Royale) |
| 2 | **Afterlife Vote**: eliminated players vote between 3 server-chosen landing zones for the next Orbital Cache. The options are already public, so no hidden information leaks. | Keeps eliminated players watching and involved without ghosting (§13.10). | Orbital Caches (§13.2) | M3 | On |
| 3 | **Medals & streak callouts**: VOX/banner for "Double Kill", "Base Breaker" (first enemy Core), "Untouchable" (no structure lost for 10 min), "Tycoon" (top income). The post-match screen shows the medals plus MVP unit, Iron Wall and Most Feared. | Quick feedback and bragging rights. It uses stats we already track. | Stats (§3.3), kill feed | M3 | On |
| 4 | **Commander Perks**: from the §27 backlog, pick 1 of 6 before the drop.<br>• Prospector: +20% commander mining.<br>• Pathfinder: +2 commander vision.<br>• Foreman: +25% build-beam speed.<br>• Scrapper: wrecks give +50%.<br>• Courier: +50% cargo.<br>• Ace: +15% commander weapon damage. | Small, readable choices before the match. It counters at the commander level and is visible to everyone in the post-match screen. | Trait hook registry (`modifyStat`) | M4 | On |
| 5 | **Counter tooltips**: every cameo and unit card shows "Strong vs / Weak vs", computed from the damage matrix and weapon flags. | Teaches the rock-paper-scissors fast, which helps new players and keeps the game competitive. | `DAMAGE_MATRIX`, `WeaponDef` | M4 | On |
| 6 | **Faction Draft (competitive lobbies)**: an optional ban phase where each player bans 1 faction in turn (20 s), then picks. Shown as a "Draft" lobby setting. | Standard competitive-meta tool. It's cheap because the lobby slots already exist. | Lobby (§22.3, §14.2) | M5 | Off |
| 7 | **Daily Challenge**: a fixed seed, map and mutator every day vs Hard bots. It ranks the fastest win and highest score, stored locally first and online in M7. | Solo competitive replayability that comes almost free with determinism. | Sim seed + bots + mutators | M6 | — |
| 8 | **Photo Mode**: pause the camera, hide the HUD, and export the native-resolution frame as a PNG at an integer scale. | Shareable pixel art that markets the game for free. | Native render target (§21.7) | M6 | — |
