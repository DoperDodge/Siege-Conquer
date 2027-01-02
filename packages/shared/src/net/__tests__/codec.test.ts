// Wire codec tests (§25.1 "protocol tests: encode/decode round-trips and fuzzing").
import { describe, expect, it } from 'vitest';
import { attachBots } from '../../ai/runner';
import { defaultSettings } from '../../sim/settings';
import { Sim } from '../../sim/sim';
import type { Command } from '../../sim/commands';
import { Rng } from '../../math/prng';
import { buildMatchInfo, buildView, createViewerState, filterEvents, resyncViewer, type ViewEvent, type ViewSnapshot } from '../view';
import { Reader, WireError, Writer, utf8Length } from '../wire';
import { StringTable, deepEqual, readDelta, readValue, writeDelta, writeValue } from '../values';
import { SnapshotDecoder, SnapshotEncoder } from '../snapshot';
import { MSG, decodeCommands, encodeCommands } from '../protocol';
import { buildMatchInit, decodeMatchInit, encodeMatchInit, expandMatchInfo, initialLayers } from '../matchinit';

// Host globals (packages/shared has no DOM or Node typings).
declare const console: { log(...args: unknown[]): void };
declare class TextEncoder {
  encode(s: string): Uint8Array;
}
declare function structuredClone<T>(v: T): T;

/** −0 → 0 everywhere (integer fields decode −0 as 0, which is the same number to every consumer). */
function canon(v: unknown): unknown {
  if (typeof v === 'number') return Object.is(v, -0) ? 0 : v;
  if (v === null || typeof v !== 'object' || v instanceof Uint8Array) return v;
  if (Array.isArray(v)) return v.map(canon);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = canon(x);
  return out;
}

function botMatch(seed: number): Sim {
  const sim = new Sim({
    seed,
    mapId: 'sandbox',
    settings: defaultSettings({ skipDrop: true, mapId: 'sandbox', maxPlayers: 4 }),
    players: [
      { id: 0, name: 'Red', faction: 'bulwark', team: 0, color: 0, isBot: true, botLevel: 'hard' },
      { id: 1, name: 'Blue', faction: 'voltwrights', team: 1, color: 1, isBot: true, botLevel: 'normal' },
      { id: 2, name: 'Green', faction: 'plunder', team: 2, color: 2, isBot: true, botLevel: 'easy' },
      { id: 3, name: 'Gold', faction: 'brood', team: 3, color: 3, isBot: true, botLevel: 'brutal' },
    ],
  });
  attachBots(sim);
  return sim;
}

describe('wire primitives', () => {
  it('round-trips varints at the edges', () => {
    const u = [0, 1, 127, 128, 255, 16383, 16384, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 45 + 7, Number.MAX_SAFE_INTEGER];
    const s = [0, -1, 1, -64, 64, -65, 2 ** 31, -(2 ** 31), 2 ** 40, -(2 ** 40), 2 ** 51, -(2 ** 51)];
    const w = new Writer(4);
    for (const v of u) w.varuint(v);
    for (const v of s) w.varint(v);
    const r = new Reader(w.finish());
    for (const v of u) expect(r.varuint()).toBe(v);
    for (const v of s) expect(r.varint()).toBe(v);
    expect(r.done).toBe(true);
  });

  it('rejects out-of-range integers', () => {
    const w = new Writer();
    for (const v of [-1, 0.5, NaN, Infinity, 2 ** 53]) expect(() => w.varuint(v)).toThrow(WireError);
    // 9 continuation bytes, and a varint past 2^53
    expect(() => new Reader(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01])).varuint()).toThrow(WireError);
    expect(() => new Reader(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f])).varuint()).toThrow(WireError);
    expect(() => new Reader(new Uint8Array([0x80])).varuint()).toThrow(WireError);
  });

  it('round-trips UTF-8 like TextEncoder', () => {
    const strings = ['', 'hello', 'héllo wörld', '日本語のチャット', 'emoji 🚀🔥 ok', '\u0000\u007f\u0080\u07ff\u0800\uffff', 'a'.repeat(5000)];
    for (const s of strings) {
      const w = new Writer();
      w.str(s);
      const bytes = w.finish();
      expect(bytes.length - (s.length > 127 ? 2 : 1)).toBe(utf8Length(s));
      expect(new Reader(bytes).str()).toBe(s);
      expect(Array.from(bytes.subarray(bytes.length - utf8Length(s)))).toEqual(Array.from(new TextEncoder().encode(s)));
    }
    // Lone surrogates become U+FFFD, as with TextEncoder.
    const w = new Writer();
    w.str('a\ud800b\udc00');
    expect(new Reader(w.finish()).str()).toBe('a\ufffdb\ufffd');
    // Invalid UTF-8 decodes to U+FFFD instead of throwing.
    const bad = new Writer();
    bad.varuint(4);
    bad.raw(new Uint8Array([0xc3, 0x28, 0xed, 0xa0]));
    expect(new Reader(bad.finish()).str()).toBe('\ufffd(\ufffd\ufffd');
  });
});

describe('value codec', () => {
  it('round-trips JSON-like values with interning', () => {
    const table = new StringTable();
    const value = {
      t: 'move',
      units: [1, 2, 300, 70000],
      neg: [-1, -224, -(2 ** 40)],
      f: [0.5, -0, NaN, Infinity],
      s: ['war_factory', 'war_factory', 'hello there', ''],
      nested: { a: { b: { c: [true, false, null] } } },
      bytes: new Uint8Array([1, 2, 3]),
      skip: undefined,
    };
    const w = new Writer();
    writeValue(w, value, table);
    writeValue(w, value, table); // second time: interned refs
    const bytes = w.finish();
    const rt = new StringTable();
    const r = new Reader(bytes);
    const a = readValue(r, rt) as Record<string, unknown>;
    const b = readValue(r, rt);
    expect(r.done).toBe(true);
    expect(a).toEqual(b);
    expect(Object.is((a.f as number[])[1], -0)).toBe(true);
    expect(Number.isNaN((a.f as number[])[2])).toBe(true);
    expect(deepEqual(a, value)).toBe(true);
    expect('skip' in a).toBe(false);
    expect(rt.size).toBe(table.size);
  });

  it('refuses unsupported values and forbidden keys', () => {
    const w = new Writer();
    expect(() => writeValue(w, new Map(), null)).toThrow(WireError);
    expect(() => writeValue(w, () => 1, null)).toThrow(WireError);
    expect(() => writeValue(w, 10n, null)).toThrow(WireError);
    const deep: unknown[] = [];
    let cur = deep;
    for (let i = 0; i < 40; i++) {
      const next: unknown[] = [];
      cur.push(next);
      cur = next;
    }
    expect(() => writeValue(new Writer(), deep, null)).toThrow(WireError);
    // {"__proto__": 1}
    const p = new Writer();
    p.u8(11);
    p.varuint(1);
    p.u8(7);
    p.str('__proto__');
    p.u8(33);
    expect(() => readValue(new Reader(p.finish()), null)).toThrow(WireError);
  });

  it('caps the string table on the decoding side', () => {
    const enc = new StringTable(1000);
    const w = new Writer();
    writeValue(w, Array.from({ length: 20 }, (_, i) => `id_${i}`), enc);
    expect(() => readValue(new Reader(w.finish()), new StringTable(10))).toThrow(WireError);
  });

  it('patches values with structural deltas', () => {
    const rng = Rng.stream(7, 'delta');
    const rand = (n: number) => rng.int(n);
    const make = (): Record<string, unknown> => ({
      cash: 120000,
      rates: { copper: 10, iron: -3 },
      list: Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, n: i, on: i % 2 === 0, why: null as string | null })),
      groups: [[1, 2], [], [3]],
      maybe: null as unknown,
    });
    let prev = make();
    for (let step = 0; step < 300; step++) {
      const cur = structuredClone(prev) as Record<string, any>;
      switch (rand(8)) {
        case 0:
          cur.cash += rand(5000) - 2500;
          break;
        case 1:
          cur.rates.copper = rand(100) - 50;
          delete cur.rates.iron;
          break;
        case 2:
          cur.list[rand(12)].n += 1;
          break;
        case 3:
          cur.list[rand(12)].why = rand(2) ? 'Requires Barracks' : null;
          break;
        case 4:
          cur.groups[rand(3)] = [rand(100), rand(100)];
          break;
        case 5:
          cur.maybe = rand(2) ? { toTier: 2, progress: rand(1000) } : null;
          break;
        case 6:
          cur.list.push({ id: 'x', n: 0, on: false, why: null });
          break;
        default:
          cur.rates.iron = -0;
      }
      if (deepEqual(prev, cur)) continue;
      const w = new Writer();
      writeDelta(w, prev, cur, new StringTable());
      const got = readDelta(new Reader(w.finish()), prev, new StringTable());
      expect(deepEqual(got, cur)).toBe(true);
      prev = cur;
    }
  });
});

describe('snapshot codec', () => {
  it('reproduces every view of a 4-bot match exactly, for every player, at 10 Hz', () => {
    const sim = botMatch(4242);
    const w = sim.world;
    const viewers = w.players.map((p) => createViewerState(w, p.id));
    const encoders = w.players.map(() => new SnapshotEncoder());
    const decoders = w.players.map(() => new SnapshotDecoder());
    const carried: ViewEvent[][] = w.players.map(() => []);
    const bytes = w.players.map(() => [] as number[]);
    let frames = 0;
    const TICKS = 4000; // 200 s: grace, build-up and the first fights
    for (let i = 1; i <= TICKS; i++) {
      const events = sim.step();
      for (const p of w.players) {
        const evs = filterEvents(w, p.id, p.team, events);
        if (i % 2 === 1) {
          carried[p.id].push(...evs);
          continue;
        }
        // A forced FULL_SYNC partway through (a reconnect).
        if (i === 2000 && p.id === 1) {
          resyncViewer(viewers[1]);
          encoders[1].reset();
        }
        const view: ViewSnapshot = buildView(w, p.id, viewers[p.id]);
        if (carried[p.id].length) view.events = carried[p.id].concat(view.events);
        carried[p.id] = [];
        const frame = encoders[p.id].encode(view, i);
        const got = decoders[p.id].decode(frame.bytes);
        expect(got.ack).toBe(i);
        expect(got.full).toBe(frame.full);
        // Exact comparison with the codec's own deepEqual (fast); toEqual only to print the difference.
        const a = canon(got.view);
        const b = canon(view);
        if (!deepEqual(a, b)) expect(a).toEqual(b);
        bytes[p.id].push(frame.bytes.length);
        frames++;
      }
    }
    expect(frames).toBe(4 * (TICKS / 2));
    expect(w.units.size).toBeGreaterThan(20);
    // Bandwidth (§22.6: 8–20 KB/s per client at 10 Hz), steady state after the first frame.
    const report: string[] = [];
    for (const [pid, b] of bytes.entries()) {
      const steady = b.slice(1);
      const avg = steady.reduce((a, x) => a + x, 0) / steady.length;
      const kbps = (avg * 10) / 1024;
      report.push(`p${pid}: first ${b[0]} B, avg ${avg.toFixed(0)} B, max ${Math.max(...steady)} B, ${kbps.toFixed(2)} KB/s`);
      expect(kbps).toBeLessThan(20);
    }
    console.log(`snapshot bandwidth (${w.units.size} units, ${w.structures.size} structures):\n  ${report.join('\n  ')}`);
  });

  it('brings every field of a unit and of a building across, whole and as a change', () => {
    const sim = botMatch(7);
    const w = sim.world;
    sim.step();
    sim.step();
    const view = buildView(w, 0, createViewerState(w, 0));
    /** Another value of the same kind. */
    const other = (x: unknown): unknown => (typeof x === 'number' ? x + 7 : typeof x === 'string' ? `${x}x` : x === null ? 'x' : Array.isArray(x) ? [...x, 7] : { ...(x as object), x: 7 });
    const changed = <T extends { id: number }>(o: T): T => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, k === 'id' ? x : other(x)])) as unknown as T;
    const [enc, dec] = [new SnapshotEncoder(), new SnapshotDecoder()];
    for (const v of [{ ...view, units: view.units.map(changed), structures: view.structures.map(changed) }, view]) {
      const got = dec.decode(enc.encode(v, 0).bytes).view;
      expect(canon([got.units, got.structures])).toEqual(canon([v.units, v.structures]));
    }
    expect([view.units.length > 0, view.structures.length > 0]).toEqual([true, true]);
  });

  it('decodes a FULL_SYNC mid-stream on a fresh decoder (a reconnecting client)', () => {
    const sim = botMatch(99);
    const w = sim.world;
    const viewer = createViewerState(w, 0);
    const enc = new SnapshotEncoder();
    for (let i = 0; i < 600; i++) {
      sim.step();
      if (i % 2 === 0) enc.encode(buildView(w, 0, viewer), i);
    }
    resyncViewer(viewer);
    enc.reset();
    const view = buildView(w, 0, viewer);
    expect(view.fog).not.toBeNull();
    const frame = enc.encode(view, 77);
    expect(frame.full).toBe(true);
    const dec = new SnapshotDecoder();
    const got = dec.decode(frame.bytes);
    expect(canon(got.view)).toEqual(canon(view));
    // and deltas continue from there
    sim.step();
    sim.step();
    const next = buildView(w, 0, viewer);
    expect(canon(dec.decode(enc.encode(next, 78).bytes).view)).toEqual(canon(next));
  });

  it('refuses a delta without a baseline and recovers on the next FULL_SYNC', () => {
    const sim = botMatch(5);
    const w = sim.world;
    const viewer = createViewerState(w, 2);
    const enc = new SnapshotEncoder();
    enc.encode(buildView(w, 2, viewer), 0);
    sim.step();
    const delta = enc.encode(buildView(w, 2, viewer), 1);
    expect(delta.full).toBe(false);
    const dec = new SnapshotDecoder();
    expect(() => dec.decode(delta.bytes)).toThrow(WireError);
    resyncViewer(viewer);
    enc.reset();
    const v = buildView(w, 2, viewer);
    expect(canon(dec.decode(enc.encode(v, 2).bytes).view)).toEqual(canon(v));
  });

  it('only ever throws WireError on corrupted frames (fuzz)', () => {
    const sim = botMatch(31337);
    const w = sim.world;
    const viewer = createViewerState(w, 3);
    const enc = new SnapshotEncoder();
    const frames: Uint8Array[] = [];
    for (let i = 0; i < 1200; i++) {
      sim.step();
      if (i % 2 === 0) frames.push(enc.encode(buildView(w, 3, viewer), i).bytes);
    }
    const rng = Rng.stream(1, 'fuzz');
    let threw = 0;
    let decoded = 0;
    for (let k = 0; k < 600; k++) {
      // Decode a valid prefix of the stream, then a corrupted frame.
      const dec = new SnapshotDecoder();
      const upto = 1 + rng.int(40);
      for (let i = 0; i < upto; i++) dec.decode(frames[i]);
      const f = frames[upto].slice();
      const mode = rng.int(3);
      if (mode === 0) for (let m = 0; m < 1 + rng.int(4); m++) f[rng.int(f.length)] = rng.int(256);
      const bytes = mode === 1 ? f.subarray(0, rng.int(f.length)) : mode === 2 ? new Uint8Array(Array.from({ length: rng.int(64) }, () => rng.int(256))) : f;
      try {
        dec.decode(bytes);
        decoded++;
      } catch (e) {
        expect(e).toBeInstanceOf(WireError);
        threw++;
      }
    }
    expect(threw).toBeGreaterThan(300);
    expect(threw + decoded).toBe(600);
  });
});

describe('CMD frames', () => {
  it('round-trips command batches', () => {
    const cmds: Command[] = [
      { t: 'move', units: [5, 6, 7], x: 40960, y: 81920, queue: true },
      { t: 'cmdr', fx: -1024, fy: 512, boost: false, fireX: null, fireY: null },
      { t: 'chat', text: 'gg wp 🚀', team: false },
      { t: 'plan_add', plans: [{ def: 'barracks', tx: 10, ty: 12, rot: 0 }] },
    ];
    const frame = encodeCommands(41, cmds);
    expect(frame[0]).toBe(MSG.CMD);
    const got = decodeCommands(frame, 32);
    expect(got.seq).toBe(41);
    expect(got.cmds).toEqual(cmds);
    expect(() => decodeCommands(frame, 3)).toThrow(WireError);
    expect(() => decodeCommands(frame.subarray(0, frame.length - 1), 32)).toThrow(WireError);
  });
});

describe('MATCH_INIT', () => {
  it('regenerates the map from id + seed and applies the viewer\'s tile knowledge', () => {
    const sim = botMatch(8);
    const w = sim.world;
    const viewer = createViewerState(w, 0);
    const initial = initialLayers(w.mapDef.id, w.seed);
    const payload = buildMatchInit(w, 0, viewer, initial, { chat: [], alerts: [] });
    expect(payload.patches).toEqual([]);
    const frame = encodeMatchInit(payload);
    expect(frame.length).toBeLessThan(4096);
    const info = expandMatchInfo(decodeMatchInit(frame));
    expect(info).toEqual(buildMatchInfo(w, 0));
    // A tile the viewer saw change (ore mined out) travels as a patch.
    const tile = initial.ore.findIndex((o) => o !== 0);
    expect(tile).toBeGreaterThanOrEqual(0);
    viewer.knownOre[tile] = 0;
    viewer.knownBucket[tile] = 0;
    const p2 = buildMatchInit(w, 0, viewer, initial, { chat: [{ t: 'chat', from: 1, text: 'hi', team: false }], alerts: [] });
    expect(p2.patches).toEqual([tile, viewer.knownTerrain[tile], 0, 0]);
    const info2 = expandMatchInfo(decodeMatchInit(encodeMatchInit(p2)));
    expect(info2.ore[tile]).toBe(0);
    expect(info2.oreAmount[tile]).toBe(0);
    expect(decodeMatchInit(encodeMatchInit(p2)).chat).toHaveLength(1);
  });
});
