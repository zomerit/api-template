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
 * App files the platform imports when the project has them, and does without otherwise:
 * `src/features/jobs` (the old `job/*` seam), `src/jobs.ts` (Background jobs, RFC 0133),
 * `src/live.ts` (Live updates, RFC 0134), `src/search.ts` (AI search, RFC 0136) and `src/mcp.ts`
 * (AI connectors, RFC 0153). A project
 * without one gets an empty stand-in, so its bundle still builds.
 */
const OPTIONAL_APP_MODULES: { specifier: string; present: () => boolean; stub: string }[] = [
  {
    specifier: '@/features/jobs',
    present: () => existsSync('src/features/jobs'),
    stub: 'export const isJobEvent = () => false\nexport const handleJobEvent = async () => {}\n',
  },
  { specifier: '@/jobs', present: () => existsSync('src/jobs.ts'), stub: 'export const jobs = []\n' },
  { specifier: '@/live', present: () => existsSync('src/live.ts'), stub: 'export const channels = []\n' },
  { specifier: '@/search', present: () => existsSync('src/search.ts'), stub: 'export const collections = []\n' },
  { specifier: '@/mcp', present: () => existsSync('src/mcp.ts'), stub: 'export const mcp = null\n' },
]

function optionalAppModules(): NonNullable<Options['esbuildPlugins']> {
  const missing = OPTIONAL_APP_MODULES.filter((m) => !m.present())
  if (missing.length === 0) return []
  return [
    {
      name: 'optional-app-modules',
      setup(build) {
        for (const module of missing) {
          const filter = new RegExp(`^${module.specifier.replace(/[/@]/g, (c) => `\\${c}`)}$`)
          build.onResolve({ filter }, () => ({ path: module.specifier, namespace: 'optional-app-module' }))
        }
        build.onLoad({ filter: /.*/, namespace: 'optional-app-module' }, (args) => ({
          contents: missing.find((m) => m.specifier === args.path)?.stub ?? '',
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
  // Loaded lazily and only where installed (iOS screenshots); bundling it drags in its optional peers.
  external: ['playwright-core'],
  esbuildPlugins: optionalAppModules(),
  define: {
    // esbuild `define` values must be valid JS literals. The build's version is its commit —
    // package.json's `version` is never bumped, so it would say nothing about what is running.
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __COMMIT_HASH__: JSON.stringify(commitHash()),
    // The access model (RFC 0112) reads this, not the file: the deployed server has `dist/`, not `src/`.
    // RFC 0153 §17 — whether the app declares AI connectors' tools; legacy mode reads it (no `src/` on a server).
    __MCP_DECLARED__: JSON.stringify(existsSync('src/mcp.ts')),
    __ACCESS_JSON__: JSON.stringify(existsSync('src/access.json') ? readFileSync('src/access.json', 'utf8') : ''),
    // The services this app uses (RFC 0127), baked for the same reason. '' = legacy mode.
    __SERVICES_JSON__: JSON.stringify(existsSync('src/services.json') ? readFileSync('src/services.json', 'utf8') : ''),
  },
})
