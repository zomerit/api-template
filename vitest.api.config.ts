import { defineConfig } from 'vitest/config'
import path from 'path'

// The api contract layer (RFC 0039 §4). These suites drive a *live* api over HTTP against a
// fresh test database, so they only ever run through scripts/test-api.sh (`npm run test:api`),
// never plain `npm test` — vitest.config.ts excludes them.
//
// The two patterns are the platform's own api-layer mapping: a suite under `tests/` is the
// canonical location, and a `*.test.ts` at the feature root counts as this layer too (the
// api's unit tests live under `lib/`, so a test one directory too high is a contract test).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/features/*/tests/**/*.test.ts', 'src/features/*/*.test.ts'],
    exclude: ['**/node_modules/**'],
  },
  resolve: {
    alias: {
      '@internal': path.resolve(__dirname, 'src/_internal'),
      '@': path.resolve(__dirname, 'src'),
    },
  },
})
