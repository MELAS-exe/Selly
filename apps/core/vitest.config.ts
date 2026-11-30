import { defineConfig } from 'vitest/config';

// In-process PostgreSQL (PGlite) starts slowly on a busy machine: the default 5 s per test is too tight.
export default defineConfig({
  // Each test file boots its own PGlite: two at a time keeps them from starving each other.
  test: { testTimeout: 20_000, hookTimeout: 120_000, maxWorkers: 2 },
});
