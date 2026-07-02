import { logger } from '@internal/app/logger'
import { ConfigBase, initBaseConfig } from '@internal/config'

export type Config = ConfigBase

export const config: Config = {} as Config

export async function initConfig() {
  logger.info('Initializing config ...')

  try {
    const { config: baseConfig } = await initBaseConfig()
    Object.assign(config, baseConfig)
    logger.info('Configuration initialized successfully!')
  } catch (error) {
    logger.error('Failed to initialize configuration:', error)
    throw error
  }
}
