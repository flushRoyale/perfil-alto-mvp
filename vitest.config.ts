// Vitest configuration (§21.1, §21.6). Projects: `unit` (npm test) and `e2e` (npm run test:e2e).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Hono JSX for .tsx files (same settings as tsconfig.json).
  oxc: { jsx: { runtime: 'automatic', importSource: 'hono/jsx' } },
  test: {
    pool: 'forks',
    fileParallelism: true,
    // Each worker holds several PGlite (WASM) databases (~0.5-1 GB): half the CPUs keeps a 16 GB laptop out of swap.
    // Override with VITEST_MAX_WORKERS=<n>.
    maxWorkers: process.env.VITEST_MAX_WORKERS ? Number(process.env.VITEST_MAX_WORKERS) : '50%',
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: { NODE_ENV: 'test' },
    // test:e2e has no suites until Phase C; run-module-tests.ts validates the module key itself.
    passWithNoTests: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: [
            'test/foundation/**/*.test.{ts,tsx}',
            'test/harness/**/*.test.{ts,tsx}',
            'test/nonneg/**/*.test.{ts,tsx}',
            'src/**/*.test.{ts,tsx}',
          ],
          exclude: ['test/foundation/tools.test.ts'],
        },
      },
      {
        // The tools end to end (setup, gates, backup, drill, release, rotation, audit:verify on on-disk PGlite in a temp
        // VAR_DIR) peaks at ~2.7 GB in one worker: `npm test` runs it after the parallel unit project, never beside it.
        extends: true,
        test: { name: 'tools', include: ['test/foundation/tools.test.ts'], fileParallelism: false },
      },
      {
        extends: true,
        test: { name: 'e2e', include: ['test/e2e/**/*.test.{ts,tsx}'] },
      },
    ],
  },
});
