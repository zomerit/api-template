import { config } from '@/config'
import { RequestHandler } from 'express'
import helmet from 'helmet'

/**
 * RFC 0062 §5 — HSTS, X-Content-Type-Options, X-Frame-Options and Referrer-Policy come from
 * helmet's own defaults (it sets all four out of the box); the one piece that needs a project
 * seam is CSP, which defaults strict (`'self'` only, matching this template's own asset
 * shape) and grows via `config.security.cspAllowlist` — the seam packs/integrations (0052)
 * push extra script/connect/img/frame sources into, rather than editing this file per project.
 */
export function securityHeaders(): RequestHandler {
  const allow = config.security.cspAllowlist

  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...allow],
        connectSrc: ["'self'", ...allow],
        imgSrc: ["'self'", 'data:', ...allow],
        styleSrc: ["'self'", "'unsafe-inline'", ...allow],
        frameSrc: ["'self'", ...allow],
      },
    },
  })
}
