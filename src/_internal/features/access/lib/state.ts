import { loadAccess, toCatalog, type AccessDeclaration } from './load-catalog'
import type { Catalog } from './evaluate'

// The loaded declaration, set once at boot by `bootAccess`. Null means the plugin is inert: no
// access.json, no tables, no enforcement — Sapilon's own api and any app that has not adopted it.
let current: { declaration: AccessDeclaration; catalog: Catalog } | null = null

export function setDeclaration(declaration: AccessDeclaration | null) {
  current = declaration ? { declaration, catalog: toCatalog(declaration) } : null
}

export const getDeclaration = () => current?.declaration ?? null
export const getCatalog = () => current?.catalog ?? null
export const isAccessEnabled = () => current !== null

/** Reads `src/access.json` and holds it. Throws {@link AccessConfigError} on an invalid file. */
export function initAccess(path?: string): AccessDeclaration | null {
  const declaration = loadAccess(path)
  setDeclaration(declaration)
  return declaration
}
