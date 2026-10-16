# Live updates

Use this — and nothing else — to make pages change the moment the data does.
**Requires the Live updates service** (when it is off, `live.publish` throws `ServiceOffError`;
ask with `request_service`).

```ts
// api/src/live.ts — the channels pages may listen to, and who may
import { defineChannel } from '@internal/features/live'
import { can } from '@internal/features/access'

export const channels = [defineChannel('board/:id', (req, { id }) => can(req, 'view', `board/${id}`))]
// Built in: 'me' — the signed-in account's own channel.
```

```ts
// after the change is saved
await live.publish(`board/${board.id}`, { type: 'card-moved', cardId })
await live.publishToAccount(accountId, { type: 'mention' })
```

On the page: `useLive(`board/${id}`, refetch, { onReconnect: refetch })` from `@internal/lib/live`.

## Rules

- **Events are hints.** Send `{ type, id }` and let the page fetch through the api, which applies
  its own access rules. Never put the record itself, or anything a listener may not read, in an event.
- Publish **after** the change is committed.
- A channel is at most four parts of letters, digits and dashes (`board/42`); an event at most 8 KB.
- A delivery failure is logged, never thrown. Missed events are not replayed: refetch on reconnect.
- Never add a WebSocket server, Socket.IO, Pusher or Ably, and never poll on an interval while
  Live updates is on.
- Tests: `setChannelsForTests([...])`; `live.publish` delivers in-process locally.
