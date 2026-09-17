import { execSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { defineConfig, type Options } from 'tsup'

const packageJson = JSON.parse(readFileSync('./package.json', 'utf8')) as {
  version: string
}

/** The commit being built — `unknown` outside a git checkout (a CI artifact, a Docker context). */
function commitHash(): string {
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return 'unknown'
  }
}

/**
 * `_internal/app/lambda.ts` dispatches background jobs through the project's `src/features/jobs`.
 * A project without that folder gets an empty stand-in, so its Lambda bundle still builds — it
 * simply has no jobs to run.
 */
function optionalJobsModule(): NonNullable<Options['esbuildPlugins']> {
  if (existsSync('src/features/jobs')) return []
  return [
    {
      name: 'optional-jobs-module',
      setup(build) {
        build.onResolve({ filter: /^@\/features\/jobs$/ }, () => ({ path: 'jobs', namespace: 'optional-jobs' }))
        build.onLoad({ filter: /.*/, namespace: 'optional-jobs' }, () => ({
          contents: 'export const isJobEvent = () => false\nexport const handleJobEvent = async () => {}\n',
          loader: 'ts',
        }))
      },
    },
  ]
}

export default defineConfig({
  entry: ['src/index.ts', 'src/lambda.ts'],
  splitting: false,
  sourcemap: true,
  clean: true,
  outDir: 'dist',
  esbuildPlugins: optionalJobsModule(),
  define: {
    // esbuild `define` values must be valid JS literals
    __VERSION__: JSON.stringify(packageJson.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __COMMIT_HASH__: JSON.stringify(commitHash()),
  },
})
