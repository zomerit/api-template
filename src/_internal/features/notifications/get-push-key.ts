import { config } from '@/config'
import { GetPushKeyRequest, GetPushKeyResponse } from '@/generated'

/** GET /notifications/push-key — the public key a device subscribes to push with, or null when push isn't set up here. */
export default async (_req: GetPushKeyRequest): Promise<GetPushKeyResponse> => ({
  publicKey: config.push.isConfigured ? config.push.publicKey : null,
})
