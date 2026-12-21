import { APIError } from '@anthropic-ai/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/config', () => ({
  config: {
    sapilon: {
      isConfigured: true,
      key: 'sap_key_live_TESTVECTOR0123456789abcdefghij',
      apiUrl: 'https://api.sapilon.test',
    },
  },
}))

import { config } from '@/config'
import { ai, AiServiceError, toAiServiceError } from '.'

const apiError = (status: number, type: string, headers: Record<string, string> = {}) =>
  APIError.generate(status, { type: 'error', error: { type, message: `${type}!` } }, undefined, new Headers(headers))

afterEach(() => {
  ;(config.sapilon as { isConfigured: boolean }).isConfigured = true
})

describe('ai.client', () => {
  it('points the SDK at the AI service with the Zomerit key', () => {
    const client = ai.client()
    expect(client.baseURL).toBe('https://api.sapilon.test/api/ai')
    expect(client.apiKey).toBe(config.sapilon.key)
  })

  it('throws ai_unavailable without a key', () => {
    ;(config.sapilon as { isConfigured: boolean }).isConfigured = false
    expect(ai.isConfigured()).toBe(false)
    expect(() => ai.client()).toThrow(expect.objectContaining({ code: 'ai_unavailable' }))
  })

  it('posts to /api/ai/v1/messages and rethrows a gate refusal as AiServiceError', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ type: 'error', error: { type: 'budget_exhausted', message: 'Budget spent' } }), {
        status: 402,
        headers: { 'content-type': 'application/json' },
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const err = await ai
        .client()
        .messages.create({ model: 'standard', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] })
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(AiServiceError)
      expect(err).toMatchObject({ code: 'budget_exhausted', message: 'Budget spent' })
      expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.sapilon.test/api/ai/v1/messages')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('toAiServiceError', () => {
  it('maps gate codes, keeps retry-after, and maps 400 to invalid_request', () => {
    expect(toAiServiceError(apiError(429, 'rate_limited', { 'retry-after': '12' }))).toMatchObject({
      code: 'rate_limited',
      retryAfterSeconds: 12,
    })
    expect(toAiServiceError(apiError(400, 'invalid_request_error'))).toMatchObject({ code: 'invalid_request' })
    expect(toAiServiceError(apiError(502, 'api_error'))).toMatchObject({ code: 'upstream_error' })
  })

  it('leaves other errors alone', () => {
    const plain = new Error('x')
    expect(toAiServiceError(plain)).toBe(plain)
  })
})

describe('ai.openai', () => {
  it('points the OpenAI SDK at the AI service and rethrows a gate refusal as AiServiceError', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { type: 'env_disabled', code: 'env_disabled', message: 'Off here' } }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const err = await ai
        .openai()
        .responses.create({ model: 'standard', input: 'hi' })
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(AiServiceError)
      expect(err).toMatchObject({ code: 'env_disabled', message: 'Off here' })
      expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.sapilon.test/api/ai/v1/responses')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('throws ai_unavailable without a key', () => {
    ;(config.sapilon as { isConfigured: boolean }).isConfigured = false
    expect(() => ai.openai()).toThrow(expect.objectContaining({ code: 'ai_unavailable' }))
  })
})

describe('ai.speech', () => {
  it('asks the service for a transcription URL with the Zomerit key', async () => {
    const { setSpeechFetchForTests } = await import('.')
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ url: 'wss://x', expiresAt: 'later', sampleRate: 16000, region: 'eu-central-1' }),
          { status: 200 }
        )
      )
    setSpeechFetchForTests(fetchMock as unknown as typeof fetch)
    try {
      expect((await ai.speech.transcribeUrl({ languageOptions: ['en-US'] })).url).toBe('wss://x')
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('https://api.sapilon.test/api/ai/v1/speech/transcribe-url')
      expect(init.headers.Authorization).toBe(`Bearer ${config.sapilon.key}`)
    } finally {
      setSpeechFetchForTests(undefined)
    }
  })

  it('throws the service’s refusal as AiServiceError', async () => {
    const { setSpeechFetchForTests } = await import('.')
    setSpeechFetchForTests(
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: 'budget_exhausted', message: 'Budget spent' }), { status: 402 })
        ) as unknown as typeof fetch
    )
    try {
      await expect(ai.speech.synthesize('hi')).rejects.toMatchObject({ code: 'budget_exhausted' })
    } finally {
      setSpeechFetchForTests(undefined)
    }
  })
})
