import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    restoreMocks: true,
    // Leave capacity for the CLI clients and package builds spawned by integration tests.
    maxWorkers: process.platform === 'win32' ? 2 : 4,
  },
})
