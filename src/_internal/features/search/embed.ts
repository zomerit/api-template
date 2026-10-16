import { config } from '@/config'
import { AiServiceError, type AiServiceErrorCode } from '../ai/errors'

// RFC 0136 §7 — vectors from Sapilon's AI gateway, under the project's AI budget. The app never
// names a model; each answer says which made it, and the index stores that beside each vector.

export type Embedded = { model: string; vectors: number[][] }
type Embedder = (texts: string[], purpose: 'document' | 'query') => Promise<Embedded>

const BATCH = 96

let override: Embedder | undefined
/** Test seam: replace the gateway (or `undefined` for the real one). */
export function setEmbedderForTests(embedder: Embedder | undefined): void {
  override = embedder
}

async function call(texts: string[], purpose: 'document' | 'query'): Promise<Embedded> {
  if (!config.sapilon.isConfigured) {
    throw new AiServiceError(
      'ai_unavailable',
      'This environment has no Sapilon key yet, so AI search is not reachable here.'
    )
  }
  const response = await fetch(`${config.sapilon.apiUrl}/api/ai/v1/embeddings`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.sapilon.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: texts, purpose }),
    signal: AbortSignal.timeout(60_000),
  })
  const body = (await response.json().catch(() => ({}))) as {
    model?: string
    embeddings?: number[][]
    error?: string
    message?: string
  }
  if (!response.ok || !body.model || !body.embeddings) {
    const code = (body.error ?? 'upstream_error') as AiServiceErrorCode
    throw new AiServiceError(code, body.message ?? `The AI service answered ${response.status}`)
  }
  return { model: body.model, vectors: body.embeddings }
}

export async function embedTexts(texts: string[], purpose: 'document' | 'query'): Promise<Embedded> {
  const run = override ?? call
  let model = ''
  const vectors: number[][] = []
  for (let i = 0; i < texts.length; i += BATCH) {
    const out = await run(texts.slice(i, i + BATCH), purpose)
    model = out.model
    vectors.push(...out.vectors)
  }
  return { model, vectors }
}

let currentModel: Promise<string | null> | null = null
/** The model the gateway embeds with now (cached per process), or null when it can't say. */
export function gatewayModel(): Promise<string | null> {
  currentModel ??= (async () => {
    if (override) return (await override(['x'], 'query')).model
    if (!config.sapilon.isConfigured) return null
    try {
      const response = await fetch(`${config.sapilon.apiUrl}/api/ai/v1/embeddings/model`, {
        headers: { Authorization: `Bearer ${config.sapilon.key}` },
        signal: AbortSignal.timeout(10_000),
      })
      return response.ok ? (((await response.json()) as { model?: string | null }).model ?? null) : null
    } catch {
      return null
    }
  })()
  return currentModel
}

export function resetEmbedderForTests(): void {
  currentModel = null
}
