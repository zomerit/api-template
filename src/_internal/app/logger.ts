import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import dotenv from 'dotenv'
import winston from 'winston'

dotenv.config()

const isInteractive = process.stdout.isTTY
const isDev = process.env.NODE_ENV === ENVIRONMENT_DEVELOPMENT
const logLevel = isDev ? 'debug' : 'info'

console.warn(`Init logger with logLevel: ${logLevel}`)

export const logger = winston.createLogger({
  level: logLevel,
  format: winston.format.combine(
    ...(isDev ? [winston.format.timestamp({ format: 'HH:mm:ss' })] : []),
    // Auto-detect colorization based on the terminal capability
    isInteractive ? winston.format.colorize({ all: true }) : winston.format.uncolorize(),
    isDev
      ? winston.format.printf(({ level, message, timestamp, ...meta }) => {
          // Reuse the level's color code (if any) for the timestamp, so it matches the rest of the line
          const esc = String.fromCharCode(27)
          const colorCode = new RegExp(`^(${esc}\\[\\d+m)`).exec(level)?.[1] ?? ''
          const coloredTimestamp = colorCode ? `${colorCode}${timestamp}${esc}[39m` : timestamp
          const rest = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : ''
          return `${coloredTimestamp} ${level}: ${message}${rest}`
        })
      : winston.format.simple()
  ),
  transports: [new winston.transports.Console()],
})
