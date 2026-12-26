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
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import {
  DAILY_REMINDER_QUEUE_NAME,
  DAILY_REMINDER_TICK_JOB,
  DAILY_REMINDER_TIMEZONE,
  DAILY_REMINDER_USER_JOB,
  DailyReminderService,
  formatDailyIncompleteTasksMessage,
  getDailyReminderLeaseMs,
  getPhnomPenhDateString,
  getPhnomPenhTimeString,
  type DailyReminderJobData,
  type DailyReminderJobResult,
} from './daily-reminder.service.js';
import { getRedisConnectionConfig } from './notifications.types.js';

export const CLAIM_IN_PROGRESS_PREFIX = 'IN_PROGRESS';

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
 * Processes daily incomplete-task reminders on a dedicated BullMQ worker so
 * task-specific reminders in `NotificationsProcessor` are never blocked.
 */
@Injectable()
export class DailyReminderProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DailyReminderProcessor.name);
  private worker: Worker<
    DailyReminderJobData | Record<string, never>,
    DailyReminderJobResult
  > | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegramService: TelegramService,
    private readonly dailyReminderService: DailyReminderService,
  ) {}

  onModuleInit(): void {
    try {
      const connection = getRedisConnectionConfig();
      this.worker = new Worker<
        DailyReminderJobData | Record<string, never>,
        DailyReminderJobResult
      >(
        DAILY_REMINDER_QUEUE_NAME,
        async (job: Job<DailyReminderJobData | Record<string, never>>) => {
          if (job.name === DAILY_REMINDER_TICK_JOB) {
            return this.processTick();
          }

          if (job.name === DAILY_REMINDER_USER_JOB) {
            const data = job.data as DailyReminderJobData;
            return this.processUserDailyReminder(data.userId, data.localDate);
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
          `Daily reminder worker Redis error: ${error.message}`,
        );
      });

      this.worker.on('failed', (job, error) => {
        this.logger.warn(
          `Daily reminder job ${job?.id ?? 'unknown'} failed (attempt ${job?.attemptsMade ?? 0}): ${error.message}`,
        );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize daily reminder worker: ${message}`,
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
        `Failed to close daily reminder worker cleanly: ${message}`,
      );
    } finally {
      this.worker = null;
    }
  }

  /**
   * Runs every minute (cron in Asia/Phnom_Penh).
   * Enqueues one per-user job for each eligible user whose configured HH:mm matches now.
   */
  async processTick(now: Date = new Date()): Promise<DailyReminderJobResult> {
    const localDate = getPhnomPenhDateString(now);
    const currentTime = getPhnomPenhTimeString(now);

    const eligibleSettings = await this.prisma.notificationSetting.findMany({
      where: {
        telegramEnabled: true,
        telegramChatId: { not: null },
        dailyReminderEnabled: true,
        dailyReminderTime: currentTime,
      },
      select: {
        userId: true,
      },
    });

    let enqueuedCount = 0;

    for (const setting of eligibleSettings) {
      try {
        await this.dailyReminderService.enqueueUserDailyReminder(
          setting.userId,
          localDate,
          currentTime,
        );
        enqueuedCount += 1;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.warn(
          `Failed to enqueue daily reminder for user ${setting.userId}: ${message}`,
        );
      }
    }

    return {
      status: 'tick_completed',
      enqueuedCount,
    };
  }

  /**
   * Checks unfinished tasks for `localDate` (Asia/Phnom_Penh) and sends at most
   * ONE consolidated Telegram message per user per day, backed by a PostgreSQL
   * unique constraint on `(userId, localDate)` and lease-based stale lock recovery.
   */
  async processUserDailyReminder(
    userId: string,
    localDate: string,
    now: Date = new Date(),
  ): Promise<DailyReminderJobResult> {
    const setting = await this.prisma.notificationSetting.findUnique({
      where: { userId },
      select: {
        telegramEnabled: true,
        telegramChatId: true,
        dailyReminderEnabled: true,
      },
    });

    if (!setting || !setting.dailyReminderEnabled) {
      return { status: 'skipped_disabled' };
    }

    if (!setting.telegramEnabled) {
      return { status: 'skipped_telegram_disabled' };
    }

    if (!setting.telegramChatId) {
      return { status: 'skipped_telegram_not_linked' };
    }

    // Fast path: skip if already SENT today or currently held under an active lease.
    const existing = await this.prisma.dailyReminderLog.findUnique({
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

    // Compute exact UTC half-open bounds [start, end) for the Phnom Penh calendar day.
    const { start, end } = getUtcRangeForLocalDate(
      localDate,
      DAILY_REMINDER_TIMEZONE,
    );

    const incompleteTasks = await this.prisma.task.findMany({
      where: {
        userId,
        isDone: false,
        scheduledAt: {
          gte: start,
          lt: end,
        },
      },
      orderBy: { scheduledAt: 'asc' },
      select: {
        id: true,
        title: true,
      },
    });

    if (incompleteTasks.length === 0) {
      return { status: 'skipped_no_incomplete_tasks', taskCount: 0 };
    }

    const leaseMs = getDailyReminderLeaseMs();
    const claimToken = `${CLAIM_IN_PROGRESS_PREFIX}:${randomUUID()}`;
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);

    // Atomically claim or reclaim an expired/failed daily slot before calling Telegram.
    const claimed = await this.claimDailySlot(
      userId,
      localDate,
      incompleteTasks.length,
      now,
      leaseExpiresAt,
      claimToken,
    );

    if (!claimed) {
      return { status: 'skipped_duplicate' };
    }

    const message = formatDailyIncompleteTasksMessage(
      incompleteTasks.map((task) => task.title),
    );

    const delivered = await this.telegramService.sendMessage(
      setting.telegramChatId,
      message,
    );

    if (!delivered) {
      // Only release the lock if we still own this exact claimToken (fencing check).
      await this.prisma.dailyReminderLog.updateMany({
        where: {
          userId,
          localDate,
          status: 'FAILED',
          error: claimToken,
        },
        data: {
          status: 'FAILED',
          taskCount: incompleteTasks.length,
          leaseExpiresAt: null,
          error: 'Telegram delivery failed',
        },
      });

      await this.prisma.notificationLog.create({
        data: {
          userId,
          channel: 'TELEGRAM',
          status: 'FAILED',
          message,
          error: 'Telegram delivery failed',
        },
        select: { id: true },
      });

      throw new Error('Daily incomplete task Telegram delivery failed');
    }

    const sentAt = new Date();
    // Only transition to SENT if we still own this exact claimToken (fencing check).
    await this.prisma.dailyReminderLog.updateMany({
      where: {
        userId,
        localDate,
        status: 'FAILED',
        error: claimToken,
      },
      data: {
        status: 'SENT',
        taskCount: incompleteTasks.length,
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
      `Delivered daily incomplete-task reminder for user ${userId} (${localDate}, ${incompleteTasks.length} task(s))`,
    );

    return {
      status: 'sent',
      taskCount: incompleteTasks.length,
    };
  }

  /**
   * Race-safe atomic claim using PostgreSQL's unique constraint on `(userId, localDate)`
   * and lease expiration checks.
   *
   * - SENT rows can NEVER be reclaimed.
   * - Active IN_PROGRESS leases (`leaseExpiresAt > now`) block concurrent claims.
   * - Expired IN_PROGRESS leases (`leaseExpiresAt <= now`), legacy null-lease
   *   IN_PROGRESS rows, and previously FAILED rows can be atomically reclaimed
   *   by strictly one worker.
   */
  private async claimDailySlot(
    userId: string,
    localDate: string,
    taskCount: number,
    claimedAt: Date,
    leaseExpiresAt: Date,
    claimToken: string,
  ): Promise<boolean> {
    try {
      await this.prisma.dailyReminderLog.create({
        data: {
          userId,
          localDate,
          status: 'FAILED',
          taskCount,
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

      const reclaimed = await this.prisma.dailyReminderLog.updateMany({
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
          taskCount,
          claimedAt,
          leaseExpiresAt,
          error: claimToken,
        },
      });

      return reclaimed.count === 1;
    }
  }
}
