import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { getRedisConnectionConfig } from './notifications.types.js';

export const DAILY_REMINDER_QUEUE_NAME = 'daily-incomplete-reminders';
export const DAILY_REMINDER_SCHEDULER_ID = 'daily-incomplete-reminder-tick';
export const DAILY_REMINDER_TICK_JOB = 'daily-tick';
export const DAILY_REMINDER_USER_JOB = 'send-daily-incomplete';
export const DEFAULT_DAILY_REMINDER_TIME = '20:00';
export const DAILY_REMINDER_TIMEZONE = 'Asia/Phnom_Penh';
export const DAILY_REMINDER_TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DEFAULT_DAILY_REMINDER_LEASE_SECONDS = 120;
const MIN_DAILY_REMINDER_LEASE_SECONDS = 10;
const MAX_DAILY_REMINDER_LEASE_SECONDS = 3600;

/**
 * Resolves the configurable IN_PROGRESS claim lease duration in milliseconds.
 * Defaults to 120s so transient Telegram requests finish comfortably while
 * crashed workers release locks within 2 minutes.
 */
export function getDailyReminderLeaseMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.DAILY_REMINDER_LEASE_SECONDS?.trim();
  if (!raw) {
    return DEFAULT_DAILY_REMINDER_LEASE_SECONDS * 1000;
  }

  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_DAILY_REMINDER_LEASE_SECONDS ||
    parsed > MAX_DAILY_REMINDER_LEASE_SECONDS
  ) {
    throw new Error(
      `Invalid DAILY_REMINDER_LEASE_SECONDS: expected an integer between ${MIN_DAILY_REMINDER_LEASE_SECONDS} and ${MAX_DAILY_REMINDER_LEASE_SECONDS}, got "${raw}"`,
    );
  }

  return parsed * 1000;
}

const MAX_TASK_TITLE_LENGTH = 200;
const DAILY_JOB_ATTEMPTS = 3;
const DAILY_BACKOFF_DELAY_MS = 10_000;

export interface DailyReminderJobData {
  userId: string;
  /** Calendar date in YYYY-MM-DD format within Asia/Phnom_Penh. */
  localDate: string;
}

export interface DailyReminderJobResult {
  status:
    | 'tick_completed'
    | 'sent'
    | 'skipped_disabled'
    | 'skipped_telegram_disabled'
    | 'skipped_telegram_not_linked'
    | 'skipped_no_incomplete_tasks'
    | 'skipped_duplicate';
  enqueuedCount?: number;
  taskCount?: number;
}

/** Returns the current calendar date (`YYYY-MM-DD`) in `Asia/Phnom_Penh`. */
export function getPhnomPenhDateString(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: DAILY_REMINDER_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Returns the current clock time (`HH:mm`, 24-hour) in `Asia/Phnom_Penh`. */
export function getPhnomPenhTimeString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: DAILY_REMINDER_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
  return `${hour}:${minute}`;
}

/**
 * Sanitizes task titles before embedding them in a plain-text Telegram message.
 * Collapses control characters and newlines to prevent fake numbered-line spoofing
 * and trims overly long titles. Telegram is called without `parse_mode`, so
 * Markdown/HTML characters are rendered literally and cannot execute formatting injection.
 */
export function sanitizeTelegramTaskTitle(rawTitle: string): string {
  const cleaned = rawTitle
    // Replace ASCII control characters (including CR/LF/TAB) with a space.
    .replaceAll(/[\x00-\x1F\x7F]+/g, ' ')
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

/** Builds a single consolidated motivating Telegram message for unfinished tasks. */
export function formatDailyIncompleteTasksMessage(titles: string[]): string {
  const count = titles.length;
  const noun = count === 1 ? 'task' : 'tasks';
  const taskLines = titles.map(
    (title, index) => `${index + 1}. ${sanitizeTelegramTaskTitle(title)}`,
  );

  return [
    'Tomorrow — Daily Task Reminder',
    '',
    "Don't give up! 💪",
    '',
    `You still have ${count} unfinished ${noun} today:`,
    '',
    ...taskLines,
    '',
    'You still have time. Take one small step and finish what you started!',
    '',
    'Keep moving forward! 🚀',
  ].join('\n');
}

export function buildDailyReminderJobId(
  userId: string,
  localDate: string,
  scheduledTime: string,
): string {
  const hhmm = scheduledTime.replace(':', '');
  return `daily-incomplete-${userId}-${localDate}-${hhmm}`;
}

@Injectable()
export class DailyReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DailyReminderService.name);
  private queue: Queue<DailyReminderJobData | Record<string, never>> | null =
    null;

  async onModuleInit(): Promise<void> {
    try {
      const connection = getRedisConnectionConfig();
      this.queue = new Queue<DailyReminderJobData | Record<string, never>>(
        DAILY_REMINDER_QUEUE_NAME,
        {
          connection,
          defaultJobOptions: {
            attempts: DAILY_JOB_ATTEMPTS,
            backoff: {
              type: 'exponential',
              delay: DAILY_BACKOFF_DELAY_MS,
            },
            removeOnComplete: 200,
            removeOnFail: 500,
          },
        },
      );

      this.queue.on('error', (error) => {
        this.logger.warn(`Daily reminder queue Redis error: ${error.message}`);
      });

      await this.queue.upsertJobScheduler(
        DAILY_REMINDER_SCHEDULER_ID,
        {
          pattern: '* * * * *',
          tz: DAILY_REMINDER_TIMEZONE,
        },
        {
          name: DAILY_REMINDER_TICK_JOB,
          data: {},
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to initialize daily reminder scheduler queue: ${message}`,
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
        `Failed to close daily reminder queue cleanly: ${message}`,
      );
    } finally {
      this.queue = null;
    }
  }

  async enqueueUserDailyReminder(
    userId: string,
    localDate: string,
    scheduledTime: string,
  ): Promise<{ jobId: string }> {
    if (!this.queue) {
      throw new Error('Daily reminder queue is unavailable');
    }

    const jobId = buildDailyReminderJobId(userId, localDate, scheduledTime);
    await this.queue.add(
      DAILY_REMINDER_USER_JOB,
      { userId, localDate },
      {
        jobId,
        attempts: DAILY_JOB_ATTEMPTS,
        backoff: {
          type: 'exponential',
          delay: DAILY_BACKOFF_DELAY_MS,
        },
      },
    );

    return { jobId };
  }
}
