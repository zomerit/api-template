import { logger } from '@internal/app/logger'
import { ConfigBase, initBaseConfig } from '@internal/config'

export type Config = ConfigBase & {
  /**
   * The AI service (RFC 0049) — runtime AI capability for this app, provisioned and billed by
   * Sapilon. `isConfigured` is false in an environment where the AI service hasn't been
   * enabled (or this environment wasn't included) — `ai.generate()` throws a clear error at
   * call time rather than failing to boot.
   */
  aiService: {
    isConfigured: boolean
    url: string
    key: string
  }
}

export const config: Config = {} as Config

export async function initConfig() {
  logger.info('Initializing config ...')

  try {
    const { config: baseConfig } = await initBaseConfig()
    const aiServiceUrl = process.env.AI_SERVICE_URL || ''
    const aiServiceKey = process.env.AI_SERVICE_KEY || ''

    Object.assign(config, {
      ...baseConfig,
      aiService: {
        isConfigured: Boolean(aiServiceUrl && aiServiceKey),
        url: aiServiceUrl,
        key: aiServiceKey,
      },
    })
    logger.info('Configuration initialized successfully!')
  } catch (error) {
    logger.error('Failed to initialize configuration:', error)
    throw error
  }
}
