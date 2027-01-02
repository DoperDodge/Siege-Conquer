# FALLPOINT network protocol (M2)

Design for PLAN.md §21.5 (interest management) and §22 (networking, lobbies, reconnection, Railway).
Numbers live in `packages/shared/src/data/net.ts`; decisions that fill gaps in the plan are logged in
`DECISIONS.md` as D-NET-*. The server is `apps/server` (gateway, lobbies, sessions, match host and
workers); `apps/server/src/__tests__/client.ts` is a headless client that speaks this protocol.

## 1. Processes

One Railway service in M2 (§22.1 MVP):

```
browser ──ws──▶ gateway (main thread: Express + ws)
                 ├─ sessions, rate limits, heartbeat, lobby manager
                 └─ one worker_thread per match ──▶ Sim + bots + per-client snapshotters
                         │
                         └─ Redis: lobby mirror, match snapshots, human command log, leases
```

- The **gateway** owns sockets. It validates every message, then routes match traffic to the match worker
  and forwards the worker's encoded frames to sockets byte-for-byte. It never decodes snapshots.
- A **match worker** runs the Sim at 20 Hz, the server-side bots, Autopilot/Caretaker for disconnected
  players, and one snapshotter per connected client. It encodes per-client binary frames itself, so
  fog filtering and delta state stay inside the worker.
- **Redis** is optional in development and tests: without `REDIS_URL` an in-memory store with the same
  interface is used (and nothing survives a restart, as §22.5 says for "before Redis exists").

## 2. Connection

One WebSocket per client at `/ws`. **Text frames carry JSON** control messages (lobby, chat, rare
messages); **binary frames** carry the hot path: `[u8 type][payload]`.

1. Client → `HELLO {v, build, data, device, session?, name?}` within 10 s of connecting.
2. Server → `WELCOME {session, name, rejoin}` or `VERSION_MISMATCH {v, build, data}` (then close 4000).
   The server compares `v` with `PROTOCOL_VERSION` and `data` with `dataHash()` (`net/version.ts`):
   protocol and view versions plus all game data. The build hash is only logged, so an older build keeps
   playing across a redeploy that changed neither (D-NET-9). On a mismatch the client reloads.
3. A guest session is a random 128-bit key (the store keeps its SHA-256) with the nickname, the lobby it
   sits in and the seat it holds. The client keeps the key in localStorage and sends it in every HELLO.
   `rejoin` offers the session's running match. One live connection per session: a newer HELLO with the
   same key closes the older socket with 4001.
4. Heartbeat: the server sends `PING {n, rtt}` every 2 s; the client answers `PONG {n}`. No PONG for 6 s =
   disconnected. `rtt` is the smallest of the last 3 round trips, and 0 (unknown) until there are 2: the
   first PONG after a join usually waits for the page to build its renderer, which isn't network delay.
   RTT feeds the HUD's ms readout and the commander prediction.
5. Limits (D-NET-12): orders 30/s (burst 60); commander stick and camera 20/s (burst 40, excess dropped
   quietly); chat and pings 1/s (burst 3); join-by-code and handoff claims 10/min. Invalid input earns
   strikes: `WARNING` at 10, close 4002 at 30, one forgiven every 5 s. Frames are at most 16 KB (8 KB for
   JSON).

## 3. Lobbies (§22.3, §18.8)

`LOBBY_CREATE {name, settings}` → a lobby with a 6-character code from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`
(no 0/O/1/I/L) and a share link `/join/<code>`. `LOBBY_LIST` returns the browser rows (name, mode, map,
players x/y, password lock, in progress, `quick`). `LOBBY_JOIN {code, password?}`, `QUICK_PLAY {mode}`, `LOBBY_LEAVE`,
`LOBBY_SLOT {faction?, color?, team?}`, `LOBBY_READY {ready}`, `LOBBY_CHAT {text}`,
`LOBBY_HOST {action: kick|add_bot|remove_bot|lock|unlock|transfer|settings|force_start, ...}`.
The server answers with `LOBBY_STATE` (whole room, after every change) and `LOBBY_CHAT`.

- All connected humans ready and at least 2 players (bots count) → 5 s countdown; any change of readiness,
  membership or settings cancels it. The host may force-start 30 s after the lobby opened if at least 2
  humans are ready; unready humans play too.
- The host leaving before the start migrates the host to the next human by slot order. A member whose
  socket drops keeps the slot (shown offline) for 30 s; a HELLO with the same session puts them back.
- Lobby state lives in the owning instance's memory, mirrored to the store (`fp:lobby:<id>` with a 60 s
  TTL refreshed every 20 s, `fp:code:<code>`, the `fp:lobbies` set) under a lease, so the browser lists
  every instance's lobbies and a redeploy keeps them (D-NET-17). Details: D-NET-11.
- No joining a running match (it's a battle royale). Players who are out keep their seat and watch (§6);
  the lobby's own spectator slots come with the spectator tools of M6 (D-BR-30).
- **Quick Play** (`QUICK_PLAY {mode: royale|classic|duel}`, D-NET-21) puts the player in the fullest open
  Quick Play lobby of that mode on this instance, or opens one (public, Random map, Normal fill bots,
  up to 8 players, Duel 2). It starts when full or when every human in it is ready (5 s countdown), or
  60 s after it opened with bots in the empty slots, provided a human is connected. Quick Play lobbies
  have no host: `LOBBY_HOST` answers `not_host`. Their `LOBBY_STATE` carries `quick: {startsInMs}` and no
  force-start time; their browser rows carry `quick: true` and no host name.
- **Rematch** (`REMATCH {matchId}`, §3.3, D-NET-28): from the results of a finished match back to the lobby it
  came from. The first who asks opens it again (same id, settings, password and bots, the same code if nobody
  has it by now); the answer is a `LOBBY_STATE`, and the seat in the old match is given up. Players still at the
  results keep their slot for 60 s (`held: true` in their row) and get `REMATCH {matchId, names}` whenever the
  list of those who wait changes. `ERROR`: `in_match` (the match isn't over, or the others already play again),
  `not_found` (long over, or not one of its players), `full`.

## 4. Match start

At start the server builds the `MatchInit` (seed, map, settings, players: fill bots, Random map and
factions resolved) and starts a worker. Each connected member gets `LOBBY_LEFT {reason: 'started'}`, then
`MATCH_START {matchId, playerId, token}`, then binary `MATCH_INIT`, `FULL_SYNC` and a `SNAPSHOT` every 2
ticks (10 Hz). **Every** join (start, REJOIN, handoff) issues a fresh 128-bit `reconnectToken` in a
`MATCH_START` right before its `MATCH_INIT`; the server keeps only the newest token's SHA-256 (D-NET-10).
The client stores `{matchId, playerId, token, serverUrl, savedAt}` in localStorage. Members who were
offline at the start keep their seat: their session's `WELCOME.rejoin` offers it. Snapshot `ack` is the
highest command `seq` received from this connection (seqs start at 1; dropped commands are acked too).

**LOADING (§3, D-NET-26).** A new match stands still at tick 0 until every human's client has sent
`LOADED` (its match view is built), or for 15 s at most (`NET.loadingMaxMs`). Until then the seated players
get `MATCH_LOADING {matchId, waiting}` whenever somebody joins or finishes: `waiting` lists the player ids
still loading, and an empty list means that the clock starts now. A player who reconnects meanwhile stays
marked as loaded, and a match restored after a redeploy doesn't wait again. Then the drop phase runs like
any other part of the match: `drop_pick` and `drop_lock` are commands, and `you.drop` holds what this
player may know (§9).

## 5. Binary encoding

Primitives (`net/wire.ts`): `u8`, `u16`, `u32`, `varuint` (LEB128), `varint` (zigzag LEB128),
`string` (varuint byte length + UTF-8), `bytes` (varuint length + raw). Def ids (units, structures,
weapons) are strings in the data, interned per connection: the first use of a string in a frame stream
sends `0, string` and assigns the next index; later uses send `index + 1`. Both sides keep the table for
the life of the connection (it resets with FULL_SYNC).

A generic **value codec** encodes JSON-like values (null, bool, int, float64, string, array, object,
Uint8Array) with interned object keys. It carries commands, events and private state, whose shapes vary.

### Commands (client → server)

`CMD {seq: varuint, cmd: value}`, `seq` increasing per connection. The gateway checks the frame size,
decodes and **sanitizes** the command against a per-type schema (field types, finite int32 numbers,
array length caps, string length caps, known enum values) before it reaches the worker. Invalid commands
count toward a strike limit (warning, then kick). Rate limit: 30 commands/s, burst 60; chat 1/s. `cmdr`
inputs (the commander stick) are coalesced: only the newest one per tick is applied, and they don't count
toward the rate limit beyond 1 per tick. Snapshots echo the highest applied `seq` (`ack`).

### Snapshots (server → client)

Each connection has a **baseline**: the last view this connection was sent. WebSocket delivery is
reliable and ordered, so the server diffs against the last view it sent, with no client acks. A
`SNAPSHOT` encodes `view(n)` against `view(n-1)`; `FULL_SYNC` encodes against an empty baseline (and
resets the intern table). Decoding a frame against the client's baseline must reproduce the server's
`ViewSnapshot` exactly (the round-trip property the codec tests check).

Sections, each prefixed by a presence bitmask:

| Section | Encoding |
|---|---|
| header | tick (varuint delta), ack seq, phase, clocks, night, winner, exposure, changed top-level scalars only |
| players | changed rows only (alive, placement, connected, wanted) |
| units, structures, ghosts, pickups | `leave` ids, then `enter` records (all fields), then `update` records: id + field bitmask + changed fields. Positions are zigzag deltas from the previous value. |
| projectiles | full set each frame (they are short-lived): enter/leave + position deltas. Where a shot will land is not sent. |
| fog | when it changed: run-length list over tiles whose state changed (skip, run, 2-bit states) |
| buildable / severed | when changed: XOR against the previous bitset, run-length coded |
| tilePatches | varint list |
| events | value codec list. An `fx` between two points of which the viewer sees only one is cut where their sight ends; `cut` (`from` or `to`) names that end (D-NET-29). An `fx` or `sound` with `own` goes to its `owner`'s side only: it happens to something hidden (D-NET-35). An `air_burst` is the `boom` of a shell that only hits aircraft (D-CLIENT-68). A `medal {player, id, open?}` reaches its player's team, and everyone else only if it is `open` (D-BR-31) |
| you (private) | top-level keys whose value changed, value-coded; `buildables` diffs per entry |

## 6. Interest management (§21.5)

`net/view.ts` `buildView` is the only source of what a client may know: own entities, entities on tiles
its team sees now, ghosts of structures it saw, its own private state. The snapshotter only encodes
`buildView` output, so the codec cannot add knowledge. The **no-leak test** decodes every frame sent to
every client in a bot match and asserts that each unit, structure, projectile, pickup and point of an
effect in it is either the client's own or allied, or visible to the client's team at that tick (ghosts
must match a structure the team has seen). Of the projectiles, only Mass Driver bundles are sent to their own side out of sight;
every other shot, an own one included, only while it is in view.

**Spectating (§13.10, D-BR-28).** A player who is out gets somebody else's view: the snapshot is what
`buildView` gives the player in `you.pid`, live or some time back (D-NET-25), so a spectator never knows
more than that player does. `you.spectate` is `null` while they play and once the match is over, else
`{placement, behind, until, options}`: the spectator's own placement, how many ticks behind the match this
view is, the tick their own view gives way (0 = it has, or there is nobody to watch), and whom they may
watch as `{player, behind}`, the default first. `spectate {player}` picks one of them. Of their other
commands only `vote` (§9), `chat`, `camera`, `ping_mark` and `presence` count. Chat of a player whose whole
team is out reaches only others who are out.

## 7. Disconnects and reconnection (§22.4)

- A dropped socket marks the player `connected: false` (everyone sees LINK LOST). The match keeps
  running: queues continue, units finish their orders, and the commander goes on **Autopilot** (flies
  home, hovers by the Core with Assist on, shoots what comes near).
- After the Caretaker delay (3 min) a defensive **Caretaker** keeps turrets and repairs running. After
  the Abandon delay (10 min, FFA) the player is **Abandoned**: production stops, the Core stays
  killable. Teams: after 60 s teammates may take control of the base (M3, with team play).
- The client reconnects with backoff 0.5 s, 1 s, 2 s, 4 s, then every 5 s behind a "Reconnecting…"
  overlay, sending `REJOIN {matchId, playerId, token}` after HELLO. The seat's current token or the
  session that owns the seat is accepted. The server answers `MATCH_START` (a new token), `MATCH_INIT` +
  `FULL_SYNC` (explored fog, visible entities, the full private state with control groups and camera,
  the last 50 chat lines, active alerts), then deltas. Target: in control again < 3 s (measured: a few
  ms on a local network). `ERROR {code: 'unavailable'}` means the match is moving between instances:
  retry with the backoff. `MATCH_GONE {matchId}` means it is over (or the player abandoned it): back to
  the menu, forget the token.
- Reopening the site shows a **Rejoin match** banner while a stored token is under 10 minutes old, and
  rejoins by itself unless the player left on purpose.
- `LEAVE_MATCH` (Menu → Leave match) detaches the seat, which carries on under Autopilot, and the
  session stops offering it in `WELCOME.rejoin`. The client keeps its token, so the main menu's banner
  can still take the seat back until the match ends or the player is abandoned.
- **Handoff:** `HANDOFF_CREATE` returns a 6-character code valid for 2 minutes; `HANDOFF_CLAIM {code}` on
  another device takes the seat and closes the old socket (code 4001). The client shows the code with a
  QR code of `/?handoff=<code>`; opening that link claims the seat.
- The client buffers the frames that arrive before its match screen exists (from the last
  `MATCH_INIT`) and replays them once the screen listens, so the `FULL_SYNC`, the only frame sure to
  carry the whole fog, is never skipped.

## 8. Persistence and redeploys (§22.4, §22.5)

- Every 15 s (`MATCH_SNAPSHOT_INTERVAL_S`) the worker writes a **match snapshot** (`fp:match:<id>:snap`):
  the whole `World`, including its caches, every bot's state and the server-side viewer memory, chat
  and alerts, with `v8.serialize`, then gzip (D-NET-7). Measured on Scrapyard Bowl at tick 8200:
  1.7 MB raw, 0.16 MB gzipped, 7 + 8 ms to save, 5 ms to restore; a restored match continues with
  identical checksums.
- Every 250 ms the worker appends the **human** and presence commands applied since the last flush to
  `fp:match:<id>:log` as one batch `{to, e: [tick, player, command][]}`; a snapshot trims the batches
  before it (D-NET-8). Bots aren't logged: their restored state reproduces their commands.
- **Leases:** `SET fp:match:<id>:lease <instance> NX PX 30000`, renewed every 10 s; only the lease holder
  runs a match. Metadata (seats, token hashes, settings) is in `fp:match:<id>:meta`; `fp:matches` lists
  running matches (D-NET-16).
- **SIGTERM:** stop accepting lobbies and matches → pause each match → write a final snapshot → release
  the lease → send `SERVER_MOVING` → close sockets with 1012. `/healthz` turns 503 at once. Lobbies are
  mirrored and released too.
- **Startup and every 5 s:** for every match in the store without a live lease: take the lease, restore
  the snapshot, replay the log up to the last flushed tick (bots run normally), save. A REJOIN for a
  match still held by the old instance waits up to 8 s for its lease. `/healthz` returns 200 only after
  the startup pass.
- **Drill:** `pnpm --filter @fallpoint/server drill` runs two built server processes against one Redis,
  plays a match on the first, SIGTERMs it and checks both players resume on the second within 5 s at a
  tick no earlier than the last one they saw (measured: ~0.6 s including the client's 0.5 s backoff).
- The same snapshots and log also feed the copy of the match that delayed spectators see (D-NET-25).

## 9. Message catalog

JSON (text frames):

| Client → server | Server → client |
|---|---|
| `HELLO`, `PONG`, `SET_NAME` | `WELCOME`, `VERSION_MISMATCH`, `PING`, `ERROR {code, msg}`, `WARNING {msg}` |
| `LOBBY_LIST`, `LOBBY_CREATE`, `LOBBY_JOIN`, `QUICK_PLAY`, `LOBBY_LEAVE`, `LOBBY_SLOT`, `LOBBY_READY`, `LOBBY_CHAT`, `LOBBY_HOST` | `LOBBY_LIST`, `LOBBY_STATE`, `LOBBY_CHAT`, `LOBBY_LEFT {reason}` |
| `REJOIN`, `LOADED`, `HANDOFF_CREATE`, `HANDOFF_CLAIM`, `LEAVE_MATCH`, `REMATCH {matchId}` | `MATCH_START`, `MATCH_LOADING {matchId, waiting}`, `HANDOFF_CODE`, `SERVER_MOVING`, `MATCH_GONE`, `REMATCH {matchId, names}` |

The match result itself travels in snapshots (phase `ended`, `winnerTeam`, placements); `MATCH_GONE` is
sent when the server stops a match (5 min after the end, or when nobody is left in it, D-NET-15).

Close codes: 1012 restart (reconnect to the same URL), 4000 version, 4001 replaced (handoff, another
tab), 4002 kicked, 4003 protocol (no HELLO), 4004 unavailable, 4005 match gone.

HTTP: `/healthz` (200 once ready, 503 while starting or draining), `/api/version`
`{protocol, data, build}`, `/admin/status` (`Authorization: Bearer $ADMIN_TOKEN`: matches with tick time
percentiles and bytes out, lobbies, connections, reconnect and kick counts, memory).

Binary (`[u8 type]`):

| Type | Direction | Payload |
|---|---|---|
| 1 `CMD` | C → S | seq, command (value codec) |
| 16 `MATCH_INIT` | S → C | `MatchInfo` (map layers as raw bytes) |
| 17 `FULL_SYNC` | S → C | snapshot against an empty baseline |
| 18 `SNAPSHOT` | S → C | snapshot delta |

The plan's message table (§22.2) maps onto these frames: every client game message (`CMD`, `CMDR_INPUT`,
`PLAN_ADD`, `STRUCT_CONFIG`, `PRODUCE`, `DROP_PICK`, `PING_MARK`, `CHAT`…) is a sim command inside a
`CMD` frame, and the server's `EVENTS`, `LOCATOR_PULSE`, `CACHE_ANNOUNCE`, `EXPOSURE`, `ELIMINATED`,
`DROP_PHASE` and `DROP_RESULT` ride inside each `SNAPSHOT` (events, phase and private state). The
client's `ACK` isn't needed (D-NET-2).

The battle-royale messages map like this:

| Plan message | Where it travels |
|---|---|
| `LOCATOR_PULSE` | `you.pings` (your pings only: target, center, radius, tick, kind, Deep Scan bucket), `you.locatorNextTick`, `you.locatorPaused`; whoever asked gets one `located` alert at the middle of the nearest circle (D-BR-35); the pinged player gets a `locator` alert and the VOX line |
| `CACHE_ANNOUNCE` | the cache pickups themselves (`beacon` = visible to everyone through fog, `landTick` = touchdown), a `cache` alert per player and the VOX line |
| `EXPOSURE` | header `exposure`, the `EXPOSURE` banner and the `exposure` fx; the 60 s warning is an `exposure` alert |
| Most Wanted | `players[].wanted` (3 min bounty window), the `MOST WANTED` banner and a `most_wanted` kill-feed entry; the 15 s reveal arrives as ordinary vision of the core |
| Battle Smoke | `you.smoke` (`{x, y, untilTick}`, the same list for every player) |
| Overcharge Surges (D-BR-32) | `you.surge` (`{tx, ty, w, h, from, until}`: the Derrick's tiles and the ticks between which it pays more, the same for every player, or null), a `surge` alert per player and the VOX line. Who owns the Derrick is not part of it |
| Afterlife Vote (D-BR-34) | the `vote {zone}` command, which counts only from a player who is out; `you.vote` (`{until, zones: [{x, y, votes}], mine}`, or null: the same zones and counts for every player, `mine` is your own vote or −1); a `vote` event when it opens (`zone` −1) and when it closes (the zone chosen and its votes). For a spectator with a delay all of it is the live match's (D-NET-30) |
| Exchange (§8.8, D-ECON-12) | `you.trade` (`{at, sell, buy}`: what your own Exchange or Black Market, whose building id is `at`, pays and asks per unit, in milli-$ by material; what it doesn't trade that way is left out), or null without a finished one; the `exchange {material, amount, buy}` command, `amount` in whole units, cut to what you hold, can pay and can store. `auto_buy {on}` (D-ECON-13): orders buy the materials they lack; `you.autoBuy` says whether that is on |
| Grace Veils (§5.1) | `you.veils` (`{owner, x, y}`: your team's and those whose edge it has seen; radius `MatchInfo.coreRadius`), empty once weapons are free |
| Sweep | `you.sweepReadyTick`; the reveal itself is ordinary vision |
| `ELIMINATED` | the `eliminated` event (player, by, placement), sent at the end of the tick so same-tick eliminations carry their final, net-worth-ranked placements; the eliminated player also gets a `#N OF M` banner |
| Spectating | the `spectate` command; `you.pid` (whose view this is) and `you.spectate` (§6) |
| Relics | `you.relics` (slots), `you.chronoUntil` / `you.naniteUntil` (running effects); a Relic Site with Sentinels on guard carries `SF.ARMED`; strikes, cloaks and summons arrive as fx and ordinary entities |
| Core Relaunch | `you.relaunch` (`{stage, untilTick, tx, ty}`), `you.relaunchReadyTick`, `you.relaunchFree`; the Core carries `SF.THRUSTERS` during the prep (anyone who sees it) and `SF.FLYING` in flight (only its owner gets it then) |
| Cloak Field | `SF.CLOAKED` on your own cloaked structures; nobody else is sent them |
| Exile | `you.exile` (`{untilTick, channel}`, channel 0..1000 or −1), `you.exileUsed`, an `exile` kill-feed entry and the `EXILE` banner |
| Salvage | `you.salvage` (`{id, progress}`: the derelict being salvaged by your commander) |
| Smash & Grab (§15.1, D-FAC-18) | `cmdr_ability {slot: 'Q'}` without a target; `you.channel` (`{ability, id, progress}`: what the ship is after and how far it is, 0..1000) or null; the owner gets a `theft` alert at the place and the VOX line `Cash stolen.` |
| Contraband (§15.1, D-FAC-19) | `contraband_buy {item}` and `fence {slot}` at a finished market whose data say `contraband` (`structureDef(you.trade.at).market`); `you.contraband` (what is in the hold, item ids of `data/contraband.ts`); `contraband {item, x?, y?, target?}` uses a piece; `you.clouds` (`{x, y, r, until}`: smoke that blocks sight, if your team sees any of it); `UF.MINED` on a vehicle with a Sticky Mine |
| Raise Rampart (§15.6, D-FAC-33) and the Flare (§7.2) | `cmdr_ability {slot: 'Q' \| 'E', x, y}`; a spot out of reach is taken as far as it goes in that direction (D-CMDR-9); fx `field_work` for each piece of the row, its middle first, then `raise_rampart` |
| Abilities of units | `ability {units, ability, x?, y?, target?}`; `you.abilityReady` (unit id → ability id → tick when all its uses are back (D-BEHAV-17); only those still cooling down); `UnitView.cast` on an own unit that is on its way to use one (`{id, x, y, fromX, fromY}`: the ability, the spot, and where the unit was when it got the order), else null. A Sapper's walls, traps and mines: fx `field_work` for each piece, its middle first, then the ability's own |
| Deploying (§15.6, D-BEHAV-16) | `deploy {units, queue?}`, the same as `ability {units, ability: 'deploy'}`; `UF.DEPLOYING` while it unfolds, `UF.DEPLOYED` once it is set up, both while it folds again (D-NET-34); fx `deploy` and `undeploy` when it begins, `set_up` once it stands |
| Garrisons and transports (§11.9, D-COMBAT-14) | `enter {units, target}`, `unload {unit, x, y}` (`unit`: the transport or the building); `SF.MANNED` for everybody who sees the building, `holder` of one that is nobody's (the player whose infantry is in it, else −1) too; `men` (how many) only for their side, 0 for everybody else (D-NET-33); `UnitView.inside` on own units; fx `board` and `unload` |
| Engineers (§11.3) | `capture {units, target, queue?}`; fx `capture`; fx `defuse` where one takes a mine up (D-COMBAT-15) |
| Voltwrights (§15.5, D-FAC-34 to 41) | `struct_ability {id}` makes a building of yours do what it can (`StructureDef.ability`: a Capacitor Bank's Discharge); `you.charge` (its id → the PU in it, by the hundred); `you.abilityReady` has buildings as well as units; `UnitView.charge` (0..100: the battery of a unit on your side; −1 = it has none, or it isn't for you to know); `cmdr_ability {slot: 'Q', target}` with a unit or a building; `SF.OVERCHARGED`, `SF.DISABLED` (under an EMP, of any faction), `SF.LIVE` (a node or a Core with power on it: a power field for its side, D-NET-37), `UF.PYLON` (a parked Coil Rover: the same) and the status bits `overcharged` and `drained` for everybody who sees it; `repair {units, target}` with a unit's id sends Linesmen to mend it, and `UnitView.beam` names what they are mending; fx `live_wire` at whoever touches one, `overcharge`, `discharge` (with `r`), `field_work` then `field_node` |
| Shields (§10.2, §10.3, D-NET-36) | `you.shields` (`{id, owner, x, y, r, left}`: the bubbles that are up, of your side and wherever your team sees a tile under one; `id` is the building or the drone that makes it, `r` in tiles, `left` 5..100 in steps of 5); `SF.SHIELD`: this building's is up; `StructureView.shield`: its HP, or below 0 minus the tick from which on a broken one mends; fx `shield_hit` where a shot strikes one (D-COMBAT-17), `shield_break` with its radius `r` |
| `DROP_PHASE` | `you.drop` during the drop phase: `endTick` (picks resolve), your `pick` (the Core's centre tile) and `locked`, and `pins`: teammates' picks, plus others' as the lobby's Drop Intel allows (`flares`: player −1, sorted by position; `full`: named). The map's neutral sites come once in `MatchInfo.sites` (as generated), and the client works out where a Core may land from the regenerated map (`dropLandableMask`, the same rule as the server's at that point) |
| `DROP_RESULT` | `you.drop.land` during the landing (`{tx, ty, rerouted, startTick, impactTick}`: your Core's top-left tile, when the pods left orbit and when yours hits the ground), `endTick` = touchdown; the `Contested drop. Rerouting.` VOX line; `pod_fall` at resolution, `pod_impact` when each Core lands (2.5 s ±0.3 s in) and a `boost` puff as each commander launches at touchdown |
| Post-match stats (§3.3) | `you.summary` once the phase is `ended`: placements, kills, losses, damage, income, APM, MVP unit, drop spot and survival time per player, their 10 s history (cash, material value, army value, map control) and the conquest timelapse. Built once at the end; the delta codec sends it once per connection (a local match posts it once, and the client keeps it) |
