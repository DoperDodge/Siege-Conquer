// Browser bundle entry: exposes the reference match to a Playwright page.
import { parityRun } from './match';

(globalThis as unknown as { __fallpointParity: typeof parityRun }).__fallpointParity = parityRun;
