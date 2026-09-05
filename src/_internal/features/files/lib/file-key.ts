import type { FileVisibility } from '../types'

/**
 * Object key layout, `<appKey>/<visibility>/<uuid>/<filename>` (RFC 0073 §4). The uuid segment
 * keeps two uploads of the same name apart, and keeps the original filename in the key so a
 * download lands with the name the user recognises.
 *
 * Keys are environment-agnostic on purpose — only the bucket differs between environments, so
 * promotion copies objects without rewriting anything (RFC 0073 §7.1).
 */
export function buildFileKey(appKey: string, visibility: FileVisibility, fileId: string, filename: string): string {
  return [sanitizeSegment(appKey), visibility, fileId, sanitizeFilename(filename)].join('/')
}

/** Strips anything that would give a key a second meaning (path traversal, separators). */
export function sanitizeFilename(filename: string): string {
  const base = (filename || '').split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
  return cleaned.slice(0, 200) || 'file'
}

function sanitizeSegment(segment: string): string {
  return (segment || 'app').replace(/[^\w.-]+/g, '-')
}
