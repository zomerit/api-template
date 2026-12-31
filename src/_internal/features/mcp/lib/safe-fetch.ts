import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { isLoopbackAddress, isPublicAddress } from './ip-ranges'

// RFC 0153 §10.3 — the only outbound fetch the plugin makes: a client's metadata document, a URL a
// stranger chose. It goes to an address checked to be public, connecting to exactly that address
// (a name is checked in the socket's own lookup, so DNS can't change in between; an IP address in the
// URL is checked before the request), follows no redirect and reads at most a few kilobytes.

export class SafeFetchError extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'SafeFetchError'
  }
}

export type GuardedGetOptions = {
  maxBytes: number
  /** For the whole fetch, from the lookup to the last byte. */
  timeoutMs: number
  /** Local checkouts and tests only: allow loopback addresses, and `http` to them. */
  allowLoopback: boolean
  /** Test seam: resolve names some other way. */
  resolve?: typeof dnsLookup
}

export type GuardedResponse = { status: number; headers: Record<string, string>; json: unknown }

function isAllowedAddress(ip: string, options: GuardedGetOptions): boolean {
  return isPublicAddress(ip) || (options.allowLoopback && isLoopbackAddress(ip))
}

function guardedLookup(options: GuardedGetOptions): LookupFunction {
  const resolve = options.resolve ?? dnsLookup
  return (hostname, lookupOptions, callback) => {
    resolve(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0)
      const list = (Array.isArray(addresses) ? addresses : [addresses]) as LookupAddress[]
      if (list.length === 0 || !list.every((a) => isAllowedAddress(a.address, options))) {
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
  // Node connects to an IP address without calling `lookup`, so `guardedLookup` never sees this one.
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && !isAllowedAddress(host, options)) {
    return Promise.reject(new SafeFetchError(`${host} is an address that isn't public`))
  }

  const client = url.protocol === 'https:' ? https : http
  return new Promise((resolveOnce, rejectOnce) => {
    let settled = false
    const resolve = (value: GuardedResponse) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      resolveOnce(value)
    }
    const reject = (error: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      rejectOnce(error)
      // Closes the connection: the rest of an answer that was refused may never end.
      request.destroy()
    }
    const request = client.request(
      url,
      {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': 'zomerit-mcp-authorization-server' },
        lookup: guardedLookup(options),
        // Always a new connection: one the app left open in Node's shared agent is reused without a `lookup`.
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 0
        if (status >= 300 && status < 400) return reject(new SafeFetchError('redirects are not followed'))
        const type = String(response.headers['content-type'] ?? '')
          .split(';')[0]
          .trim()
          .toLowerCase()
        const isJson = type === 'application/json' || (type.startsWith('application/') && type.endsWith('+json'))
        if (status === 200 && !isJson) return reject(new SafeFetchError('is not JSON'))
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > options.maxBytes) return reject(new SafeFetchError(`is larger than ${options.maxBytes} bytes`))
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
    const deadline = setTimeout(
      () => reject(new SafeFetchError(`took longer than ${options.timeoutMs} ms`)),
      options.timeoutMs
    )
    request.on('error', (error) =>
      reject(error instanceof SafeFetchError ? error : new SafeFetchError(`could not be fetched (${error.message})`))
    )
    request.end()
  })
}
