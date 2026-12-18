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
  /** Chat token bucket: 1/s with a burst of 3. */
  chatRatePerSec: 1,
  chatBurst: 3,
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
  /** Lobby names and player nicknames (characters). */
  maxLobbyNameChars: 32,
  maxNameChars: 16,
  /** Open lobbies are kept this long without any member, then closed. */
  emptyLobbyTtlMs: 60_000,
  /** Persistence (§22.4–22.5): snapshot interval, lease TTL and renewal, command-log flush. */
  matchSnapshotIntervalSec: 15,
  leaseTtlMs: 30_000,
  leaseRenewMs: 10_000,
  commandLogFlushMs: 250,
  /** Ended matches are kept in the store this long (results screen, late rejoins). */
  endedMatchTtlSec: 600,
} as const;
