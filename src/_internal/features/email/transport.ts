import type { EmailConfig } from './config'
import { EmailError } from './errors'

export type OutgoingEmail = {
  from: string
  to: string[]
  cc: string[]
  bcc: string[]
  replyTo?: string
  subject: string
  html?: string
  text: string
  tag?: string
}

/** Hands one message to the provider; returns its message id. Throws `EmailError`. */
export type EmailTransport = (message: OutgoingEmail, cfg: EmailConfig) => Promise<{ providerId: string }>

const RETRY_DELAYS_MS = [200, 400, 800]

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type ProviderError = Error & { name?: string; $metadata?: { httpStatusCode?: number } }

let sesClient: unknown

/** The SES (v2) transport, with the app-mail configuration set so events and the pause apply (RFC 0132 §7–8). */
export const sesTransport: EmailTransport = async (message, cfg) => {
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2')
  sesClient ??= new SESv2Client({ region: cfg.region })
  const client = sesClient as InstanceType<typeof SESv2Client>
  const command = new SendEmailCommand({
    FromEmailAddress: message.from,
    Destination: { ToAddresses: message.to, CcAddresses: message.cc, BccAddresses: message.bcc },
    ...(message.replyTo ? { ReplyToAddresses: [message.replyTo] } : {}),
    Content: {
      Simple: {
        Subject: { Data: message.subject, Charset: 'UTF-8' },
        Body: {
          ...(message.html ? { Html: { Data: message.html, Charset: 'UTF-8' } } : {}),
          Text: { Data: message.text, Charset: 'UTF-8' },
        },
      },
    },
    ConfigurationSetName: cfg.configSet,
    ...(message.tag ? { EmailTags: [{ Name: 'tag', Value: message.tag }] } : {}),
  })

  for (let attempt = 0; ; attempt++) {
    try {
      const out = await client.send(command)
      return { providerId: out.MessageId ?? '' }
    } catch (error) {
      const err = error as ProviderError
      const name = err.name ?? ''
      const throttled =
        name === 'TooManyRequestsException' || name === 'ThrottlingException' || name === 'LimitExceededException'
      if (throttled && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt])
        continue
      }
      if (name === 'SendingPausedException') {
        throw new EmailError(
          'sending_paused',
          'Sending email is paused for this app. Zomerit support will be in touch.'
        )
      }
      if (name === 'MessageRejected' || name === 'BadRequestException') {
        throw new EmailError('invalid_address', `The email was rejected: ${err.message}`)
      }
      throw new EmailError(
        'email_unavailable',
        `The email could not be sent right now (${name || 'error'}). Try again later.`
      )
    }
  }
}
