/**
 * The Live updates service plugin (RFC 0134) — pages change the moment the data does. See README.md.
 *
 *   defineChannel('board/:id', (req, { id }) => can(req, 'view', `board/${id}`))   who may hear a channel (src/live.ts)
 *   live.publish('board/42', { type: 'changed' })                                  tell its listeners
 *   live.publishToAccount(accountId, { type: 'mention' })                          one account's own channel (`me`)
 *
 * The web half is `useLive` from `@internal/lib/live`. Never add a WebSocket server or a push SDK.
 */
export { defineChannel, setChannelsForTests, type Channel, type ChannelRequest } from './channels'
export { live, setLiveFetchForTests, type LiveEvent } from './publish'
export { LiveError } from './errors'
export { attachLiveSocket } from './local-server'
export { setLiveConfigForTests } from './config'
