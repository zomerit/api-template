import { generateKeyPairSync, createSign } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/config', () => ({ config: { ssmParams: {}, env: 'test', region: 'eu-central-1', projectName: 'acme' } }))

import { formatMailbox, maskAddress, normalizeAddresses } from './addresses'
import { setEmailConfigForTests } from './config'
import { htmlToText } from './html-to-text'
import { emailLayout } from './layout'
import {
  canonicalString,
  isSnsUrl,
  setSnsCertFetcherForTests,
  verifySnsMessage,
  type SnsMessage,
} from './sns-signature'

describe('addresses', () => {
  it('normalizes, de-duplicates and rejects malformed addresses', () => {
    expect(normalizeAddresses([' A@B.co ', 'a@b.co'], 'to')).toEqual(['a@b.co'])
    expect(() => normalizeAddresses('a@b', 'to')).toThrow(/not an email address/)
    expect(() => normalizeAddresses(`a@${'x.'.repeat(200)}com`, 'to')).toThrow()
  })

  it('formats mailboxes, encoding names plain quoting cannot carry', () => {
    expect(formatMailbox('Acme', 'no-reply@acme.com')).toBe('"Acme" <no-reply@acme.com>')
    expect(formatMailbox('Café "Zoë"', 'x@acme.com')).toMatch(/^=\?UTF-8\?B\?.+\?= <x@acme\.com>$/)
    expect(maskAddress('jo@example.com')).toBe('j•••@example.com')
  })
})

describe('htmlToText', () => {
  it('keeps links and paragraphs', () => {
    expect(htmlToText('<p>Hi <a href="https://x.io">there</a></p><p>Bye &amp; thanks</p>')).toBe(
      'Hi there (https://x.io)\n\nBye & thanks'
    )
  })
})

describe('emailLayout', () => {
  it('renders Markdown safely, with the button and a text twin', () => {
    setEmailConfigForTests({ fromName: 'Acme' })
    const { html, text } = emailLayout({
      title: 'Your order shipped',
      body: 'Hi **Jo**,\n\nSee [the order](https://acme.com/o/1) or [this](javascript:alert(1)).\n\n- one\n- two\n\n<script>x</script>',
      button: { label: 'Track it', url: 'https://acme.com/track' },
    })
    expect(html).toContain('<strong>Jo</strong>')
    expect(html).toContain('href="https://acme.com/o/1"')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('<ul')
    expect(text).toContain('Track it: https://acme.com/track')
    expect(text).toContain('the order (https://acme.com/o/1)')
    expect(text).toContain('- one')
    setEmailConfigForTests(undefined)
  })
})

describe('SNS signatures', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

  function signed(overrides: Partial<SnsMessage> = {}): SnsMessage {
    const message: SnsMessage = {
      Type: 'Notification',
      MessageId: 'm1',
      TopicArn: 'arn:aws:sns:eu-central-1:1:acme-prod-email-events',
      Message: '{"eventType":"Delivery"}',
      Timestamp: '2026-10-15T00:00:00.000Z',
      SignatureVersion: '2',
      Signature: '',
      SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-abc.pem',
      ...overrides,
    }
    const signer = createSign('RSA-SHA256')
    signer.update(canonicalString(message))
    return { ...message, Signature: signer.sign(privateKey, 'base64') }
  }

  it('accepts a good signature from the SNS host, and nothing else', async () => {
    setSnsCertFetcherForTests(async () => pem)
    expect(await verifySnsMessage(signed())).toBe(true)
    expect(await verifySnsMessage({ ...signed(), Message: 'tampered' })).toBe(false)
    expect(await verifySnsMessage(signed({ SignatureVersion: '1' }))).toBe(false)
    expect(await verifySnsMessage(signed({ SigningCertURL: 'https://evil.example.com/x.pem' }))).toBe(false)
    expect(isSnsUrl('https://sns.eu-central-1.amazonaws.com.evil.io/x')).toBe(false)
    setSnsCertFetcherForTests(undefined)
  })
})
