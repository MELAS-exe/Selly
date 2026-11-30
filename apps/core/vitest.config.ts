import { defineConfig } from 'vitest/config';

// In-process PostgreSQL (PGlite) starts slowly on a busy machine: the default 5 s per test is too tight.
export default defineConfig({
  test: { testTimeout: 20_000, hookTimeout: 60_000 },
});
