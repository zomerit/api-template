import { createVerify } from 'node:crypto'

// Verifies an SNS HTTPS delivery (RFC 0132 §7): signature version 2 (SHA256withRSA) over the
// documented canonical string, with a certificate fetched only from SNS's own host.

export type SnsMessage = {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation'
  MessageId: string
  TopicArn: string
  Message: string
  Timestamp: string
  SignatureVersion: string
  Signature: string
  SigningCertURL: string
  Subject?: string
  SubscribeURL?: string
  Token?: string
}

const NOTIFICATION_KEYS = ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] as const
const CONFIRMATION_KEYS = ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'] as const

/** `sns.<region>.amazonaws.com` (or `.amazonaws.com.cn`) over https — the only host SNS signs from. */
export function isSnsUrl(raw: string | undefined): boolean {
  if (!raw) return false
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname)
  } catch {
    return false
  }
}

export function canonicalString(message: SnsMessage): string {
  const keys = message.Type === 'Notification' ? NOTIFICATION_KEYS : CONFIRMATION_KEYS
  let out = ''
  for (const key of keys) {
    const value = message[key as keyof SnsMessage]
    if (value === undefined) continue
    out += `${key}\n${value}\n`
  }
  return out
}

export function parseSnsMessage(body: string): SnsMessage | null {
  try {
    const parsed = JSON.parse(body) as Partial<SnsMessage>
    const ok =
      typeof parsed === 'object' &&
      parsed !== null &&
      ['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation'].includes(parsed.Type ?? '') &&
      typeof parsed.MessageId === 'string' &&
      typeof parsed.TopicArn === 'string' &&
      typeof parsed.Message === 'string' &&
      typeof parsed.Timestamp === 'string' &&
      typeof parsed.Signature === 'string' &&
      typeof parsed.SigningCertURL === 'string'
    return ok ? (parsed as SnsMessage) : null
  } catch {
    return null
  }
}

type CertFetcher = (url: string) => Promise<string>

const certs = new Map<string, string>()
let fetchCert: CertFetcher = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new Error(`certificate fetch failed: ${response.status}`)
  return response.text()
}

/** Test seam: where certificates come from (or `undefined` for the network). */
export function setSnsCertFetcherForTests(fetcher: CertFetcher | undefined): void {
  certs.clear()
  fetchCert =
    fetcher ??
    (async (url) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error(`certificate fetch failed: ${response.status}`)
      return response.text()
    })
}

export async function verifySnsMessage(message: SnsMessage): Promise<boolean> {
  if (message.SignatureVersion !== '2') return false
  if (!isSnsUrl(message.SigningCertURL) || !new URL(message.SigningCertURL).pathname.endsWith('.pem')) return false
  try {
    let pem = certs.get(message.SigningCertURL)
    if (!pem) {
      pem = await fetchCert(message.SigningCertURL)
      certs.set(message.SigningCertURL, pem)
    }
    const verifier = createVerify('RSA-SHA256')
    verifier.update(canonicalString(message), 'utf8')
    return verifier.verify(pem, message.Signature, 'base64')
  } catch {
    return false
  }
}
