# Secrets

Keys for systems that are **not** in the Integrations catalog (a weather API, an uncatalogued
payment gateway). The owner adds the value on the **Secrets** page, once per environment (Build
Server, Rehearsal, Live); the platform delivers it. Catalogued systems (Slack, Stripe, …) use
`integrations`, not this.

```ts
import { secrets } from '@/_internal/features/secrets'

const key = secrets.get('OPENWEATHER_API_KEY') // throws SecretMissingError when not set
if (secrets.has('OPENWEATHER_API_KEY')) {
  /* degrade gracefully */
}
```

- **Never ask the user for a key in chat, and never write it to `.env` or the code.** Write the code
  that calls `secrets.get(NAME)`, then tell the user to add `NAME` on the Secrets page.
- Names are `UPPER_SNAKE_CASE`; `VITE_*` and platform names are refused. Nothing secret goes in the web app.
- In tests, set values with `setSecretsForTests({ NAME: 'x' })`.
- Locally outside the Build Server, `process.env.NAME` (from `.env`, which is gitignored) is read as a fallback.
