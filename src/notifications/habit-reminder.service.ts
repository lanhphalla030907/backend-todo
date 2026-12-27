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
import { sanitizeReminderError } from './flashcard-reminder.service.js';
import { getRedisConnectionConfig } from './notifications.types.js';

export const HABIT_REMINDER_QUEUE_NAME = 'habit-daily-reminders';
export const HABIT_REMINDER_SCHEDULER_ID = 'habit-daily-reminder-tick';
export const HABIT_REMINDER_TICK_JOB = 'habit-daily-tick';
export const HABIT_REMINDER_JOB = 'send-habit-reminder';
export const HABIT_REMINDER_BATCH_SIZE = 100;

const HABIT_JOB_ATTEMPTS = 3;
const HABIT_BACKOFF_DELAY_MS = 10_000;
const MAX_HABIT_TITLE_LENGTH = 150;

export {
  DAILY_REMINDER_TIMEZONE as HABIT_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
  getPhnomPenhTimeString,
  sanitizeReminderError,
};

export interface HabitReminderJobData {
  habitId: string;
  userId: string;
  /** Calendar date in YYYY-MM-DD format within Asia/Phnom_Penh. */
  localDate: string;
  /** HH:mm time that triggered enqueue; re-verified against live DB state. */
  scheduledTime: string;
}

export interface HabitReminderJobResult {
  status:
    | 'tick_completed'
    | 'sent'
    | 'skipped_not_found'
    | 'skipped_archived'
    | 'skipped_disabled'
    | 'skipped_time_changed'
    | 'skipped_not_scheduled'
    | 'skipped_already_completed'
    | 'skipped_telegram_disabled'
    | 'skipped_telegram_not_linked'
    | 'skipped_duplicate';
  enqueuedCount?: number;
}

/**
 * Sanitizes a habit title before placing it in a plain-text Telegram message.
 * Strips ASCII control characters to prevent newline/spoofing injection.
 */
export function sanitizeTelegramHabitTitle(rawTitle: string): string {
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
    return 'Untitled habit';
  }

  if (cleaned.length <= MAX_HABIT_TITLE_LENGTH) {
    return cleaned;
  }

  return `${cleaned.slice(0, MAX_HABIT_TITLE_LENGTH - 1)}…`;
}

/**
 * Builds the plain-text Telegram habit reminder message.
 * Never includes private habit descriptions or completion notes.
 */
export function formatHabitReminderMessage(rawTitle: string): string {
  const title = sanitizeTelegramHabitTitle(rawTitle);

  return [
    '🔥 Habit Reminder',
    '',
    "It's time for your habit:",
    `• ${title}`,
    '',
    'Your progress matters. Take a small step today!',
  ].join('\n');
}

export function buildHabitReminderJobId(
  habitId: string,
  localDate: string,
  scheduledTime: string,
): string {
  const hhmm = scheduledTime.replace(':', '');
  return `habit-reminder-${habitId}-${localDate}-${hhmm}`;
}

@Injectable()
export class HabitReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HabitReminderService.name);
  private queue: Queue<HabitReminderJobData | Record<string, never>> | null =
    null;

  async onModuleInit(): Promise<void> {
    try {
      const connection = getRedisConnectionConfig();
      this.queue = new Queue<HabitReminderJobData | Record<string, never>>(
        HABIT_REMINDER_QUEUE_NAME,
        {
          connection,
          defaultJobOptions: {
            attempts: HABIT_JOB_ATTEMPTS,
            backoff: {
              type: 'exponential',
              delay: HABIT_BACKOFF_DELAY_MS,
            },
            removeOnComplete: 200,
            removeOnFail: 500,
          },
        },
      );

      this.queue.on('error', (error) => {
        this.logger.warn(`Habit reminder queue Redis error: ${error.message}`);
      });

      await this.queue.upsertJobScheduler(
        HABIT_REMINDER_SCHEDULER_ID,
        {
          pattern: '* * * * *',
          tz: DAILY_REMINDER_TIMEZONE,
        },
        {
          name: HABIT_REMINDER_TICK_JOB,
          data: {},
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize habit reminder scheduler queue: ${message}`,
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
        `Failed to close habit reminder queue cleanly: ${message}`,
      );
    } finally {
      this.queue = null;
    }
  }

  async enqueueHabitReminder(
    data: HabitReminderJobData,
  ): Promise<{ jobId: string }> {
    if (!this.queue) {
      throw new Error('Habit reminder queue is unavailable');
    }

    const jobId = buildHabitReminderJobId(
      data.habitId,
      data.localDate,
      data.scheduledTime,
    );

    await this.queue.add(HABIT_REMINDER_JOB, data, {
      jobId,
      attempts: HABIT_JOB_ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: HABIT_BACKOFF_DELAY_MS,
      },
    });

    return { jobId };
  }
}
