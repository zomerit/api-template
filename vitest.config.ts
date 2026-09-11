import { defineConfig } from 'vitest/config'
import path from 'path'

// Test harness (RFC 0039 §4): unit tests colocated in `src/**/lib`, api contract tests
// in `src/features/<name>/tests/` (those need `npm run test:api`, which boots a live api
// against a fresh test database).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // `npm test` is the unit layer only. The contract suites need the live api that
    // `npm run test:api` boots, so here they could only fail with ECONNREFUSED — and a unit
    // run that silently skipped them read as proof they passed. vitest.api.config.ts runs them.
    exclude: ['src/features/*/tests/**', '**/node_modules/**'],
  },
  resolve: {
    alias: {
      '@internal': path.resolve(__dirname, 'src/_internal'),
      '@': path.resolve(__dirname, 'src'),
    },
  },
})
