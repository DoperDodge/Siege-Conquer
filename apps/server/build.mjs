// Bundles the server (and the TypeScript-source shared package) into dist/ with esbuild (§22.5).
import { build } from 'esbuild';
import { existsSync } from 'node:fs';

const external = ['express', 'ws', 'redis', 'ioredis', 'pg', 'bufferutil', 'utf-8-validate'];
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external,
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
};

await build({ ...common, entryPoints: ['src/index.ts'], outfile: 'dist/index.js' });
if (existsSync('src/match/worker.ts')) {
  await build({ ...common, entryPoints: ['src/match/worker.ts'], outfile: 'dist/match-worker.js' });
}
console.log('server built');
