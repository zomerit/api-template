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
    // Auto-detect colorization based on the terminal capability
    isInteractive ? winston.format.colorize({ all: true }) : winston.format.uncolorize(),
    winston.format.simple()
  ),
  transports: [new winston.transports.Console()],
})
