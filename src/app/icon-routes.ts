/**
 * Icon routes — registered outside the OpenAPI contract, after auth but before
 * the request validator and the generated catch-all router.
 *
 * This is a project extension point. The boilerplate ships with no icon routes;
 * add filesystem-backed `router.*('/api/...')` handlers here as needed.
 */

import type { Router } from 'express'

export function registerIconRoutes(_router: Router) {
  // No icon routes by default — add project-specific handlers here.
}
