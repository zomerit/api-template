import { execSync } from 'child_process'
import { readFileSync } from 'fs'
import { defineConfig } from 'tsup'

const packageJson = JSON.parse(readFileSync('./package.json', 'utf8')) as {
  version: string
}

export default defineConfig({
  entry: ['src/index.ts', 'src/lambda.ts'],
  splitting: false,
  sourcemap: true,
  clean: true,
  outDir: 'dist',
  define: {
    // esbuild `define` values must be valid JS literals
    __VERSION__: JSON.stringify(packageJson.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __COMMIT_HASH__: JSON.stringify(execSync('git rev-parse HEAD').toString().trim()),
  },
})
