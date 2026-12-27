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
import {
  HabitScheduleService,
  localDateToUtcMidnight,
} from '../habits/habit-schedule.service.js';
import { CLAIM_IN_PROGRESS_PREFIX } from './daily-reminder.processor.js';
import {
  getDailyReminderLeaseMs,
  getPhnomPenhDateString,
  getPhnomPenhTimeString,
} from './daily-reminder.service.js';
import {
  HABIT_REMINDER_BATCH_SIZE,
  HABIT_REMINDER_JOB,
  HABIT_REMINDER_QUEUE_NAME,
  HABIT_REMINDER_TICK_JOB,
  HabitReminderService,
  formatHabitReminderMessage,
  sanitizeReminderError,
  type HabitReminderJobData,
  type HabitReminderJobResult,
} from './habit-reminder.service.js';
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
 * Processes per-habit daily Telegram reminders on a dedicated BullMQ worker.
 *
 * Reliability note on delivery ambiguity:
 * If Telegram accepts `sendMessage` and delivers the notification, but the worker
 * crashes or loses the HTTP response before updating `habit_reminder_logs` to
 * `SENT`, the expired `IN_PROGRESS:<uuid>` lease will eventually allow a retry.
 * This unavoidable at-least-once edge case exists because Telegram does not
 * provide an idempotency key for `sendMessage`.
 */
@Injectable()
export class HabitReminderProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HabitReminderProcessor.name);
  private worker: Worker<
    HabitReminderJobData | Record<string, never>,
    HabitReminderJobResult
  > | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegramService: TelegramService,
    private readonly habitReminderService: HabitReminderService,
    private readonly habitScheduleService: HabitScheduleService,
  ) {}

  onModuleInit(): void {
    try {
      const connection = getRedisConnectionConfig();
      this.worker = new Worker<
        HabitReminderJobData | Record<string, never>,
        HabitReminderJobResult
      >(
        HABIT_REMINDER_QUEUE_NAME,
        async (job: Job<HabitReminderJobData | Record<string, never>>) => {
          if (job.name === HABIT_REMINDER_TICK_JOB) {
            return this.processTick();
          }

          if (job.name === HABIT_REMINDER_JOB) {
            return this.processHabitReminder(job.data as HabitReminderJobData);
          }

          return { status: 'skipped_disabled' };
        },
        {
          connection,
          concurrency: 5,
        },
      );

      this.worker.on('error', (error) => {
        this.logger.warn(`Habit reminder worker Redis error: ${error.message}`);
      });

      this.worker.on('failed', (job, error) => {
        this.logger.warn(
          `Habit reminder job ${job?.id ?? 'unknown'} failed (attempt ${job?.attemptsMade ?? 0}): ${error.message}`,
        );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize habit reminder worker: ${message}`,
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
        `Failed to close habit reminder worker cleanly: ${message}`,
      );
    } finally {
      this.worker = null;
    }
  }

  /**
   * Runs every minute (cron in Asia/Phnom_Penh).
   * Scans due habits in bounded cursor batches and enqueues one job per habit.
   */
  async processTick(now: Date = new Date()): Promise<HabitReminderJobResult> {
    const localDate = getPhnomPenhDateString(now);
    const currentTime = getPhnomPenhTimeString(now);
    const localDateUtc = localDateToUtcMidnight(localDate);

    let enqueuedCount = 0;
    let cursorId: string | undefined;

    while (true) {
      const batch = await this.prisma.habit.findMany({
        where: {
          reminderEnabled: true,
          reminderTime: currentTime,
          archivedAt: null,
          startDate: { lte: localDateUtc },
        },
        orderBy: { id: 'asc' },
        take: HABIT_REMINDER_BATCH_SIZE,
        ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
        select: {
          id: true,
          userId: true,
          frequency: true,
          scheduledDays: true,
          startDate: true,
        },
      });

      if (batch.length === 0) {
        break;
      }

      for (const habit of batch) {
        if (!this.habitScheduleService.isScheduledOnDate(habit, localDate)) {
          continue;
        }

        try {
          await this.habitReminderService.enqueueHabitReminder({
            habitId: habit.id,
            userId: habit.userId,
            localDate,
            scheduledTime: currentTime,
          });
          enqueuedCount += 1;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Unknown error';
          this.logger.warn(
            `Failed to enqueue habit reminder for habit ${habit.id}: ${message}`,
          );
        }
      }

      if (batch.length < HABIT_REMINDER_BATCH_SIZE) {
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
   * Re-verifies live DB state and delivers at most ONE Telegram reminder per
   * habit per local calendar date (`Asia/Phnom_Penh`), backed by a unique
   * constraint on `(habitId, localDate)` and lease/fencing-token claims.
   */
  async processHabitReminder(
    data: HabitReminderJobData,
    now: Date = new Date(),
  ): Promise<HabitReminderJobResult> {
    const { habitId, userId, localDate, scheduledTime } = data;

    // Select only scheduling & title fields — never private descriptions or notes.
    const habit = await this.prisma.habit.findFirst({
      where: { id: habitId, userId },
      select: {
        id: true,
        userId: true,
        title: true,
        frequency: true,
        scheduledDays: true,
        startDate: true,
        archivedAt: true,
        reminderEnabled: true,
        reminderTime: true,
      },
    });

    if (!habit) {
      return { status: 'skipped_not_found' };
    }

    if (habit.archivedAt) {
      return { status: 'skipped_archived' };
    }

    if (!habit.reminderEnabled) {
      return { status: 'skipped_disabled' };
    }

    if (habit.reminderTime !== scheduledTime) {
      return { status: 'skipped_time_changed' };
    }

    if (!this.habitScheduleService.isScheduledOnDate(habit, localDate)) {
      return { status: 'skipped_not_scheduled' };
    }

    const setting = await this.prisma.notificationSetting.findUnique({
      where: { userId },
      select: {
        telegramEnabled: true,
        telegramChatId: true,
      },
    });

    if (!setting || !setting.telegramEnabled) {
      return { status: 'skipped_telegram_disabled' };
    }

    if (!setting.telegramChatId) {
      return { status: 'skipped_telegram_not_linked' };
    }

    // Fast path: skip if already SENT today or currently held under an active lease.
    const existing = await this.prisma.habitReminderLog.findUnique({
      where: {
        habitId_localDate: { habitId, localDate },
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

    // Skip if already completed today (live check against DB).
    const completion = await this.prisma.habitCompletion.findUnique({
      where: {
        habitId_completedDate: {
          habitId,
          completedDate: localDateToUtcMidnight(localDate),
        },
      },
      select: { id: true },
    });

    if (completion) {
      return { status: 'skipped_already_completed' };
    }

    const leaseMs = getDailyReminderLeaseMs();
    const claimToken = `${CLAIM_IN_PROGRESS_PREFIX}:${randomUUID()}`;
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);

    const claimed = await this.claimSlot(
      habitId,
      userId,
      localDate,
      now,
      leaseExpiresAt,
      claimToken,
    );

    if (!claimed) {
      return { status: 'skipped_duplicate' };
    }

    const message = formatHabitReminderMessage(habit.title);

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
      await this.prisma.habitReminderLog.updateMany({
        where: {
          habitId,
          localDate,
          status: 'FAILED',
          error: claimToken,
        },
        data: {
          status: 'FAILED',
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

      throw new Error('Habit reminder Telegram delivery failed');
    }

    const sentAt = new Date();
    await this.prisma.habitReminderLog.updateMany({
      where: {
        habitId,
        localDate,
        status: 'FAILED',
        error: claimToken,
      },
      data: {
        status: 'SENT',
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
      `Delivered habit reminder for habit ${habitId} (user ${userId}, ${localDate})`,
    );

    return { status: 'sent' };
  }

  private async claimSlot(
    habitId: string,
    userId: string,
    localDate: string,
    claimedAt: Date,
    leaseExpiresAt: Date,
    claimToken: string,
  ): Promise<boolean> {
    try {
      await this.prisma.habitReminderLog.create({
        data: {
          habitId,
          userId,
          localDate,
          status: 'FAILED',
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

      const reclaimed = await this.prisma.habitReminderLog.updateMany({
        where: {
          habitId,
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
          claimedAt,
          leaseExpiresAt,
          error: claimToken,
        },
      });

      return reclaimed.count === 1;
    }
  }
}
