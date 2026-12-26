import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          globalSetup: ['tests/helpers/global-setup.ts'],
          testTimeout: 20_000,
          // The default of one second is less than some tests' balls need on a busy machine.
          expect: { poll: { timeout: 8000 } },
          hookTimeout: 30_000,
        },
      },
    ],
    // Each integration file owns its own database, so files can run side by side.
    // Three workers keeps an 8 GB laptop responsive.
    maxWorkers: 3,
  },
});
