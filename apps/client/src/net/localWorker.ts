// Module Web Worker hosting an offline skirmish (§21.1 "offline skirmish (browser worker)").
// Created by LocalTransport with: new Worker(new URL('./localWorker.ts', import.meta.url), { type: 'module' }).
import '@fallpoint/shared';
import type { FromWorker, ToWorker } from './protocol';
import { LocalMatchRunner } from './runner';

const scope = self as unknown as {
  postMessage(msg: FromWorker, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  close(): void;
};

let runner: LocalMatchRunner | null = null;

scope.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  if (msg.t === 'START') {
    runner?.stop();
    try {
      runner = new LocalMatchRunner(msg.config, (out, transfer) => scope.postMessage(out, transfer));
      runner.start();
    } catch (err) {
      const error = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
      scope.postMessage({ t: 'STATUS', status: { paused: true, speed: 1, tickMs: 50, tick: 0, error } }, []);
    }
    return;
  }
  runner?.handle(msg);
  if (msg.t === 'STOP') {
    runner = null;
    scope.close();
  }
};
