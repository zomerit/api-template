import { logger } from '@/app'
import { UserSession } from '@/generated'

/**
 * In-memory session store with built-in management capabilities
 */
class SessionStore {
  private readonly sessions: Map<string, UserSession> = new Map()
  private cleanupInterval: NodeJS.Timeout | null = null

  constructor() {
    // Auto-cleanup expired sessions every 5 minutes
    this.startPeriodicCleanup()
  }

  /**
   * Store a session
   */
  set(sessionId: string, sessionData: UserSession): void {
    this.sessions.set(sessionId, sessionData)
    logger.debug(`Session stored: ${sessionId}`)
  }

  /**
   * Retrieve a session
   */
  get(sessionId: string): UserSession | undefined {
    return this.sessions.get(sessionId)
  }

  /**
   * Delete a session
   */
  delete(sessionId: string): boolean {
    const deleted = this.sessions.delete(sessionId)
    if (deleted) {
      logger.debug(`Session deleted: ${sessionId}`)
    }
    return deleted
  }

  /**
   * Get all session entries for iteration
   */
  entries(): IterableIterator<[string, UserSession]> {
    return this.sessions.entries()
  }

  /**
   * Get session count
   */
  size(): number {
    return this.sessions.size
  }

  /**
   * Clean up expired sessions
   */
  cleanupExpired(): number {
    const now = new Date()
    let cleanedCount = 0

    for (const [sessionId, session] of this.sessions.entries()) {
      if (now.getTime() > session.expiresAt) {
        this.sessions.delete(sessionId)
        cleanedCount++
      }
    }

    if (cleanedCount > 0) {
      logger.debug(`Cleaned up ${cleanedCount} expired sessions`)
    }

    return cleanedCount
  }

  /**
   * Start periodic cleanup of expired sessions
   */
  private startPeriodicCleanup(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval)
    }

    // Clean up every 5 minutes
    this.cleanupInterval = setInterval(
      () => {
        this.cleanupExpired()
      },
      5 * 60 * 1000
    )
  }

  /**
   * Stop periodic cleanup (useful for testing or shutdown)
   */
  stopPeriodicCleanup(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval)
      this.cleanupInterval = null
    }
  }

  /**
   * Clear all sessions (useful for testing)
   */
  clear(): void {
    this.sessions.clear()
    logger.debug('All sessions cleared')
  }
}

// Export singleton instance
export const sessionStore = new SessionStore()
