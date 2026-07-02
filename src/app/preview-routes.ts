/**
 * Preview routes — mounted on the root app (before the `/api` router) so public
 * `/preview/*` paths take priority over the generated catch-all.
 *
 * This is a project extension point. The boilerplate ships with no preview
 * routes; add `app.*('/preview/...')` handlers here as needed.
 */

import type { Application } from 'express'

export function registerPreviewRoutes(_app: Application) {
  // No preview routes by default — add project-specific handlers here.
}
