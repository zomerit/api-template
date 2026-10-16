import type { Channel } from '@internal/features/live'

// Channels pages may listen to, and who may (Live updates service, RFC 0134). A channel not listed
// here can't be listened to; `me` (the signed-in account's own) is built in.
export const channels: Channel[] = []
