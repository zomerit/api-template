import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { execFileSync } from 'child_process'
import type http from 'http'
import path from 'path'
import { logger } from './logger'

/** How long we keep retrying the bind while a stale listener dies before giving up. */
const BIND_TIMEOUT_MS = 15_000
/** Delay between bind attempts. */
const BIND_RETRY_MS = 250
/** How long a stale dev server gets to drain on SIGTERM before we SIGKILL it. */
const STALE_DRAIN_GRACE_MS = 5_000

/**
 * `server.listen`, but survives the dev-loop race that leaves `config.port` held
 * by the previous run: a restart while the old process is blocked in synchronous
 * work, or — far more often — an orphan left behind when the watcher itself was
 * SIGKILLed (terminal closed, IDE stopped the task) and never got to signal its
 * child.
 *
 * Without this, `listen` emits EADDRINUSE with no handler, which becomes an
 * uncaughtException and `process.exit(1)` — nodemon then parks on "app crashed"
 * until the developer hunts down the pid by hand.
 *
 * Only a stale copy of *this* api — same entrypoint, same cwd — is ever killed.
 * Any other process holding the port is named in the error and left alone.
 */
export async function listenReclaimingPort(server: http.Server, onListening: () => void) {
  const port = config.port
  const deadline = Date.now() + BIND_TIMEOUT_MS
  let stalePids: number[] = []
  let killDeadline = Number.POSITIVE_INFINITY

  for (;;) {
    const err = await attemptListen(server, port, onListening)
    if (!err) return
    if (err.code !== 'EADDRINUSE') throw err

    if (config.env !== ENVIRONMENT_DEVELOPMENT || config.runningOnLambda) {
      logger.error(`Port ${port} is already in use — refusing to start.`)
      process.exit(1)
    }

    if (!stalePids.length) {
      stalePids = reclaim(port)
      killDeadline = Date.now() + STALE_DRAIN_GRACE_MS
    } else if (Date.now() > killDeadline) {
      killDeadline = Number.POSITIVE_INFINITY
      signalPids(stalePids, 'SIGKILL')
    }

    if (Date.now() > deadline) {
      logger.error(`Port ${port} is still in use after ${BIND_TIMEOUT_MS / 1000}s — giving up.`)
      process.exit(1)
    }

    server.close()
    await delay(BIND_RETRY_MS)
  }
}

/**
 * Ask every listener on `port` to stop, and return the pids we may escalate on.
 * Exits when nothing on the port is ours to kill — there is no recovering from
 * that here, and a named holder is far more useful than a retry loop.
 */
function reclaim(port: number): number[] {
  const own: number[] = []
  const foreign: string[] = []

  for (const pid of listenerPids(port)) {
    if (pid === process.pid) continue
    const command = processCommand(pid)
    if (isOwnDevServer(pid, command)) own.push(pid)
    else foreign.push(`PID ${pid} (${command || 'unknown'})`)
  }

  if (!own.length) {
    logger.error(
      foreign.length
        ? `Port ${port} is held by ${foreign.join(', ')} — not this api. Stop it, or start with a different PORT.`
        : `Port ${port} is in use and its holder could not be identified. Try \`lsof -nP -iTCP:${port} -sTCP:LISTEN\`.`
    )
    process.exit(1)
  }

  logger.warn(
    `Port ${port} held by a stale api dev server (${own.map((pid) => `PID ${pid}`).join(', ')}) — reclaiming it.`
  )
  signalPids(own, 'SIGTERM')
  return own
}

function signalPids(pids: number[], signal: 'SIGTERM' | 'SIGKILL') {
  for (const pid of pids) {
    try {
      process.kill(pid, signal)
    } catch {
      // Already gone between the lsof and here — which is the outcome we wanted.
    }
  }
}

/** One bind attempt: resolves `null` once listening, or the error that stopped it. */
function attemptListen(server: http.Server, port: number, onListening: () => void) {
  return new Promise<NodeJS.ErrnoException | null>((resolve) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', listening)
      resolve(err)
    }
    const listening = () => {
      server.removeListener('error', onError)
      onListening()
      resolve(null)
    }
    server.once('error', onError)
    server.once('listening', listening)
    server.listen(port, '0.0.0.0')
  })
}

/** Pids listening on `port`, via lsof. Empty when nothing matches or lsof is missing. */
function listenerPids(port: number): number[] {
  const out = runQuietly('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
  const pids = out.split('\n').map((line) => Number(line.trim()))
  return [...new Set(pids)].filter((pid) => Number.isInteger(pid) && pid > 0)
}

/** A stale dev server runs the same entrypoint out of the same checkout as we do. */
function isOwnDevServer(pid: number, command: string): boolean {
  if (!runsOurEntrypoint(command)) return false
  const cwd = runQuietly('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'])
    .split('\n')
    .find((line) => line.startsWith('n'))
    ?.slice(1)
  return cwd === process.cwd()
}

/**
 * Match against our own entrypoint rather than a hard-coded filename — a watcher
 * spawns it as typed (`src/index.ts`), while `process.argv[1]` is resolved, so
 * accept either form.
 */
function runsOurEntrypoint(command: string): boolean {
  const entrypoint = process.argv[1]
  if (!command || !entrypoint) return false
  if (command.includes(entrypoint)) return true
  const relative = path.relative(process.cwd(), entrypoint)
  return !!relative && !relative.startsWith('..') && command.includes(relative)
}

function processCommand(pid: number): string {
  return runQuietly('ps', ['-o', 'command=', '-p', String(pid)]).trim()
}

/** Run a probe command, treating any failure (missing binary, no match) as no output. */
function runQuietly(file: string, args: string[]): string {
  if (process.platform === 'win32') return ''
  try {
    return execFileSync(file, args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return ''
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
