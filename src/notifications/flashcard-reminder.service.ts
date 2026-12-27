import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  DAILY_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
  getPhnomPenhTimeString,
} from './daily-reminder.service.js';
import { getRedisConnectionConfig } from './notifications.types.js';

export const FLASHCARD_REMINDER_QUEUE_NAME = 'flashcard-daily-reminders';
export const FLASHCARD_REMINDER_SCHEDULER_ID = 'flashcard-daily-reminder-tick';
export const FLASHCARD_REMINDER_TICK_JOB = 'flashcard-daily-tick';
export const FLASHCARD_REMINDER_USER_JOB = 'send-flashcard-reminder';
export const DEFAULT_FLASHCARD_REMINDER_TIME = '09:00';
export const FLASHCARD_REMINDER_BATCH_SIZE = 100;

const FLASHCARD_JOB_ATTEMPTS = 3;
const FLASHCARD_BACKOFF_DELAY_MS = 10_000;
const MAX_ERROR_MESSAGE_LENGTH = 300;

export {
  DAILY_REMINDER_TIMEZONE as FLASHCARD_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
  getPhnomPenhTimeString,
};

export interface FlashcardReminderCounts {
  newCount: number;
  learningCount: number;
  reviewCount: number;
}

export interface FlashcardReminderJobData {
  userId: string;
  /** Calendar date in YYYY-MM-DD format within Asia/Phnom_Penh. */
  localDate: string;
}

export interface FlashcardReminderJobResult {
  status:
    | 'tick_completed'
    | 'sent'
    | 'skipped_disabled'
    | 'skipped_telegram_disabled'
    | 'skipped_telegram_not_linked'
    | 'skipped_no_due_cards'
    | 'skipped_duplicate';
  enqueuedCount?: number;
  dueCount?: number;
}

/**
 * Sanitizes and bounds error messages before persisting them to `flashcard_reminder_logs`.
 * Strips ASCII control characters to keep logs clean and single-line safe.
 */
export function sanitizeReminderError(rawError: string): string {
  const cleaned = rawError
    .split('')
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : ch;
    })
    .join('')
    .replaceAll(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return 'Telegram delivery failed';
  }

  if (cleaned.length <= MAX_ERROR_MESSAGE_LENGTH) {
    return cleaned;
  }

  return `${cleaned.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…`;
}

/**
 * Builds the plain-text Telegram daily flashcard reminder message.
 * Never includes flashcard question or answer content.
 */
export function formatFlashcardDailyReminderMessage(
  counts: FlashcardReminderCounts,
): string {
  const total = counts.newCount + counts.learningCount + counts.reviewCount;
  const noun = total === 1 ? 'card' : 'cards';

  return [
    '📚 Tomorrow — Flashcard Review',
    '',
    `You have ${total} ${noun} waiting for review.`,
    '',
    `• New: ${counts.newCount}`,
    `• Learning: ${counts.learningCount}`,
    `• Review: ${counts.reviewCount}`,
    '',
    'Take a few minutes to strengthen your memory today.',
    '',
    'Open Tomorrow to start reviewing.',
  ].join('\n');
}

export function buildFlashcardReminderJobId(
  userId: string,
  localDate: string,
  scheduledTime: string,
): string {
  const hhmm = scheduledTime.replace(':', '');
  return `flashcard-reminder-${userId}-${localDate}-${hhmm}`;
}

@Injectable()
export class FlashcardReminderService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FlashcardReminderService.name);
  private queue: Queue<FlashcardReminderJobData | Record<string, never>> | null =
    null;

  async onModuleInit(): Promise<void> {
    try {
      const connection = getRedisConnectionConfig();
      this.queue = new Queue<FlashcardReminderJobData | Record<string, never>>(
        FLASHCARD_REMINDER_QUEUE_NAME,
        {
          connection,
          defaultJobOptions: {
            attempts: FLASHCARD_JOB_ATTEMPTS,
            backoff: {
              type: 'exponential',
              delay: FLASHCARD_BACKOFF_DELAY_MS,
            },
            removeOnComplete: 200,
            removeOnFail: 500,
          },
        },
      );

      this.queue.on('error', (error) => {
        this.logger.warn(
          `Flashcard reminder queue Redis error: ${error.message}`,
        );
      });

      await this.queue.upsertJobScheduler(
        FLASHCARD_REMINDER_SCHEDULER_ID,
        {
          pattern: '* * * * *',
          tz: DAILY_REMINDER_TIMEZONE,
        },
        {
          name: FLASHCARD_REMINDER_TICK_JOB,
          data: {},
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize flashcard reminder scheduler queue: ${message}`,
      );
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
        `Failed to close flashcard reminder queue cleanly: ${message}`,
      );
    } finally {
      this.queue = null;
    }
  }

  async enqueueUserFlashcardReminder(
    userId: string,
    localDate: string,
    scheduledTime: string,
  ): Promise<{ jobId: string }> {
    if (!this.queue) {
      throw new Error('Flashcard reminder queue is unavailable');
    }

    const jobId = buildFlashcardReminderJobId(userId, localDate, scheduledTime);
    await this.queue.add(
      FLASHCARD_REMINDER_USER_JOB,
      { userId, localDate },
      {
        jobId,
        attempts: FLASHCARD_JOB_ATTEMPTS,
        backoff: {
          type: 'exponential',
          delay: FLASHCARD_BACKOFF_DELAY_MS,
        },
      },
    );

    return { jobId };
  }
}
