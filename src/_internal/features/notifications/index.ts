/**
 * The Notifications service plugin (RFC 0107) — the only supported way for a generated app to
 * reach its users outside the open app.
 *
 *   notify              push a notification to accounts (every device they allowed) or to chosen devices
 *   listPushDevices     the devices accounts registered — to pick per device, e.g. by time zone
 *   removePushDevices   forget an account's devices, when the account is deleted
 *   isPushConfigured    whether this environment can push at all
 *
 * The browser half is `@internal/lib/push` in the web app (`enablePush` / `disablePush`), and the
 * app's `public/sw.js` shows what arrives. Never add a push vendor's SDK (Firebase, OneSignal) or
 * store device tokens yourself — the keys live in the environment, and devices in this plugin's table.
 */
export { notify, listPushDevices, removePushDevices, isPushConfigured, type NotifyArgs } from './notify'
export { notificationDeliveries, notificationDevices, type PushDevice } from './schema'
