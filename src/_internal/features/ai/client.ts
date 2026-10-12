import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { config } from '@/config'
import { AiServiceError, toAiServiceError } from './errors'

/** True when this server has a platform key (`SAPILON_KEY`, or the SSM `sapilon-key` written at publish). */
export function isConfigured(): boolean {
  return config.sapilon.isConfigured
}

let clientForTests: Anthropic | undefined
let openAiForTests: OpenAI | undefined
/** Test seam: the clients `client()` / `openai()` return until reset with `undefined`. */
export function setAiClientForTests(fake: Anthropic | undefined, fakeOpenAi?: OpenAI) {
  clientForTests = fake
  openAiForTests = fakeOpenAi
}

function unavailable(): AiServiceError {
  return new AiServiceError(
    'ai_unavailable',
    'This environment has no Sapilon key yet, so AI is not reachable here. Enable AI on the Services page, then publish or restart the Build Server.'
  )
}

/**
 * An Anthropic SDK client aimed at the AI service. `model` is a mode — `'quick' | 'standard' | 'deep'` —
 * never a model id. Errors the service raises are rethrown as `AiServiceError`.
 */
export function client(): Anthropic {
  if (clientForTests) return clientForTests
  if (!config.sapilon.isConfigured) throw unavailable()
  const anthropic = new Anthropic({
    apiKey: config.sapilon.key,
    baseURL: `${config.sapilon.apiUrl}/api/ai`,
    maxRetries: 1,
    timeout: 25_000,
  })
  const create = anthropic.messages.create.bind(anthropic.messages)
  // Every call surfaces the service's refusals as `AiServiceError`, so callers never parse SDK errors.
  anthropic.messages.create = ((...args: Parameters<typeof create>) =>
    create(...args).catch((err: unknown) => {
      throw toAiServiceError(err)
    })) as typeof create
  return anthropic
}

/**
 * An OpenAI SDK client aimed at the AI service, for OpenAI models through the Responses API
 * (`openai().responses.create({ model: 'standard', … })`). `model` is a mode, as with `client()`.
 * Errors the service raises are rethrown as `AiServiceError`.
 */
export function openai(): OpenAI {
  if (openAiForTests) return openAiForTests
  if (!config.sapilon.isConfigured) throw unavailable()
  const client = new OpenAI({
    apiKey: config.sapilon.key,
    baseURL: `${config.sapilon.apiUrl}/api/ai/v1`,
    maxRetries: 1,
    timeout: 25_000,
  })
  const create = client.responses.create.bind(client.responses)
  client.responses.create = ((...args: Parameters<typeof create>) =>
    create(...args).catch((err: unknown) => {
      throw toAiServiceError(err)
    })) as typeof create
  return client
}
