# AI

Use this — and nothing else — to call Claude. Calls go through Zomerit's AI service, under the
budget and mode ceiling the owner set on the **Services** page; the app never holds a model key.

```ts
import { ai, AiServiceError } from '@internal/features/ai'

if (!ai.isConfigured()) return // AI is off here: keep the rest of the feature working

const message = await ai.client().messages.create({
  model: 'standard', // a mode: 'quick' | 'standard' | 'deep' — never a model id
  max_tokens: 1024,
  system: 'You summarise support tickets in two sentences.',
  messages: [{ role: 'user', content: ticket.body }],
  metadata: { user_id: session.acc }, // always the signed-in user's id
})
```

## OpenAI models

```ts
const response = await ai.openai().responses.create({
  model: 'standard', // a mode, as above — the service picks the OpenAI model for it
  instructions: 'You summarise support tickets in two sentences.',
  input: ticket.body,
  safety_identifier: session.acc, // always the signed-in user's id
})
```

The same budget, ceiling and errors apply. Only `function` tools; the service keeps nothing at
OpenAI (`store` is always off), so send the whole input each call — `previous_response_id` is refused.

## Speech

```ts
// The browser streams the microphone to Amazon Transcribe through this URL (16 kHz PCM, 5 minutes).
const { url } = await ai.speech.transcribeUrl({ languageOptions: ['en-US', 'nl-NL'], endUserRef: session.acc })
// A neural voice reads a reply: base64 MP3, at most 1,500 characters.
const { audio, contentType } = await ai.speech.synthesize(text, { languageCode: 'nl-NL', endUserRef: session.acc })
```

Hand the URL to the browser from a route of your own, after your own checks. Both calls are charged
to the project's AI budget and fail with `AiServiceError` like the rest.

## Rules

- **Modes, not models.** `quick` is fast and cheap, `standard` is the default, `deep` is for hard
  reasoning. A mode above the project's ceiling runs at the ceiling. Tune speed and cost with
  `output_config: { effort: 'low' | 'medium' | 'high' }` before changing mode.
- **Tools work; the app runs the loop.** Pass `tools`, and when `stop_reason` is `tool_use`, run the
  tools yourself and call again with the `tool_result` blocks. Nothing runs on Zomerit's side.
- **Not streamed.** `stream: true` is refused; a call returns the whole message.
- **Failures throw `AiServiceError`** with a `code`:
  - `budget_exhausted` / `insufficient_balance` — AI is resting until the budget resets; say so and
    keep the rest of the app working.
  - `ai_unavailable` / `env_disabled` / `service_paused` — AI is off on this server.
  - `rate_limited` — retry after `retryAfterSeconds`.
  - `invalid_request` — the request is wrong; fix the code.
- **Tests** replace the client with `setAiClientForTests(fake)`; never call the real service from a
  test.
- **Never** add a model SDK with its own key, never call a model provider directly, never put a key
  in `.env`.
