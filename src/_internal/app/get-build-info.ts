declare const __BUILD_DATE__: string
declare const __COMMIT_HASH__: string

export type BuildInfo = {
  /** The short commit — what identifies a build. `dev` when no commit is known (a dev server). */
  version: string
  buildDate: string
  commit: string
}

function safe(read: () => string, fallback: () => string): string {
  try {
    return read()
  } catch {
    return fallback()
  }
}

/**
 * The commit this build came from. tsup bakes it in from `git rev-parse` (`unknown` outside a
 * checkout, e.g. a Docker context); a publish also stamps the running api with `COMMIT_SHA`.
 */
function buildCommit(): string | undefined {
  const baked = safe(
    () => __COMMIT_HASH__,
    () => ''
  )
  if (baked && baked !== 'unknown') return baked
  return process.env.COMMIT_SHA || undefined
}

export function getBuildInfo(): BuildInfo {
  const commit = buildCommit()
  return {
    version: commit ? commit.slice(0, 7) : 'dev',
    // During build, tsup/esbuild replaces these identifiers with literals.
    // During dev (tsx), they throw ReferenceError and we fall back.
    buildDate: safe(
      () => __BUILD_DATE__,
      () => new Date().toISOString()
    ),
    commit: commit ?? '-',
  }
}
