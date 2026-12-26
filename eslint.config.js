// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

/** Determinism bans for the simulation (§21.3 / §28): no Math.random, no float trig, no wall clock. */
const DETERMINISM_BANS = {
  'no-restricted-properties': [
    'error',
    { object: 'Math', property: 'random', message: 'Use the seeded PRNG (math/prng.ts) inside the sim.' },
    { object: 'Math', property: 'sin', message: 'Use trig tables (math/trig.ts) inside the sim.' },
    { object: 'Math', property: 'cos', message: 'Use trig tables (math/trig.ts) inside the sim.' },
    { object: 'Math', property: 'tan', message: 'Use trig tables (math/trig.ts) inside the sim.' },
    { object: 'Math', property: 'atan2', message: 'Use atan2Int (math/trig.ts) inside the sim.' },
    { object: 'Math', property: 'atan', message: 'Use atan2Int (math/trig.ts) inside the sim.' },
    { object: 'Math', property: 'sqrt', message: 'Use isqrt (math/fixed.ts) inside the sim.' },
    { object: 'Math', property: 'hypot', message: 'Use isqrt (math/fixed.ts) inside the sim.' },
    { object: 'Math', property: 'pow', message: 'Avoid float pow inside the sim.' },
    { object: 'Math', property: 'exp', message: 'Avoid float exp inside the sim.' },
    { object: 'Math', property: 'log', message: 'Avoid float log inside the sim.' },
    { object: 'Date', property: 'now', message: 'No wall clock inside the sim; use world.tick.' },
    { object: 'performance', property: 'now', message: 'No wall clock inside the sim; use world.tick.' },
  ],
  'no-restricted-globals': [
    'error',
    { name: 'Date', message: 'No wall clock inside the sim.' },
    { name: 'performance', message: 'No wall clock inside the sim.' },
  ],
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**', 'assets/**', '**/*.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-constant-condition': ['error', { checkLoops: false }],
      'prefer-const': 'warn',
    },
  },
  {
    files: [
      'packages/shared/src/sim/**/*.ts',
      'packages/shared/src/math/**/*.ts',
      'packages/shared/src/mapgen/**/*.ts',
      'packages/shared/src/ai/**/*.ts', // bots think inside the sim's tick (determinism test, §25.1)
    ],
    ignores: ['**/*.test.ts', 'packages/shared/src/math/tables.gen.ts'],
    rules: DETERMINISM_BANS,
  },
);
