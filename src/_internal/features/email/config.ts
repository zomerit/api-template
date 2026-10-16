import { config } from '@/config'

// RFC 0132 — the Email service's settings, from the server's SSM parameters (`setup-email` writes
// them at publish). Read through `config.ssmParams`, never the environment. Nothing here exists on
// the Build Server or in a local checkout, which is what puts the plugin on its capture transport.

export const SSM_EMAIL_FROM = 'email-from' // setup-ses; only its domain is used
export const SSM_EMAIL_APP_CONFIG_SET = 'email-app-config-set'
export const SSM_EMAIL_APP_FROM_NAME = 'email-app-from-name'
export const SSM_EMAIL_APP_FROM_LOCAL = 'email-app-from-local'
export const SSM_EMAIL_APP_REPLY_TO = 'email-app-reply-to'
export const SSM_EMAIL_ALLOW_LIST = 'email-allow-list'
export const SSM_EMAIL_DAILY_LIMIT = 'email-daily-limit'
export const SSM_EMAIL_LOGO_URL = 'email-logo-url'
export const SSM_EMAIL_EVENTS_TOPIC_ARN = 'email-events-topic-arn'
export const SSM_EMAIL_PAUSED = 'email-paused'

export type EmailConfig = {
  /** `ses` once setup-email ran for this server; `capture` everywhere else (RFC 0132 §6). */
  transport: 'ses' | 'capture'
  /** The project's sending domain (from setup-ses's `email-from`). */
  domain: string
  fromName: string
  fromLocal: string
  replyTo?: string
  configSet: string
  /** Rehearsal only: the project's people. `null` = deliver to anyone (Live). */
  allowList: string[] | null
  dailyLimit: number
  logoUrl?: string
  eventsTopicArn?: string
  /** Set by Sapilon's sending guard; the reason, for the Studio. */
  paused?: string
  region: string
  /** Live — the Studio masks recipients here. */
  isLive: boolean
}

let override: EmailConfig | undefined

export function emailConfig(): EmailConfig {
  if (override) return override
  const p = config.ssmParams ?? {}
  const configSet = p[SSM_EMAIL_APP_CONFIG_SET] || ''
  const from = p[SSM_EMAIL_FROM] || ''
  const allow = p[SSM_EMAIL_ALLOW_LIST]
  const isLive = config.env === 'prod'
  return {
    transport: configSet && from ? 'ses' : 'capture',
    domain: from.includes('@') ? from.slice(from.lastIndexOf('@') + 1) : 'example.com',
    fromName: p[SSM_EMAIL_APP_FROM_NAME] || config.projectName || 'App',
    fromLocal: p[SSM_EMAIL_APP_FROM_LOCAL] || 'no-reply',
    replyTo: p[SSM_EMAIL_APP_REPLY_TO] || undefined,
    configSet,
    allowList: allow
      ? allow
          .split(',')
          .map((a) => a.trim().toLowerCase())
          .filter(Boolean)
      : null,
    dailyLimit: Number(p[SSM_EMAIL_DAILY_LIMIT]) || (isLive ? 2000 : 200),
    logoUrl: p[SSM_EMAIL_LOGO_URL] || undefined,
    eventsTopicArn: p[SSM_EMAIL_EVENTS_TOPIC_ARN] || undefined,
    paused: p[SSM_EMAIL_PAUSED] || undefined,
    region: config.region,
    isLive,
  }
}

/** Test seam: pin the config (or `undefined` to read the real one again). */
export function setEmailConfigForTests(next: Partial<EmailConfig> | undefined): void {
  override = next
    ? {
        transport: 'capture',
        domain: 'example.com',
        fromName: 'Acme',
        fromLocal: 'no-reply',
        configSet: '',
        allowList: null,
        dailyLimit: 2000,
        region: 'eu-central-1',
        isLive: false,
        ...next,
      }
    : undefined
}
