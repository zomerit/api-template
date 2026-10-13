import { execSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { defineConfig, type Options } from 'tsup'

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

/**
 * Dependencies installed from a local folder (`file:../x`). The Docker image copies only this app's
 * `package.json` and `dist`, so a sibling folder never reaches it — bundle them in instead of
 * leaving a `require` that fails at boot.
 */
function localPackages(): string[] {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.optionalDependencies }
  return Object.keys(deps).filter((name) => deps[name].startsWith('file:'))
}

export default defineConfig({
  entry: ['src/index.ts', 'src/lambda.ts'],
  splitting: false,
  sourcemap: true,
  clean: true,
  outDir: 'dist',
  noExternal: localPackages(),
  esbuildPlugins: optionalJobsModule(),
  define: {
    // esbuild `define` values must be valid JS literals. The build's version is its commit —
    // package.json's `version` is never bumped, so it would say nothing about what is running.
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __COMMIT_HASH__: JSON.stringify(commitHash()),
    // The access model (RFC 0112) reads this, not the file: the deployed server has `dist/`, not `src/`.
    __ACCESS_JSON__: JSON.stringify(existsSync('src/access.json') ? readFileSync('src/access.json', 'utf8') : ''),
    // The services this app uses (RFC 0127), baked for the same reason. '' = legacy mode.
    __SERVICES_JSON__: JSON.stringify(existsSync('src/services.json') ? readFileSync('src/services.json', 'utf8') : ''),
  },
})
