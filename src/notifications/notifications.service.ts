import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  NOTIFICATIONS_QUEUE_NAME,
  NotificationJobData,
  buildNotificationJobId,
  getRedisConnectionConfig,
} from './notifications.types.js';

export const DEFAULT_JOB_ATTEMPTS = 3;
export const DEFAULT_BACKOFF_DELAY_MS = 5000;
export const DEFAULT_REMINDER_MINUTES = 30;

export interface ReminderTaskInput {
  id: string;
  scheduledAt: Date;
  alertAt: Date | null;
  isDone: boolean;
}

export function calculateReminderTime(
  task: Pick<ReminderTaskInput, 'scheduledAt' | 'alertAt' | 'isDone'>,
  reminderMinutesBefore?: number | null,
): Date | null {
  if (task.isDone) {
    return null;
  }

  if (!task.scheduledAt || Number.isNaN(task.scheduledAt.getTime())) {
    return null;
  }

  if (task.alertAt && !Number.isNaN(task.alertAt.getTime())) {
    return task.alertAt;
  }

  const minutes =
    typeof reminderMinutesBefore === 'number' &&
    Number.isFinite(reminderMinutesBefore) &&
    reminderMinutesBefore >= 1
      ? reminderMinutesBefore
      : DEFAULT_REMINDER_MINUTES;

  return new Date(task.scheduledAt.getTime() - minutes * 60 * 1000);
}

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private queue: Queue<NotificationJobData> | null = null;

  onModuleInit(): void {
    try {
      const connection = getRedisConnectionConfig();
      this.queue = new Queue<NotificationJobData>(NOTIFICATIONS_QUEUE_NAME, {
        connection,
        defaultJobOptions: {
          attempts: DEFAULT_JOB_ATTEMPTS,
          backoff: {
            type: 'exponential',
            delay: DEFAULT_BACKOFF_DELAY_MS,
          },
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      });

      this.queue.on('error', (error) => {
        this.logger.warn(`Notification queue Redis error: ${error.message}`);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize notifications queue: ${message}`,
      );
      this.queue = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.queue) {
      return;
    }

    try {
      await this.queue.close();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Failed to close notifications queue cleanly: ${message}`);
    } finally {
      this.queue = null;
    }
  }

  async enqueueNotification(
    data: NotificationJobData,
  ): Promise<{ jobId: string }> {
    if (!this.queue) {
      throw new Error('Notification queue is unavailable');
    }

    const jobId = buildNotificationJobId(data);
    const scheduledTimeMs = new Date(data.scheduledFor).getTime();
    const delay = Number.isNaN(scheduledTimeMs)
      ? 0
      : Math.max(0, scheduledTimeMs - Date.now());

    await this.queue.add(data.notificationType, data, {
      jobId,
      delay,
      attempts: DEFAULT_JOB_ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: DEFAULT_BACKOFF_DELAY_MS,
      },
    });

    this.logger.log(`Queued notification job ${jobId}`);
    return { jobId };
  }

  async scheduleTaskReminder(
    userId: string,
    task: ReminderTaskInput,
    reminderMinutesBefore?: number | null,
  ): Promise<{ jobId: string } | null> {
    const reminderTime = calculateReminderTime(task, reminderMinutesBefore);
    if (!reminderTime) {
      return null;
    }

    if (reminderTime.getTime() <= Date.now()) {
      this.logger.debug(
        `Skipping past reminder for task ${task.id} (${reminderTime.toISOString()})`,
      );
      return null;
    }

    try {
      return await this.enqueueNotification({
        userId,
        taskId: task.id,
        notificationType: 'TASK_REMINDER',
        scheduledFor: reminderTime.toISOString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Failed to schedule reminder for task ${task.id}: ${message}`,
      );
      return null;
    }
  }

  async cancelTaskReminder(taskId: string): Promise<number> {
    if (!this.queue) {
      return 0;
    }

    try {
      const jobs = await this.queue.getJobs(['delayed', 'waiting']);
      let removedCount = 0;

      for (const job of jobs) {
        if (job.data?.taskId === taskId) {
          await job.remove();
          removedCount += 1;
        }
      }

      if (removedCount > 0) {
        this.logger.log(
          `Cancelled ${removedCount} pending reminder job(s) for task ${taskId}`,
        );
      }

      return removedCount;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Failed to cancel pending reminder for task ${taskId}: ${message}`,
      );
      return 0;
    }
  }

  async rescheduleTaskReminder(
    userId: string,
    task: ReminderTaskInput,
    reminderMinutesBefore?: number | null,
  ): Promise<{ jobId: string } | null> {
    await this.cancelTaskReminder(task.id);
    return this.scheduleTaskReminder(userId, task, reminderMinutesBefore);
  }
}
