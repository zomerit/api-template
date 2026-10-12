/**
 * The AI service plugin — the only supported way for a generated app to call Claude. Calls go
 * through Sapilon's AI service, under the project's budget and mode ceiling (Services page).
 * See README.md for when and how.
 *
 *   ai.isConfigured()                                      degrade gracefully
 *   ai.client().messages.create({ model: 'standard', … })    Claude, through the Anthropic Messages API
 *   ai.openai().responses.create({ model: 'standard', … })  OpenAI models, through the Responses API
 * In both, `model` is a mode.
 */
import { client, isConfigured, openai } from './client'

export const ai = { isConfigured, client, openai }

export { AiServiceError, toAiServiceError, type AiServiceErrorCode } from './errors'
export { setAiClientForTests } from './client'
