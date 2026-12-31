import { BlockList, isIP } from 'node:net'

// RFC 0153 §10.3 — addresses a client document may never be fetched from: anything that isn't the
// public internet. Link-local covers 169.254.169.254 and the container credentials at 169.254.170.2.

const blocked = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, instance and task metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b::', 96], // NAT64 (maps IPv4, private ones included)
  ['64:ff9b:1::', 48], // NAT64 inside one network (maps IPv4 too)
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments, Teredo (carries IPv4) among them
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (carries IPv4)
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local, no longer used
  ['ff00::', 8], // multicast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6')
}

const LOOPBACK = new BlockList()
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK.addAddress('::1', 'ipv6')

/** The IPv4 address inside an IPv4-mapped IPv6 one (`::ffff:10.0.0.1`), or null. */
function mappedIpv4(ip: string): string | null {
  const match = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  return match ? match[1] : null
}

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip)
  if (family === 0) return false
  const v4 = family === 6 ? mappedIpv4(ip) : null
  if (v4) return !blocked.check(v4, 'ipv4')
  return !blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

export function isLoopbackAddress(ip: string): boolean {
  const family = isIP(ip)
  if (family === 0) return false
  const v4 = family === 6 ? mappedIpv4(ip) : null
  if (v4) return LOOPBACK.check(v4, 'ipv4')
  return LOOPBACK.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}
