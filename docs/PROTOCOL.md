# FALLPOINT network protocol (M2)

Design for PLAN.md §21.5 (interest management) and §22 (networking, lobbies, reconnection, Railway).
Numbers live in `packages/shared/src/net/constants.ts`; decisions that fill gaps in the plan are logged in
`DECISIONS.md` as D-NET-*.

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

1. Client → `HELLO {v, build, device, session?}`.
2. Server → `WELCOME {session, name, rejoin?}` or `VERSION_MISMATCH {v}`. A client with the wrong
   protocol version or build hash reloads.
3. A guest session is a random 128-bit token (stored hashed). The client keeps it in localStorage and
   sends it in every HELLO, so the same guest keeps their name and seat across reconnects.
4. Heartbeat: the server sends `PING {t}` every 2 s; no `PONG` within 6 s = disconnected. RTT feeds the
   ping display and the client's interpolation delay.

## 3. Lobbies (§22.3, §18.8)

`LOBBY_CREATE {name, settings}` → a lobby with a 6-character code from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`
(no 0/O/1/I/L) and a share link `/join/<code>`. `LOBBY_LIST` returns the browser rows (name, mode, map,
players x/y, password lock, in progress). `LOBBY_JOIN {code, password?}`, `LOBBY_LEAVE`,
`LOBBY_SLOT {faction?, color?, team?}`, `LOBBY_READY {ready}`, `LOBBY_CHAT {text}`,
`LOBBY_HOST {action: kick|add_bot|remove_bot|lock|unlock|transfer|settings|force_start, ...}`.
The server answers with `LOBBY_STATE` (whole room, after every change) and `LOBBY_CHAT`.

- All humans ready → 5 s countdown; any change of readiness cancels it. The host may force-start after
  30 s if at least 2 players are ready.
- The host leaving before the start migrates the host to the longest-seated human.
- Lobby state lives in gateway memory, mirrored to Redis (`lobby:<id>`, TTL refreshed while open).
- No joining a running match (it's a battle royale); spectators are M3+.

## 4. Match start

At start the gateway spawns a worker with the `MatchInit` (seed, map, settings, players). Each human gets a
`reconnectToken` (128-bit random; the server stores only its SHA-256) and receives
`MATCH_START {matchId, playerId, token}` as JSON. The client stores
`{matchId, playerId, token, serverUrl, savedAt}` in localStorage, then receives binary `MATCH_INIT`
followed by `FULL_SYNC` and a `SNAPSHOT` every 2 ticks (10 Hz).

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
| header | tick (varuint delta), ack seq, phase, clocks, night, winner, changed top-level scalars only |
| players | changed rows only (alive, placement, connected) |
| units, structures, ghosts, pickups | `leave` ids, then `enter` records (all fields), then `update` records: id + field bitmask + changed fields. Positions are zigzag deltas from the previous value. |
| projectiles | full set each frame (they are short-lived): enter/leave + position deltas |
| fog | when it changed: run-length list over tiles whose state changed (skip, run, 2-bit states) |
| buildable / severed | when changed: XOR against the previous bitset, run-length coded |
| tilePatches | varint list |
| events | value codec list |
| you (private) | top-level keys whose value changed, value-coded; `buildables` diffs per entry |

## 6. Interest management (§21.5)

`net/view.ts` `buildView` is the only source of what a client may know: own entities, entities on tiles
its team sees now, ghosts of structures it saw, its own private state. The snapshotter only encodes
`buildView` output, so the codec cannot add knowledge. The **no-leak test** decodes every frame sent to
every client in a bot match and asserts that each unit, structure, projectile and pickup in it is either
the client's own or allied, or visible to the client's team at that tick (ghosts must match a structure
the team has seen).

## 7. Disconnects and reconnection (§22.4)

- A dropped socket marks the player `connected: false` (everyone sees LINK LOST). The match keeps
  running: queues continue, units finish their orders, and the commander goes on **Autopilot** (flies
  home, hovers by the Core with Assist on, shoots what comes near).
- After the Caretaker delay (3 min) a defensive **Caretaker** keeps turrets and repairs running. After
  the Abandon delay (10 min, FFA) the player is **Abandoned**: production stops, the Core stays
  killable. Teams: after 60 s teammates may take control of the base (M3, with team play).
- The client reconnects with backoff 0.5 s, 1 s, 2 s, 4 s, then every 5 s behind a "Reconnecting…"
  overlay, sending `REJOIN {matchId, playerId, token}` after HELLO. The server answers `MATCH_INIT` +
  `FULL_SYNC` (explored fog, visible entities, the full private state with control groups and camera,
  the last 50 chat lines, active alerts), then deltas. Target: in control again < 3 s.
- Reopening the site shows a **Rejoin match** banner while a stored token is under 10 minutes old.
- **Handoff:** `HANDOFF_CREATE` returns a 6-character code valid for 2 minutes; `HANDOFF_CLAIM {code}` on
  another device takes the seat and closes the old socket (code 4001).

## 8. Persistence and redeploys (§22.4, §22.5)

- Every 15 s (`MATCH_SNAPSHOT_INTERVAL_S`) the worker writes a **match snapshot**: the whole `World`,
  including its caches, and every bot's state, with `v8.serialize`, then gzip. The PRNG streams and nav
  heaps get their prototypes back on restore. Measured: 8–11 MB raw, 0.2–0.7 MB gzipped for a 4-player
  sandbox; a restored world continues with identical checksums.
- Between snapshots the worker appends every applied **human** command to `match:<id>:log` as
  `(tick, player, command)`. Bots aren't logged: their restored state reproduces their commands.
- **Leases:** `SET match:<id>:lease <instance> NX PX 30000`, renewed every 10 s; only the lease holder
  runs a match.
- **SIGTERM:** stop accepting lobbies and matches → pause each match → write a final snapshot → release
  the lease → send `SERVER_MOVING` → close sockets with 1012. `/healthz` turns 503 at once.
- **Startup:** for every match in Redis without a live lease: take the lease, restore the snapshot, replay
  the log up to the last logged tick (bots run normally), then accept REJOINs. `/healthz` returns 200
  only after that.

## 9. Message catalog

JSON (text frames):

| Client → server | Server → client |
|---|---|
| `HELLO`, `PONG` | `WELCOME`, `VERSION_MISMATCH`, `PING`, `ERROR {code, msg}` |
| `LOBBY_LIST`, `LOBBY_CREATE`, `LOBBY_JOIN`, `LOBBY_LEAVE`, `LOBBY_SLOT`, `LOBBY_READY`, `LOBBY_CHAT`, `LOBBY_HOST` | `LOBBY_LIST`, `LOBBY_STATE`, `LOBBY_CHAT`, `LOBBY_LEFT` |
| `REJOIN`, `HANDOFF_CREATE`, `HANDOFF_CLAIM`, `LEAVE_MATCH` | `MATCH_START`, `HANDOFF_CODE`, `SERVER_MOVING`, `MATCH_END` |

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
