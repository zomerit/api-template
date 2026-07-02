/**
 * Streaming (SSE) routes — registered outside the OpenAPI contract, after auth
 * but before the request validator and the generated catch-all router.
 *
 * This is a project extension point. The boilerplate ships with no streaming
 * routes; add `router.post('/api/...')` handlers here (e.g. an AI chat endpoint)
 * and authenticate them yourself.
 */

import type { Router } from 'express'

export function registerStreamingRoutes(_router: Router) {
  // No streaming routes by default — add project-specific SSE handlers here.
}
