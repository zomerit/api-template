import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'
import { isLoopbackAddress, isPublicAddress } from './ip-ranges'

// RFC 0153 §10.3 — the only outbound fetch the plugin makes: a client's metadata document, a URL a
// stranger chose. It goes to an address checked to be public, connecting to exactly that address
// (the check is in the socket's own lookup, so DNS can't change in between), follows no redirect and
// reads at most a few kilobytes.

export class SafeFetchError extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'SafeFetchError'
  }
}

export type GuardedGetOptions = {
  maxBytes: number
  timeoutMs: number
  /** Local checkouts and tests only: allow loopback addresses, and `http` to them. */
  allowLoopback: boolean
  /** Test seam: resolve names some other way. */
  resolve?: typeof dnsLookup
}

export type GuardedResponse = { status: number; headers: Record<string, string>; json: unknown }

function guardedLookup(options: GuardedGetOptions): LookupFunction {
  const resolve = options.resolve ?? dnsLookup
  return (hostname, lookupOptions, callback) => {
    resolve(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0)
      const list = (Array.isArray(addresses) ? addresses : [addresses]) as LookupAddress[]
      const allowed = (ip: string) => isPublicAddress(ip) || (options.allowLoopback && isLoopbackAddress(ip))
      if (list.length === 0 || !list.every((a) => allowed(a.address))) {
        return callback(new SafeFetchError(`${hostname} resolves to an address that isn't public`), '', 0)
      }
      if ((lookupOptions as { all?: boolean }).all) return callback(null, list as never)
      callback(null, list[0].address, list[0].family)
    })
  }
}

export function guardedGetJson(target: string, options: GuardedGetOptions): Promise<GuardedResponse> {
  let url: URL
  try {
    url = new URL(target)
  } catch {
    return Promise.reject(new SafeFetchError('not a URL'))
  }
  const loopbackHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  const plainHttpAllowed = options.allowLoopback && loopbackHost && url.protocol === 'http:'
  if (url.protocol !== 'https:' && !plainHttpAllowed) return Promise.reject(new SafeFetchError('must be https'))
  if (url.port && url.port !== '443' && !(options.allowLoopback && loopbackHost)) {
    return Promise.reject(new SafeFetchError('must use the default https port'))
  }
  if (url.username || url.password) return Promise.reject(new SafeFetchError('must not carry credentials'))

  const client = url.protocol === 'https:' ? https : http
  return new Promise((resolveOnce, rejectOnce) => {
    let settled = false
    const resolve = (value: GuardedResponse) => {
      if (settled) return
      settled = true
      resolveOnce(value)
    }
    const reject = (error: unknown) => {
      if (settled) return
      settled = true
      rejectOnce(error)
    }
    const request = client.request(
      url,
      {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': 'sapilon-mcp-authorization-server' },
        lookup: guardedLookup(options),
        timeout: options.timeoutMs,
      },
      (response) => {
        const status = response.statusCode ?? 0
        if (status >= 300 && status < 400) {
          response.resume()
          return reject(new SafeFetchError('redirects are not followed'))
        }
        const type = String(response.headers['content-type'] ?? '')
          .split(';')[0]
          .trim()
          .toLowerCase()
        const isJson = type === 'application/json' || (type.startsWith('application/') && type.endsWith('+json'))
        if (status === 200 && !isJson) {
          response.resume()
          return reject(new SafeFetchError('is not JSON'))
        }
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > options.maxBytes) {
            reject(new SafeFetchError(`is larger than ${options.maxBytes} bytes`))
            response.destroy()
            request.destroy()
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          const headers: Record<string, string> = {}
          for (const [name, value] of Object.entries(response.headers)) {
            if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : value
          }
          if (status !== 200) return resolve({ status, headers, json: null })
          try {
            resolve({ status, headers, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
          } catch {
            reject(new SafeFetchError('is not valid JSON'))
          }
        })
        response.on('error', (error) => reject(new SafeFetchError(`could not be read (${error.message})`)))
      }
    )
    request.on('timeout', () => {
      reject(new SafeFetchError(`took longer than ${options.timeoutMs} ms`))
      request.destroy()
    })
    request.on('error', (error) =>
      reject(error instanceof SafeFetchError ? error : new SafeFetchError(`could not be fetched (${error.message})`))
    )
    request.end()
  })
}
