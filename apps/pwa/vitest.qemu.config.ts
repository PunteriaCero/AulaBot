import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['qemu-tests/**/*.integration.test.mjs'],
    environment: 'node',
    hookTimeout: 30_000,
    testTimeout: 10_000,
  },
});
