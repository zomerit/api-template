# AI search

Use this — and nothing else — to find records by meaning as well as by exact words.
**Requires the AI search service** (and so AI and Background jobs). When it is off, the calls throw
`ServiceOffError`; ask with `request_service`.

```ts
// api/src/search.ts — what the app can search
import { defineCollection } from '@internal/features/search'

export const collections = [
  defineCollection({
    name: 'tickets',
    // all documents after `after` (ordered by id), or just `ids`; at most 100 a page
    load: async ({ ids, after }) =>
      (await findTickets({ ids, after, limit: 100 })).map((t) => ({
        id: t.id,
        title: t.subject,
        text: `${t.subject}\n\n${t.body}`,
        url: `/tickets/${t.id}`,
        metadata: { status: t.status },
      })),
  }),
]
```

```ts
import { search } from '@internal/features/search'
import { allowedIds } from '@internal/features/access'

await search.index('tickets', ticket.id) // after every save — indexing runs in the background
await search.remove('tickets', ticket.id) // after every delete

const { mode, hits } = await search.query(text, {
  collections: ['tickets'],
  allowed: await allowedIds(req, 'view', 'ticket'),
  metadata: { status: 'open' },
  limit: 10,
})
```

## Rules

- **`allowed` is required**: pass what `allowedIds` returns, so nobody sees a hit they can't open.
  `'all'` only for public content.
- `mode: 'text'` means the AI budget is out and only exact words matched; say so if it matters.
- For "ask your data", retrieve with `query`, then call `ai.client()` with the hits as context and
  ask it to cite their ids. Never send whole tables to the model.
- The index rebuilds itself on a new server and after the embedding model changes; the Studio's
  Services page has **Rebuild**. It costs AI budget.
- Never add a vector database, an embeddings SDK or a model key. Plain keyword search without this
  service is Postgres full-text search (`to_tsvector`, `websearch_to_tsquery`).
- Tests: `setCollectionsForTests([...])` and `setEmbedderForTests(fake)`.
