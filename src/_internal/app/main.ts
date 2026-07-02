console.info('Starting api server ...')

// Handle fatal errors
process.on('uncaughtException', (err: Error) => {
  console.error('❌ Uncaught Exception', err)
  process.exit(1)
})

process.on('unhandledRejection', (reason: any) => {
  console.error(`❌ Unhandled Rejection`, reason)
  process.exit(1)
})

import { initConfig } from '@/config'

// ───────────────────────────────────────────────
// 🔧 Main Bootstrap
// ───────────────────────────────────────────────
export async function main() {
  try {
    // Initialize configuration
    await initConfig()

    const { startServer } = await import('@/app')
    // Start api server
    await startServer()
  } catch (err: any) {
    console.error('❌ Main bootstrap failed!', err)
    process.exit(1)
  }
}
