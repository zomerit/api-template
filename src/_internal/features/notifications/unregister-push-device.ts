import { db } from '@/app'
import { HttpResponse, HttpStatus, UnregisterPushDeviceRequest, UnregisterPushDeviceResponse } from '@/generated'
import { and, eq } from 'drizzle-orm'
import { notificationDevices } from './schema'

/** POST /notifications/devices/remove — stop pushing to this device. Succeeds when there is none. */
export default async (req: UnregisterPushDeviceRequest): Promise<UnregisterPushDeviceResponse> => {
  await db
    .delete(notificationDevices)
    .where(and(eq(notificationDevices.accountId, req.user.acc), eq(notificationDevices.endpoint, req.body.endpoint)))
  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
