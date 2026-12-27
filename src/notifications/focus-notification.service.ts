import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { FocusSessionType } from '../generated/prisma/enums.js';
import { sanitizeReminderError } from './flashcard-reminder.service.js';
import { getRedisConnectionConfig } from './notifications.types.js';

export const FOCUS_NOTIFICATION_QUEUE_NAME = 'focus-session-notifications';
export const FOCUS_COMPLETED_JOB = 'send-focus-completed';
export const FOCUS_NOTIFICATION_RECOVERY_SCHEDULER_ID =
  'focus-notification-recovery-tick';
export const FOCUS_NOTIFICATION_RECOVERY_JOB = 'focus-recovery-tick';
export const FOCUS_NOTIFICATION_PENDING_ERROR = 'PENDING_ENQUEUE';
export const FOCUS_NOTIFICATION_BATCH_SIZE = 100;

const FOCUS_JOB_ATTEMPTS = 3;
const FOCUS_BACKOFF_DELAY_MS = 10_000;
const MAX_TASK_TITLE_LENGTH = 150;

export { sanitizeReminderError };

export interface FocusNotificationJobData {
  sessionId: string;
  userId: string;
}

export interface FocusNotificationJobResult {
  status:
    | 'recovery_completed'
    | 'sent'
    | 'skipped_not_found'
    | 'skipped_not_completed'
    | 'skipped_disabled'
    | 'skipped_telegram_disabled'
    | 'skipped_telegram_not_linked'
    | 'skipped_duplicate';
  enqueuedCount?: number;
}

export function sanitizeFocusTaskTitle(rawTitle: string): string {
  const cleaned = rawTitle
    .split('')
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : ch;
    })
    .join('')
    .replaceAll(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return 'Untitled task';
  }

  if (cleaned.length <= MAX_TASK_TITLE_LENGTH) {
    return cleaned;
  }

  return `${cleaned.slice(0, MAX_TASK_TITLE_LENGTH - 1)}…`;
}

export function formatFocusDuration(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(Math.max(0, seconds) / 60));
  return totalMinutes === 1 ? '1 minute' : `${totalMinutes} minutes`;
}

/**
 * Builds plain-text Telegram notifications for completed Focus/Break sessions.
 * Never includes private task descriptions or notes.
 */
export function formatFocusNotificationMessage(input: {
  type: FocusSessionType;
  actualDurationSeconds: number;
  taskTitle?: string | null;
}): string {
  if (input.type === FocusSessionType.SHORT_BREAK) {
    return [
      '☕ Short Break Finished',
      '',
      'Your break is over. Ready to focus again?',
    ].join('\n');
  }

  if (input.type === FocusSessionType.LONG_BREAK) {
    return [
      '🌿 Long Break Finished',
      '',
      'Take a breath and get ready for your next session.',
    ].join('\n');
  }

  const lines = ['🎯 Focus Session Completed', ''];
  if (input.taskTitle) {
    lines.push(`Task: ${sanitizeFocusTaskTitle(input.taskTitle)}`);
  }
  lines.push(`Focused: ${formatFocusDuration(input.actualDurationSeconds)}`);
  lines.push('');
  lines.push('Great work! Keep going.');
  return lines.join('\n');
}

export function buildFocusNotificationJobId(sessionId: string): string {
  return `focus-completed-${sessionId}`;
}

@Injectable()
export class FocusNotificationService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FocusNotificationService.name);
  private queue: Queue<FocusNotificationJobData | Record<string, never>> | null =
    null;

  async onModuleInit(): Promise<void> {
    try {
      const connection = getRedisConnectionConfig();
      this.queue = new Queue<FocusNotificationJobData | Record<string, never>>(
        FOCUS_NOTIFICATION_QUEUE_NAME,
        {
          connection,
          defaultJobOptions: {
            attempts: FOCUS_JOB_ATTEMPTS,
            backoff: {
              type: 'exponential',
              delay: FOCUS_BACKOFF_DELAY_MS,
            },
            removeOnComplete: 200,
            removeOnFail: 500,
          },
        },
      );

      this.queue.on('error', (error) => {
        this.logger.warn(
          `Focus notification queue Redis error: ${error.message}`,
        );
      });

      await this.queue.upsertJobScheduler(
        FOCUS_NOTIFICATION_RECOVERY_SCHEDULER_ID,
        {
          pattern: '* * * * *',
        },
        {
          name: FOCUS_NOTIFICATION_RECOVERY_JOB,
          data: {},
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize focus notification queue: ${message}`,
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
      this.logger.warn(
        `Failed to close focus notification queue cleanly: ${message}`,
      );
    } finally {
      this.queue = null;
    }
  }

  async enqueueCompletedSession(
    userId: string,
    sessionId: string,
  ): Promise<{ jobId: string }> {
    if (!this.queue) {
      throw new Error('Focus notification queue is unavailable');
    }

    const jobId = buildFocusNotificationJobId(sessionId);
    await this.queue.add(
      FOCUS_COMPLETED_JOB,
      { userId, sessionId },
      {
        jobId,
        attempts: FOCUS_JOB_ATTEMPTS,
        backoff: {
          type: 'exponential',
          delay: FOCUS_BACKOFF_DELAY_MS,
        },
      },
    );

    return { jobId };
  }
}
