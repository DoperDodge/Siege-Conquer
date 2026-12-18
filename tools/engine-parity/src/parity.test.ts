// §25.1 Determinism: "Also Node vs browser (Playwright) to catch engine differences." The same bot match runs
// in Node and in headless Chromium (bundled with esbuild, as the client ships it); every 100-tick checksum must
// match. Engine differences that would break this: float math leaking into the sim, Map/Set or sort-order
// assumptions, string collation, typed-array quirks.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHECKSUM_EVERY, TICK_RATE } from '@fallpoint/shared';
import { parityRun, type ParityRun } from './match';

const SEED = 1234;
/** Twenty minutes of game time, like the Node determinism test: grace, expansion, waves and fights. */
const TICKS = 20 * 60 * TICK_RATE;

async function bundle(): Promise<string> {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('./browser-entry.ts', import.meta.url))],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    logLevel: 'silent',
  });
  return out.outputFiles[0].text;
}

describe('engine parity (§25.1)', () => {
  it('a bot match gives identical checksums in Node and in Chromium', { timeout: 600_000 }, async () => {
    const { chromium } = await import('playwright');
    const code = await bundle();
    const browser = await chromium.launch();
    let web: ParityRun;
    try {
      const page = await browser.newPage();
      await page.addScriptTag({ content: code });
      web = await page.evaluate(
        ([seed, ticks]) => (globalThis as unknown as { __fallpointParity: (s: number, t: number) => ParityRun }).__fallpointParity(seed, ticks),
        [SEED, TICKS] as const,
      );
    } finally {
      await browser.close();
    }
    const node = parityRun(SEED, TICKS);
    expect(node.checksums.length).toBe(TICKS / CHECKSUM_EVERY);
    const first = node.checksums.findIndex((c, i) => c !== web.checksums[i]);
    if (first >= 0) expect.fail(`Node and Chromium diverge at tick ${(first + 1) * CHECKSUM_EVERY}: ${node.checksums[first]} vs ${web.checksums[first]}`);
    expect(web.checksums.length).toBe(node.checksums.length);
    expect(web).toEqual(node);
    // Not vacuous: the bots built, fought and gave plenty of orders.
    expect(node.commands).toBeGreaterThan(200);
    expect(node.units).toBeGreaterThan(30);
    expect(node.kills).toBeGreaterThan(0);
  });
});
