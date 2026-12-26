import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/** Minimum interval between lastActiveAt writes for the same user. */
export const ACTIVITY_THROTTLE_MS = 5 * 60 * 1000;
const MAX_TRACKED_USERS = 10_000;

/**
 * Tracks the most recent meaningful activity timestamp per user.
 *
 * Two layers prevent a database write on every API request:
 *  1. Process-local throttling cache (fast path, no DB round-trip).
 *  2. Conditional atomic `updateMany` guarded by `lastActiveAt < now - 5m`,
 *     which also protects against concurrent requests and server restarts.
 *
 * Activity tracking is best-effort: failures never break user requests.
 */
@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);
  private readonly lastSeen = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  async recordActivity(userId: string, now: Date = new Date()): Promise<void> {
    const nowMs = now.getTime();
    const last = this.lastSeen.get(userId);

    if (last !== undefined && nowMs - last < ACTIVITY_THROTTLE_MS) {
      return;
    }

    const threshold = new Date(nowMs - ACTIVITY_THROTTLE_MS);

    try {
      await this.prisma.user.updateMany({
        where: {
          id: userId,
          OR: [
            { lastActiveAt: null },
            { lastActiveAt: { lt: threshold } },
          ],
        },
        data: { lastActiveAt: now },
      });

      this.remember(userId, nowMs);
    } catch (error) {
      this.logger.warn(
        `Failed to record activity for user ${userId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /** Clears the in-memory throttle cache (useful in tests). */
  clearCache(): void {
    this.lastSeen.clear();
  }

  private remember(userId: string, nowMs: number): void {
    if (this.lastSeen.size >= MAX_TRACKED_USERS) {
      for (const [id, seenAt] of this.lastSeen) {
        if (nowMs - seenAt >= ACTIVITY_THROTTLE_MS) {
          this.lastSeen.delete(id);
        }
      }
    }
    this.lastSeen.set(userId, nowMs);
  }
}
