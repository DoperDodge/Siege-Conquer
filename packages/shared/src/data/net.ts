// Networking numbers (§22). The protocol and its frames are in src/net/; the server and client
// read their timings and limits from here.

export const NET = {
  /** Server → client PING interval; a client silent this long after a ping is disconnected (§22.2). */
  pingIntervalMs: 2000,
  pingTimeoutMs: 6000,
  /** Snapshots every N ticks: 2 = 10 Hz at 20 ticks/s; weak connections drop to 5 Hz (§22.6). */
  snapshotEveryTicks: 2,
  weakSnapshotEveryTicks: 4,
  /** A connection whose socket buffer holds more than this many bytes counts as weak. */
  weakBufferedBytes: 64 * 1024,
  /** Beyond this many buffered bytes the connection is dropped (the client reconnects with FULL_SYNC). */
  maxBufferedBytes: 1024 * 1024,
  /** Command token bucket per client: 30/s, burst 60 (§22.2). */
  cmdRatePerSec: 30,
  cmdBurst: 60,
  /** Chat token bucket: 1/s with a burst of 3 (chat lines and map pings, in and out of matches). */
  chatRatePerSec: 1,
  chatBurst: 3,
  /**
   * The commander stick and camera reports have their own bucket: a client may send one every tick. Excess
   * inputs are dropped quietly (the next one carries the same state), never counted as abuse.
   */
  cmdrRatePerSec: 20,
  cmdrBurst: 40,
  /** One strike is forgiven this often. */
  strikeDecayMs: 5000,
  /** A new connection must send HELLO this soon. */
  helloTimeoutMs: 10_000,
  /** Handoff claims and lobby joins a connection may try per minute (codes can't be guessed by brute force). */
  codeAttemptsPerMin: 10,
  /** Invalid frames or commands before a warning, and before a kick. */
  strikesWarn: 10,
  strikesKick: 30,
  /** Largest client → server frame (bytes). */
  maxClientFrameBytes: 16 * 1024,
  /** Largest JSON text frame (bytes). */
  maxTextFrameBytes: 8 * 1024,
  /** Commands in one CMD frame. */
  maxCommandsPerFrame: 32,
  /** Entity ids in one command (selections). */
  maxIdsPerCommand: 512,
  /** Structure plans in one plan_add (drag-placed walls). */
  maxPlansPerCommand: 64,
  /** Chat line length (characters) and history kept for rejoins (§22.4 "last 50 chat lines"). */
  maxChatChars: 200,
  chatHistory: 50,
  /** Alerts resent on rejoin if they are younger than this (§22.4 "active alerts"). */
  rejoinAlertSec: 15,
  /** Client reconnect backoff (§22.4): 0.5, 1, 2, 4 s, then every 5 s. */
  reconnectBackoffMs: [500, 1000, 2000, 4000, 5000],
  /**
   * While waiting out a backoff step longer than this, the client probes /healthz this often and reconnects as soon
   * as it answers, so a player whose network returns is back in control within ~1–2 s (M2 ✅: < 3 s), not up to 5.
   */
  reconnectProbeMs: 1000,
  /** Client-side send budgets, a little under the server's buckets so jitter never makes the server drop input. */
  clientCmdRatePerSec: 28,
  clientCmdBurst: 50,
  clientStickRatePerSec: 18,
  clientStickBurst: 6,
  clientChatRatePerSec: 0.9,
  clientChatBurst: 3,
  /** A stored rejoin token is offered (Rejoin banner) and auto-used this long after the disconnect. */
  rejoinWindowMs: 10 * 60 * 1000,
  /** Handoff codes: 6 characters, valid 2 minutes (§22.4). */
  handoffTtlMs: 2 * 60 * 1000,
  /** Lobby and handoff code alphabet: no 0/O/1/I/L (§22.3). */
  codeAlphabet: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
  codeLength: 6,
  /** Ready check (§22.3): countdown once all humans are ready; host force-start after this long with ≥ 2 ready. */
  readyCountdownMs: 5000,
  forceStartAfterMs: 30_000,
  forceStartMinReady: 2,
  /**
   * Quick Play (§22.3): a queue per mode fills one lobby to its target size; this long after it opened the lobby
   * starts anyway, with Normal bots in the empty slots.
   */
  quickPlayFillMs: 60_000,
  /** Lobby names and player nicknames (characters). */
  maxLobbyNameChars: 32,
  maxNameChars: 16,
  /** Open lobbies are kept this long without any member, then closed. */
  emptyLobbyTtlMs: 60_000,
  /** A lobby that opens again for a rematch (§3.3) keeps the slots of the players still at the results this long. */
  rematchHoldMs: 60_000,
  /** Persistence (§22.4–22.5): snapshot interval, lease TTL and renewal, command-log flush. */
  matchSnapshotIntervalSec: 15,
  leaseTtlMs: 30_000,
  leaseRenewMs: 10_000,
  commandLogFlushMs: 250,
  /**
   * Players who are out watch others with the lobby's delay (§13.10) in a second copy of the match, started from a kept
   * snapshot when somebody looks. It catches up by this many extra ticks per tick and goes once nobody looked for this long.
   */
  pastCatchUpTicks: 4,
  pastKeepSec: 30,
  /** LOADING (§3): a new match waits this long for the slowest player's client before its clock starts. */
  loadingMaxMs: 15_000,
  /** Ended matches are kept in the store this long (results screen, late rejoins). */
  endedMatchTtlSec: 600,
  /** A seated human who hasn't connected this long after the match starts or is restored is marked offline. */
  joinGraceMs: 10_000,
  /** An ended match keeps running (post-match chat and stats) until its humans leave or this much time passes. */
  endedLingerMs: 5 * 60_000,
  /** A lobby member whose socket dropped keeps their slot this long. */
  lobbyMemberGraceMs: 30_000,
  /** Guest sessions (nickname, lobby seat, current match) are kept this long after their last use. */
  sessionTtlMs: 7 * 24 * 3600_000,
  /** A REJOIN for a match another instance still holds waits this long for the lease (redeploy overlap). */
  leaseWaitMs: 8_000,
} as const;
