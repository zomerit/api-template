import { db } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus, RegisterPushDeviceRequest, RegisterPushDeviceResponse } from '@/generated'
import { notificationDevices } from './schema'

function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}

/**
 * POST /notifications/devices — register (or refresh) this device for the caller. Keyed by the
 * endpoint: a device already registered, even for another account, is updated and moves over.
 */
export default async (req: RegisterPushDeviceRequest): Promise<RegisterPushDeviceResponse> => {
  if (!config.push.isConfigured)
    return new HttpResponse(HttpStatus.SERVICE_UNAVAILABLE, 'Push notifications are not set up here')

  const { endpoint, keys, timeZone } = req.body
  if (!isTimeZone(timeZone)) return new HttpResponse(HttpStatus.BAD_REQUEST, `Unknown time zone "${timeZone}"`)

  const values = { accountId: req.user.acc, endpoint, p256dh: keys.p256dh, auth: keys.auth, timeZone }
  await db
    .insert(notificationDevices)
    .values(values)
    .onConflictDoUpdate({ target: notificationDevices.endpoint, set: { ...values, updatedAt: new Date() } })

  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
