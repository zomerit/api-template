import { defineConfig } from 'vitest/config'
import path from 'path'

// Test harness (RFC 0039 §4): unit tests colocated in `src/**/lib`, api contract tests
// in `src/features/<name>/tests/` (those need `npm run test:api`, which boots a live api
// against a fresh test database).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@internal': path.resolve(__dirname, 'src/_internal'),
      '@': path.resolve(__dirname, 'src'),
    },
  },
})
