import { readFileSync } from 'fs'
import { join } from 'path'

declare const __VERSION__: string
declare const __BUILD_DATE__: string
declare const __COMMIT_HASH__: string

export type BuildInfo = {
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

function readRuntimeVersion(): string {
  try {
    const packageJsonPath = join(process.cwd(), 'package.json')
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: string }
    if (packageJson?.version) return packageJson.version
  } catch {
    // ignore
  }

  return process.env.npm_package_version || 'dev'
}

export function getBuildInfo(): BuildInfo {
  return {
    // During build, tsup/esbuild replaces these identifiers with literals.
    // During dev (ts-node), they throw ReferenceError and we fall back.
    version: safe(() => __VERSION__, readRuntimeVersion),
    buildDate: safe(
      () => __BUILD_DATE__,
      () => new Date().toISOString()
    ),
    commit: safe(
      () => __COMMIT_HASH__,
      () => '-'
    ),
  }
}
