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
import { FocusSessionStatus } from '../generated/prisma/enums.js';
import { CLAIM_IN_PROGRESS_PREFIX } from './daily-reminder.processor.js';
import { getDailyReminderLeaseMs } from './daily-reminder.service.js';
import {
  FOCUS_COMPLETED_JOB,
  FOCUS_NOTIFICATION_BATCH_SIZE,
  FOCUS_NOTIFICATION_QUEUE_NAME,
  FOCUS_NOTIFICATION_RECOVERY_JOB,
  FocusNotificationService,
  formatFocusNotificationMessage,
  sanitizeReminderError,
  type FocusNotificationJobData,
  type FocusNotificationJobResult,
} from './focus-notification.service.js';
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
@Injectable()
export class FocusNotificationProcessor
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FocusNotificationProcessor.name);
  private worker: Worker<
    FocusNotificationJobData | Record<string, never>,
    FocusNotificationJobResult
  > | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegramService: TelegramService,
    private readonly focusNotificationService: FocusNotificationService,
  ) {}

  onModuleInit(): void {
    try {
      const connection = getRedisConnectionConfig();
      this.worker = new Worker<
        FocusNotificationJobData | Record<string, never>,
        FocusNotificationJobResult
      >(
        FOCUS_NOTIFICATION_QUEUE_NAME,
        async (job: Job<FocusNotificationJobData | Record<string, never>>) => {
          if (job.name === FOCUS_NOTIFICATION_RECOVERY_JOB) {
            return this.processRecoveryTick();
          }
          if (job.name === FOCUS_COMPLETED_JOB) {
            return this.processCompletedSession(
              job.data as FocusNotificationJobData,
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
          `Focus notification worker Redis error: ${error.message}`,
        );
      });

      this.worker.on('failed', (job, error) => {
        this.logger.warn(
          `Focus notification job ${job?.id ?? 'unknown'} failed (attempt ${job?.attemptsMade ?? 0}): ${error.message}`,
        );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize focus notification worker: ${message}`,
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
        `Failed to close focus notification worker cleanly: ${message}`,
      );
    } finally {
      this.worker = null;
    }
  }

  /**
   * Scans durable outbox rows in `focus_notification_logs` (bounded cursor batches)
   * and re-enqueues pending, failed, or expired-lease entries so Redis outages
   * or process restarts never permanently lose completion notifications.
   */
  async processRecoveryTick(
    now: Date = new Date(),
  ): Promise<FocusNotificationJobResult> {
    let enqueuedCount = 0;
    let cursorId: string | undefined;

    while (true) {
      const batch = await this.prisma.focusNotificationLog.findMany({
        where: {
          status: 'FAILED',
          OR: [
            { error: null },
            { NOT: { error: { startsWith: CLAIM_IN_PROGRESS_PREFIX } } },
            {
              error: { startsWith: CLAIM_IN_PROGRESS_PREFIX },
              leaseExpiresAt: { lte: now },
            },
            {
              error: { startsWith: CLAIM_IN_PROGRESS_PREFIX },
              leaseExpiresAt: null,
            },
          ],
        },
        orderBy: { id: 'asc' },
        take: FOCUS_NOTIFICATION_BATCH_SIZE,
        ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
        select: {
          id: true,
          sessionId: true,
          userId: true,
        },
      });

      if (batch.length === 0) {
        break;
      }

      for (const row of batch) {
        try {
          await this.focusNotificationService.enqueueCompletedSession(
            row.userId,
            row.sessionId,
          );
          enqueuedCount += 1;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Unknown error';
          this.logger.warn(
            `Failed to recover focus notification for session ${row.sessionId}: ${message}`,
          );
        }
      }

      if (batch.length < FOCUS_NOTIFICATION_BATCH_SIZE) {
        break;
      }

      cursorId = batch[batch.length - 1]?.id;
    }

    return {
      status: 'recovery_completed',
      enqueuedCount,
    };
  }

  async processCompletedSession(
    data: FocusNotificationJobData,
    now: Date = new Date(),
  ): Promise<FocusNotificationJobResult> {
    const { sessionId, userId } = data;

    const session = await this.prisma.focusSession.findFirst({
      where: { id: sessionId, userId },
      select: {
        id: true,
        type: true,
        status: true,
        actualDurationSeconds: true,
        taskId: true,
        task: {
          select: {
            title: true,
          },
        },
      },
    });

    if (!session) {
      return { status: 'skipped_not_found' };
    }

    if (session.status !== FocusSessionStatus.COMPLETED) {
      return { status: 'skipped_not_completed' };
    }

    const setting = await this.prisma.notificationSetting.findUnique({
      where: { userId },
      select: {
        telegramEnabled: true,
        telegramChatId: true,
        focusNotificationEnabled: true,
      },
    });

    if (!setting || !setting.focusNotificationEnabled) {
      return { status: 'skipped_disabled' };
    }

    if (!setting.telegramEnabled) {
      return { status: 'skipped_telegram_disabled' };
    }

    if (!setting.telegramChatId) {
      return { status: 'skipped_telegram_not_linked' };
    }

    // Fast path: skip if already SENT or held under an active lease.
    const existing = await this.prisma.focusNotificationLog.findUnique({
      where: { sessionId },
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

    const leaseMs = getDailyReminderLeaseMs();
    const claimToken = `${CLAIM_IN_PROGRESS_PREFIX}:${randomUUID()}`;
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);

    const claimed = await this.claimSlot(
      sessionId,
      userId,
      now,
      leaseExpiresAt,
      claimToken,
    );

    if (!claimed) {
      return { status: 'skipped_duplicate' };
    }

    const message = formatFocusNotificationMessage({
      type: session.type,
      actualDurationSeconds: session.actualDurationSeconds ?? 0,
      taskTitle: session.task?.title ?? null,
    });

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
      await this.prisma.focusNotificationLog.updateMany({
        where: {
          sessionId,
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
          taskId: session.taskId ?? null,
          channel: 'TELEGRAM',
          status: 'FAILED',
          message,
          error: sanitizedError,
        },
        select: { id: true },
      });

      throw new Error('Focus notification Telegram delivery failed');
    }

    const sentAt = new Date();
    await this.prisma.focusNotificationLog.updateMany({
      where: {
        sessionId,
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
        taskId: session.taskId ?? null,
        channel: 'TELEGRAM',
        status: 'SENT',
        message,
        sentAt,
      },
      select: { id: true },
    });

    this.logger.log(
      `Delivered focus completion notification for session ${sessionId} (user ${userId})`,
    );

    return { status: 'sent' };
  }

  private async claimSlot(
    sessionId: string,
    userId: string,
    claimedAt: Date,
    leaseExpiresAt: Date,
    claimToken: string,
  ): Promise<boolean> {
    try {
      await this.prisma.focusNotificationLog.create({
        data: {
          sessionId,
          userId,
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

      const reclaimed = await this.prisma.focusNotificationLog.updateMany({
        where: {
          sessionId,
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
