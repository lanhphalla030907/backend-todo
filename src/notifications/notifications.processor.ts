import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelegramService } from '../telegram/telegram.service.js';
import {
  NOTIFICATIONS_QUEUE_NAME,
  NotificationJobData,
  NotificationJobResult,
  getRedisConnectionConfig,
} from './notifications.types.js';

@Injectable()
export class NotificationsProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsProcessor.name);
  private worker: Worker<NotificationJobData, NotificationJobResult> | null =
    null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegramService: TelegramService,
  ) {}

  onModuleInit(): void {
    try {
      const connection = getRedisConnectionConfig();
      this.worker = new Worker<NotificationJobData, NotificationJobResult>(
        NOTIFICATIONS_QUEUE_NAME,
        async (job: Job<NotificationJobData>) =>
          this.processJob(job.data, job.id),
        {
          connection,
          concurrency: 5,
        },
      );

      this.worker.on('error', (error) => {
        this.logger.warn(`Notification worker Redis error: ${error.message}`);
      });

      this.worker.on('failed', (job, error) => {
        this.logger.warn(
          `Notification job ${job?.id ?? 'unknown'} failed (attempt ${job?.attemptsMade ?? 0}): ${error.message}`,
        );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize notifications worker: ${message}`,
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
        `Failed to close notifications worker cleanly: ${message}`,
      );
    } finally {
      this.worker = null;
    }
  }

  async processJob(
    data: NotificationJobData,
    jobId?: string,
  ): Promise<NotificationJobResult> {
    const existingLog = await this.prisma.notificationLog.findFirst({
      where: {
        userId: data.userId,
        taskId: data.taskId,
        channel: 'TELEGRAM',
        status: 'SENT',
        message: {
          contains: data.scheduledFor,
        },
      },
      select: { id: true },
    });

    if (existingLog) {
      this.logger.debug(
        `Skipping duplicate notification job ${jobId ?? data.taskId}`,
      );
      return { status: 'skipped_duplicate' };
    }

    const task = await this.prisma.task.findFirst({
      where: {
        id: data.taskId,
        userId: data.userId,
      },
      select: {
        id: true,
        title: true,
        description: true,
        scheduledAt: true,
        isDone: true,
      },
    });

    if (!task) {
      this.logger.debug(
        `Skipping notification job ${jobId ?? data.taskId}: task not found`,
      );
      return { status: 'skipped_not_found' };
    }

    if (task.isDone) {
      this.logger.debug(
        `Skipping notification job ${jobId ?? data.taskId}: task already completed`,
      );
      return { status: 'skipped_completed' };
    }

    const settings = await this.prisma.notificationSetting.findUnique({
      where: { userId: data.userId },
      select: {
        telegramEnabled: true,
        telegramChatId: true,
      },
    });

    if (!settings || !settings.telegramEnabled) {
      this.logger.debug(
        `Skipping notification job ${jobId ?? data.taskId}: Telegram notifications disabled`,
      );
      return { status: 'skipped_telegram_disabled' };
    }

    if (!settings.telegramChatId) {
      this.logger.debug(
        `Skipping notification job ${jobId ?? data.taskId}: Telegram account not linked`,
      );
      return { status: 'skipped_telegram_not_linked' };
    }

    const message = this.formatReminderMessage(task, data.scheduledFor);
    const delivered = await this.telegramService.sendMessage(
      settings.telegramChatId,
      message,
    );

    if (!delivered) {
      await this.prisma.notificationLog.create({
        data: {
          userId: data.userId,
          taskId: task.id,
          channel: 'TELEGRAM',
          status: 'FAILED',
          message,
          error: 'Telegram delivery failed',
        },
        select: { id: true },
      });

      throw new Error('Telegram notification delivery failed');
    }

    await this.prisma.notificationLog.create({
      data: {
        userId: data.userId,
        taskId: task.id,
        channel: 'TELEGRAM',
        status: 'SENT',
        message,
        sentAt: new Date(),
      },
      select: { id: true },
    });

    this.logger.log(
      `Delivered Telegram notification for job ${jobId ?? task.id}`,
    );

    return { status: 'sent' };
  }

  private formatReminderMessage(
    task: {
      title: string;
      description: string | null;
      scheduledAt: Date;
    },
    scheduledFor: string,
  ): string {
    const lines = [
      `Tomorrow Reminder: ${task.title}`,
      ...(task.description ? [task.description] : []),
      `Scheduled: ${task.scheduledAt.toISOString()}`,
      `Ref: ${scheduledFor}`,
    ];

    return lines.join('\n');
  }
}
