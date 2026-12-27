import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Job, Worker } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelegramService } from '../telegram/telegram.service.js';
import { FlashcardState } from '../generated/prisma/enums.js';
import { CLAIM_IN_PROGRESS_PREFIX } from './daily-reminder.processor.js';
import {
  getDailyReminderLeaseMs,
  getPhnomPenhDateString,
  getPhnomPenhTimeString,
} from './daily-reminder.service.js';
import {
  FLASHCARD_REMINDER_BATCH_SIZE,
  FLASHCARD_REMINDER_QUEUE_NAME,
  FLASHCARD_REMINDER_TICK_JOB,
  FLASHCARD_REMINDER_USER_JOB,
  FlashcardReminderService,
  formatFlashcardDailyReminderMessage,
  sanitizeReminderError,
  type FlashcardReminderCounts,
  type FlashcardReminderJobData,
  type FlashcardReminderJobResult,
} from './flashcard-reminder.service.js';
import { getRedisConnectionConfig } from './notifications.types.js';

function isInProgressError(error: string | null | undefined): boolean {
  return (
    typeof error === 'string' && error.startsWith(CLAIM_IN_PROGRESS_PREFIX)
  );
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Processes daily Telegram flashcard review reminders on a dedicated BullMQ worker.
 *
 * Reliability note on delivery ambiguity:
 * If Telegram accepts `sendMessage` and delivers the notification, but the worker
 * crashes or loses the HTTP response before updating `flashcard_reminder_logs`
 * to `SENT`, the expired `IN_PROGRESS:<uuid>` lease will eventually allow a retry.
 * This unavoidable at-least-once edge case exists because Telegram does not provide
 * an idempotency key for `sendMessage`.
 */
@Injectable()
export class FlashcardReminderProcessor
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FlashcardReminderProcessor.name);
  private worker: Worker<
    FlashcardReminderJobData | Record<string, never>,
    FlashcardReminderJobResult
  > | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegramService: TelegramService,
    private readonly flashcardReminderService: FlashcardReminderService,
  ) {}

  onModuleInit(): void {
    try {
      const connection = getRedisConnectionConfig();
      this.worker = new Worker<
        FlashcardReminderJobData | Record<string, never>,
        FlashcardReminderJobResult
      >(
        FLASHCARD_REMINDER_QUEUE_NAME,
        async (job: Job<FlashcardReminderJobData | Record<string, never>>) => {
          if (job.name === FLASHCARD_REMINDER_TICK_JOB) {
            return this.processTick();
          }

          if (job.name === FLASHCARD_REMINDER_USER_JOB) {
            const data = job.data as FlashcardReminderJobData;
            return this.processUserFlashcardReminder(
              data.userId,
              data.localDate,
            );
          }

          return { status: 'skipped_disabled' };
        },
        {
          connection,
          concurrency: 5,
        },
      );

      this.worker.on('error', (error) => {
        this.logger.warn(
          `Flashcard reminder worker Redis error: ${error.message}`,
        );
      });

      this.worker.on('failed', (job, error) => {
        this.logger.warn(
          `Flashcard reminder job ${job?.id ?? 'unknown'} failed (attempt ${job?.attemptsMade ?? 0}): ${error.message}`,
        );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize flashcard reminder worker: ${message}`,
      );
      this.worker = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.worker) {
      return;
    }

    try {
      await this.worker.close();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Failed to close flashcard reminder worker cleanly: ${message}`,
      );
    } finally {
      this.worker = null;
    }
  }

  /**
   * Runs every minute (cron in Asia/Phnom_Penh).
   * Scans eligible users in bounded batches and enqueues one job per user.
   */
  async processTick(
    now: Date = new Date(),
  ): Promise<FlashcardReminderJobResult> {
    const localDate = getPhnomPenhDateString(now);
    const currentTime = getPhnomPenhTimeString(now);

    let enqueuedCount = 0;
    let cursorId: string | undefined;

    while (true) {
      const batch = await this.prisma.notificationSetting.findMany({
        where: {
          telegramEnabled: true,
          telegramChatId: { not: null },
          flashcardReminderEnabled: true,
          flashcardReminderTime: currentTime,
        },
        orderBy: { id: 'asc' },
        take: FLASHCARD_REMINDER_BATCH_SIZE,
        ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
        select: {
          id: true,
          userId: true,
        },
      });

      if (batch.length === 0) {
        break;
      }

      for (const setting of batch) {
        try {
          await this.flashcardReminderService.enqueueUserFlashcardReminder(
            setting.userId,
            localDate,
            currentTime,
          );
          enqueuedCount += 1;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Unknown error';
          this.logger.warn(
            `Failed to enqueue flashcard reminder for user ${setting.userId}: ${message}`,
          );
        }
      }

      if (batch.length < FLASHCARD_REMINDER_BATCH_SIZE) {
        break;
      }

      cursorId = batch[batch.length - 1]?.id;
    }

    return {
      status: 'tick_completed',
      enqueuedCount,
    };
  }

  /**
   * Sends at most ONE daily Telegram flashcard reminder per user per local calendar date
   * (`Asia/Phnom_Penh`), backed by `(userId, localDate)` uniqueness, atomic lease claims,
   * and fencing-token checks matching `DailyReminderProcessor`.
   */
  async processUserFlashcardReminder(
    userId: string,
    localDate: string,
    now: Date = new Date(),
  ): Promise<FlashcardReminderJobResult> {
    const setting = await this.prisma.notificationSetting.findUnique({
      where: { userId },
      select: {
        telegramEnabled: true,
        telegramChatId: true,
        flashcardReminderEnabled: true,
      },
    });

    if (!setting || !setting.flashcardReminderEnabled) {
      return { status: 'skipped_disabled' };
    }

    if (!setting.telegramEnabled) {
      return { status: 'skipped_telegram_disabled' };
    }

    if (!setting.telegramChatId) {
      return { status: 'skipped_telegram_not_linked' };
    }

    // Fast path: skip if already SENT today or held under an active lease.
    const existing = await this.prisma.flashcardReminderLog.findUnique({
      where: {
        userId_localDate: { userId, localDate },
      },
      select: {
        status: true,
        error: true,
        leaseExpiresAt: true,
      },
    });

    if (existing) {
      if (existing.status === 'SENT') {
        return { status: 'skipped_duplicate' };
      }

      if (
        isInProgressError(existing.error) &&
        existing.leaseExpiresAt &&
        existing.leaseExpiresAt.getTime() > now.getTime()
      ) {
        return { status: 'skipped_duplicate' };
      }
    }

    // Aggregate due-card counts without loading question or answer content.
    const counts = await this.getDueCountsByState(userId, now);
    const totalDue =
      counts.newCount + counts.learningCount + counts.reviewCount;

    if (totalDue === 0) {
      return { status: 'skipped_no_due_cards', dueCount: 0 };
    }

    const leaseMs = getDailyReminderLeaseMs();
    const claimToken = `${CLAIM_IN_PROGRESS_PREFIX}:${randomUUID()}`;
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);

    const claimed = await this.claimDailySlot(
      userId,
      localDate,
      totalDue,
      now,
      leaseExpiresAt,
      claimToken,
    );

    if (!claimed) {
      return { status: 'skipped_duplicate' };
    }

    const message = formatFlashcardDailyReminderMessage(counts);

    let delivered = false;
    let deliveryError = 'Telegram delivery failed';

    try {
      delivered = await this.telegramService.sendMessage(
        setting.telegramChatId,
        message,
      );
    } catch (error) {
      delivered = false;
      deliveryError =
        error instanceof Error ? error.message : 'Telegram delivery failed';
    }

    const sanitizedError = sanitizeReminderError(deliveryError);

    if (!delivered) {
      await this.prisma.flashcardReminderLog.updateMany({
        where: {
          userId,
          localDate,
          status: 'FAILED',
          error: claimToken,
        },
        data: {
          status: 'FAILED',
          dueCount: totalDue,
          leaseExpiresAt: null,
          error: sanitizedError,
        },
      });

      await this.prisma.notificationLog.create({
        data: {
          userId,
          channel: 'TELEGRAM',
          status: 'FAILED',
          message,
          error: sanitizedError,
        },
        select: { id: true },
      });

      throw new Error('Daily flashcard reminder Telegram delivery failed');
    }

    const sentAt = new Date();
    await this.prisma.flashcardReminderLog.updateMany({
      where: {
        userId,
        localDate,
        status: 'FAILED',
        error: claimToken,
      },
      data: {
        status: 'SENT',
        dueCount: totalDue,
        sentAt,
        leaseExpiresAt: null,
        error: null,
      },
    });

    await this.prisma.notificationLog.create({
      data: {
        userId,
        channel: 'TELEGRAM',
        status: 'SENT',
        message,
        sentAt,
      },
      select: { id: true },
    });

    this.logger.log(
      `Delivered daily flashcard reminder for user ${userId} (${localDate}, ${totalDue} due card(s))`,
    );

    return {
      status: 'sent',
      dueCount: totalDue,
    };
  }

  private async getDueCountsByState(
    userId: string,
    now: Date,
  ): Promise<FlashcardReminderCounts> {
    const grouped = await this.prisma.flashcard.groupBy({
      by: ['state'],
      where: {
        userId,
        dueAt: { lte: now },
      },
      _count: { _all: true },
    });

    let newCount = 0;
    let learningCount = 0;
    let reviewCount = 0;

    for (const row of grouped) {
      if (row.state === FlashcardState.NEW) {
        newCount = row._count._all;
      } else if (row.state === FlashcardState.LEARNING) {
        learningCount = row._count._all;
      } else if (row.state === FlashcardState.REVIEW) {
        reviewCount = row._count._all;
      }
    }

    return { newCount, learningCount, reviewCount };
  }

  /**
   * Race-safe atomic claim using PostgreSQL's unique constraint on `(userId, localDate)`
   * and lease expiration checks (reusing the `IN_PROGRESS:<uuid>` pattern from
   * `DailyReminderProcessor`).
   */
  private async claimDailySlot(
    userId: string,
    localDate: string,
    dueCount: number,
    claimedAt: Date,
    leaseExpiresAt: Date,
    claimToken: string,
  ): Promise<boolean> {
    try {
      await this.prisma.flashcardReminderLog.create({
        data: {
          userId,
          localDate,
          status: 'FAILED',
          dueCount,
          claimedAt,
          leaseExpiresAt,
          error: claimToken,
        },
        select: { id: true },
      });
      return true;
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }

      const reclaimed = await this.prisma.flashcardReminderLog.updateMany({
        where: {
          userId,
          localDate,
          status: 'FAILED',
          OR: [
            { error: null },
            { NOT: { error: { startsWith: CLAIM_IN_PROGRESS_PREFIX } } },
            {
              error: { startsWith: CLAIM_IN_PROGRESS_PREFIX },
              leaseExpiresAt: { lte: claimedAt },
            },
            {
              error: { startsWith: CLAIM_IN_PROGRESS_PREFIX },
              leaseExpiresAt: null,
            },
          ],
        },
        data: {
          dueCount,
          claimedAt,
          leaseExpiresAt,
          error: claimToken,
        },
      });

      return reclaimed.count === 1;
    }
  }
}
