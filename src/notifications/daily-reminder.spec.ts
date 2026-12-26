import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelegramService } from '../telegram/telegram.service.js';
import {
  DAILY_REMINDER_TIME_REGEX,
  DailyReminderService,
  DEFAULT_DAILY_REMINDER_LEASE_SECONDS,
  buildDailyReminderJobId,
  formatDailyIncompleteTasksMessage,
  getDailyReminderLeaseMs,
  getPhnomPenhDateString,
  getPhnomPenhTimeString,
  sanitizeTelegramTaskTitle,
} from './daily-reminder.service.js';
import {
  CLAIM_IN_PROGRESS_PREFIX,
  DailyReminderProcessor,
} from './daily-reminder.processor.js';

interface FakeDailyLog {
  userId: string;
  localDate: string;
  status: 'SENT' | 'FAILED';
  taskCount: number;
  claimedAt: Date | null;
  leaseExpiresAt: Date | null;
  sentAt: Date | null;
  error: string | null;
}

type FakeErrorClause =
  | { error?: null | string | { startsWith: string }; leaseExpiresAt?: null | { lte: Date } }
  | { NOT: { error: { startsWith: string } } };

function matchesWhereClause(
  existing: FakeDailyLog,
  clause: FakeErrorClause,
): boolean {
  if ('NOT' in clause) {
    const prefix = clause.NOT.error.startsWith;
    return existing.error === null || !existing.error.startsWith(prefix);
  }

  if (clause.error !== undefined) {
    if (clause.error === null) {
      if (existing.error !== null) return false;
    } else if (typeof clause.error === 'string') {
      if (existing.error !== clause.error) return false;
    } else if (
      existing.error === null ||
      !existing.error.startsWith(clause.error.startsWith)
    ) {
      return false;
    }
  }

  if (clause.leaseExpiresAt !== undefined) {
    if (clause.leaseExpiresAt === null) {
      if (existing.leaseExpiresAt !== null) return false;
    } else {
      if (
        !existing.leaseExpiresAt ||
        existing.leaseExpiresAt.getTime() > clause.leaseExpiresAt.lte.getTime()
      ) {
        return false;
      }
    }
  }

  return true;
}

function createFakePrisma(options: {
  settings: Array<{
    userId: string;
    telegramEnabled: boolean;
    telegramChatId: string | null;
    dailyReminderEnabled: boolean;
    dailyReminderTime?: string;
  }>;
  tasks?: Array<{
    id: string;
    userId: string;
    title: string;
    isDone: boolean;
    scheduledAt: Date;
  }>;
  initialLogs?: FakeDailyLog[];
}) {
  const settingsMap = new Map(
    options.settings.map((setting) => [setting.userId, setting]),
  );
  const tasks = options.tasks ?? [];
  const logs = new Map<string, FakeDailyLog>();
  const notificationLogs: unknown[] = [];

  for (const log of options.initialLogs ?? []) {
    logs.set(`${log.userId}:${log.localDate}`, { ...log });
  }

  const keyOf = (userId: string, localDate: string) => `${userId}:${localDate}`;

  const prisma = {
    notificationSetting: {
      findMany: vi.fn(
        async (args?: {
          where?: {
            telegramEnabled?: boolean;
            telegramChatId?: { not: null };
            dailyReminderEnabled?: boolean;
            dailyReminderTime?: string;
          };
        }) => {
          const where = args?.where ?? {};
          return options.settings
            .filter((s) => {
              if (
                where.telegramEnabled !== undefined &&
                s.telegramEnabled !== where.telegramEnabled
              ) {
                return false;
              }
              if (where.telegramChatId?.not === null && !s.telegramChatId) {
                return false;
              }
              if (
                where.dailyReminderEnabled !== undefined &&
                s.dailyReminderEnabled !== where.dailyReminderEnabled
              ) {
                return false;
              }
              if (
                where.dailyReminderTime !== undefined &&
                s.dailyReminderTime !== where.dailyReminderTime
              ) {
                return false;
              }
              return true;
            })
            .map((s) => ({ userId: s.userId }));
        },
      ),
      findUnique: vi.fn(async (args: { where: { userId: string } }) => {
        return settingsMap.get(args.where.userId) ?? null;
      }),
    },
    task: {
      findMany: vi.fn(
        async (args: {
          where: {
            userId: string;
            isDone: boolean;
            scheduledAt: { gte: Date; lt: Date };
          };
        }) => {
          const { userId, isDone, scheduledAt } = args.where;
          return tasks
            .filter(
              (t) =>
                t.userId === userId &&
                t.isDone === isDone &&
                t.scheduledAt.getTime() >= scheduledAt.gte.getTime() &&
                t.scheduledAt.getTime() < scheduledAt.lt.getTime(),
            )
            .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
            .map((t) => ({ id: t.id, title: t.title }));
        },
      ),
    },
    dailyReminderLog: {
      findUnique: vi.fn(
        async (args: {
          where: { userId_localDate: { userId: string; localDate: string } };
        }) => {
          const { userId, localDate } = args.where.userId_localDate;
          return logs.get(keyOf(userId, localDate)) ?? null;
        },
      ),
      create: vi.fn(async (args: { data: Partial<FakeDailyLog> & { userId: string; localDate: string; status: 'SENT' | 'FAILED'; taskCount: number } }) => {
        const k = keyOf(args.data.userId, args.data.localDate);
        if (logs.has(k)) {
          const err = new Error('Unique constraint failed');
          (err as unknown as { code: string }).code = 'P2002';
          throw err;
        }
        logs.set(k, {
          userId: args.data.userId,
          localDate: args.data.localDate,
          status: args.data.status,
          taskCount: args.data.taskCount,
          claimedAt: args.data.claimedAt ?? null,
          leaseExpiresAt: args.data.leaseExpiresAt ?? null,
          sentAt: args.data.sentAt ?? null,
          error: args.data.error ?? null,
        });
        return { id: k };
      }),
      updateMany: vi.fn(
        async (args: {
          where: {
            userId: string;
            localDate: string;
            status: 'SENT' | 'FAILED';
            error?: string | null;
            OR?: FakeErrorClause[];
          };
          data: Partial<FakeDailyLog>;
        }) => {
          const k = keyOf(args.where.userId, args.where.localDate);
          const existing = logs.get(k);
          if (!existing || existing.status !== args.where.status) {
            return { count: 0 };
          }

          if (
            args.where.error !== undefined &&
            existing.error !== args.where.error
          ) {
            return { count: 0 };
          }

          if (
            args.where.OR &&
            !args.where.OR.some((clause) =>
              matchesWhereClause(existing, clause),
            )
          ) {
            return { count: 0 };
          }

          logs.set(k, { ...existing, ...args.data });
          return { count: 1 };
        },
      ),
    },
    notificationLog: {
      create: vi.fn(async (args: { data: unknown }) => {
        notificationLogs.push(args.data);
        return { id: `log-${notificationLogs.length}` };
      }),
    },
  };

  return {
    prisma: prisma as unknown as PrismaService,
    logs,
    notificationLogs,
    tasks,
  };
}

describe('Daily reminder timezone, lease config, and formatting helpers', () => {
  it('computes Phnom Penh (UTC+7) date and time across UTC midnight boundary', () => {
    const utcBeforeMidnight = new Date('2026-12-26T16:59:00.000Z');
    const utcAtMidnight = new Date('2026-12-26T17:00:00.000Z');

    expect(getPhnomPenhDateString(utcBeforeMidnight)).toBe('2026-12-26');
    expect(getPhnomPenhTimeString(utcBeforeMidnight)).toBe('23:59');

    expect(getPhnomPenhDateString(utcAtMidnight)).toBe('2026-12-27');
    expect(getPhnomPenhTimeString(utcAtMidnight)).toBe('00:00');
  });

  it('validates configurable lease duration with safe defaults', () => {
    expect(getDailyReminderLeaseMs({})).toBe(
      DEFAULT_DAILY_REMINDER_LEASE_SECONDS * 1000,
    );
    expect(
      getDailyReminderLeaseMs({ DAILY_REMINDER_LEASE_SECONDS: '180' }),
    ).toBe(180_000);
    expect(() =>
      getDailyReminderLeaseMs({ DAILY_REMINDER_LEASE_SECONDS: '5' }),
    ).toThrow(/DAILY_REMINDER_LEASE_SECONDS/);
    expect(() =>
      getDailyReminderLeaseMs({ DAILY_REMINDER_LEASE_SECONDS: 'abc' }),
    ).toThrow(/DAILY_REMINDER_LEASE_SECONDS/);
    expect(DAILY_REMINDER_TIME_REGEX.test('20:00')).toBe(true);
  });

  it('sanitizes control characters and newlines to prevent Telegram line spoofing', () => {
    expect(sanitizeTelegramTaskTitle('Finish report\n99. Fake task\r\tnow')).toBe(
      'Finish report 99. Fake task now',
    );
    expect(sanitizeTelegramTaskTitle('   ')).toBe('Untitled task');
  });

  it('formats a single consolidated motivating message with singular/plural grammar', () => {
    const single = formatDailyIncompleteTasksMessage(['Read chapter 5']);
    expect(single).toContain('You still have 1 unfinished task today:');
    expect(single).toContain('1. Read chapter 5');

    const multiple = formatDailyIncompleteTasksMessage([
      'Task A',
      'Task B <script>',
    ]);
    expect(multiple).toContain('You still have 2 unfinished tasks today:');
    expect(multiple).toContain('1. Task A');
    expect(multiple).toContain('2. Task B <script>');
  });
});

describe('DailyReminderProcessor', () => {
  function createProcessor(
    fake: ReturnType<typeof createFakePrisma>,
    sendMessageImpl: () => Promise<boolean> = async () => true,
  ) {
    const telegramService = {
      sendMessage: vi.fn(sendMessageImpl),
    } as unknown as TelegramService;

    const dailyReminderService = {
      enqueueUserDailyReminder: vi.fn(
        async (userId: string, localDate: string, scheduledTime: string) => ({
          jobId: buildDailyReminderJobId(userId, localDate, scheduledTime),
        }),
      ),
    } as unknown as DailyReminderService;

    const processor = new DailyReminderProcessor(
      fake.prisma,
      telegramService,
      dailyReminderService,
    );

    return { processor, telegramService, dailyReminderService };
  }

  it('sends one consolidated message when a user has multiple unfinished tasks today', async () => {
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
          dailyReminderTime: '20:00',
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Write API docs',
          isDone: false,
          scheduledAt: new Date('2026-12-26T02:00:00.000Z'),
        },
        {
          id: 't2',
          userId: 'u1',
          title: 'Review PR',
          isDone: false,
          scheduledAt: new Date('2026-12-26T08:00:00.000Z'),
        },
        {
          id: 't3',
          userId: 'u1',
          title: 'Already done task',
          isDone: true,
          scheduledAt: new Date('2026-12-26T05:00:00.000Z'),
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);
    const result = await processor.processUserDailyReminder('u1', '2026-12-26');

    expect(result).toEqual({ status: 'sent', taskCount: 2 });
    expect(telegramService.sendMessage).toHaveBeenCalledTimes(1);
    const saved = fake.logs.get('u1:2026-12-26');
    expect(saved?.status).toBe('SENT');
    expect(saved?.leaseExpiresAt).toBeNull();
    expect(saved?.error).toBeNull();
  });

  it('prevents duplicate claims while an IN_PROGRESS lease is active', async () => {
    const now = new Date('2026-12-26T13:00:00.000Z');
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Unfinished task',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
      ],
      initialLogs: [
        {
          userId: 'u1',
          localDate: '2026-12-26',
          status: 'FAILED',
          taskCount: 1,
          claimedAt: new Date(now.getTime() - 30_000),
          leaseExpiresAt: new Date(now.getTime() + 90_000),
          sentAt: null,
          error: `${CLAIM_IN_PROGRESS_PREFIX}:active-token`,
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);
    const result = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
      now,
    );

    expect(result).toEqual({ status: 'skipped_duplicate' });
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
  });

  it('reclaims an expired IN_PROGRESS lease after worker crash and delivers the reminder', async () => {
    const now = new Date('2026-12-26T13:05:00.000Z');
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Recover after crash',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
      ],
      initialLogs: [
        {
          userId: 'u1',
          localDate: '2026-12-26',
          status: 'FAILED',
          taskCount: 1,
          claimedAt: new Date(now.getTime() - 300_000),
          leaseExpiresAt: new Date(now.getTime() - 10_000),
          sentAt: null,
          error: `${CLAIM_IN_PROGRESS_PREFIX}:crashed-worker`,
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);
    const result = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
      now,
    );

    expect(result).toEqual({ status: 'sent', taskCount: 1 });
    expect(telegramService.sendMessage).toHaveBeenCalledTimes(1);
    expect(fake.logs.get('u1:2026-12-26')?.status).toBe('SENT');
  });

  it('allows reclaiming a legacy IN_PROGRESS lock with null leaseExpiresAt', async () => {
    const now = new Date('2026-12-26T13:05:00.000Z');
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Legacy lock task',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
      ],
      initialLogs: [
        {
          userId: 'u1',
          localDate: '2026-12-26',
          status: 'FAILED',
          taskCount: 1,
          claimedAt: null,
          leaseExpiresAt: null,
          sentAt: null,
          error: CLAIM_IN_PROGRESS_PREFIX,
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);
    const result = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
      now,
    );

    expect(result).toEqual({ status: 'sent', taskCount: 1 });
    expect(telegramService.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('never reclaims a SENT record even when leaseExpiresAt is null or in the past', async () => {
    const now = new Date('2026-12-26T13:05:00.000Z');
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Already notified',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
      ],
      initialLogs: [
        {
          userId: 'u1',
          localDate: '2026-12-26',
          status: 'SENT',
          taskCount: 1,
          claimedAt: new Date(now.getTime() - 300_000),
          leaseExpiresAt: new Date(now.getTime() - 10_000),
          sentAt: new Date(now.getTime() - 299_000),
          error: null,
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);
    const result = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
      now,
    );

    expect(result).toEqual({ status: 'skipped_duplicate' });
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
  });

  it('allows only one winner when multiple workers race to reclaim an expired lease', async () => {
    const now = new Date('2026-12-26T13:05:00.000Z');
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Contended recovery',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
      ],
      initialLogs: [
        {
          userId: 'u1',
          localDate: '2026-12-26',
          status: 'FAILED',
          taskCount: 1,
          claimedAt: new Date(now.getTime() - 300_000),
          leaseExpiresAt: new Date(now.getTime() - 10_000),
          sentAt: null,
          error: `${CLAIM_IN_PROGRESS_PREFIX}:dead-worker`,
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);
    const results = await Promise.all([
      processor.processUserDailyReminder('u1', '2026-12-26', now),
      processor.processUserDailyReminder('u1', '2026-12-26', now),
      processor.processUserDailyReminder('u1', '2026-12-26', now),
    ]);

    const sentCount = results.filter((r) => r.status === 'sent').length;
    const skippedCount = results.filter(
      (r) => r.status === 'skipped_duplicate',
    ).length;

    expect(sentCount).toBe(1);
    expect(skippedCount).toBe(2);
    expect(telegramService.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('does not send when all tasks are completed or no tasks exist today', async () => {
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Done task',
          isDone: true,
          scheduledAt: new Date('2026-12-26T03:00:00.000Z'),
        },
        {
          id: 't-tomorrow',
          userId: 'u1',
          title: 'Tomorrow task',
          isDone: false,
          scheduledAt: new Date('2026-12-26T17:00:00.000Z'),
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);
    const result = await processor.processUserDailyReminder('u1', '2026-12-26');

    expect(result).toEqual({
      status: 'skipped_no_incomplete_tasks',
      taskCount: 0,
    });
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
  });

  it('skips users with Telegram disabled, Telegram unlinked, or daily reminder disabled', async () => {
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u-tg-off',
          telegramEnabled: false,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
        {
          userId: 'u-unlinked',
          telegramEnabled: true,
          telegramChatId: null,
          dailyReminderEnabled: true,
        },
        {
          userId: 'u-daily-off',
          telegramEnabled: true,
          telegramChatId: 'chat-3',
          dailyReminderEnabled: false,
        },
      ],
    });

    const { processor, telegramService } = createProcessor(fake);

    expect(
      await processor.processUserDailyReminder('u-tg-off', '2026-12-26'),
    ).toEqual({ status: 'skipped_telegram_disabled' });
    expect(
      await processor.processUserDailyReminder('u-unlinked', '2026-12-26'),
    ).toEqual({ status: 'skipped_telegram_not_linked' });
    expect(
      await processor.processUserDailyReminder('u-daily-off', '2026-12-26'),
    ).toEqual({ status: 'skipped_disabled' });

    expect(telegramService.sendMessage).not.toHaveBeenCalled();
  });

  it('allows safe retry after a transient Telegram delivery failure and then deduplicates', async () => {
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'Retry me',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
      ],
    });

    let shouldSucceed = false;
    const { processor, telegramService } = createProcessor(
      fake,
      async () => shouldSucceed,
    );

    await expect(
      processor.processUserDailyReminder('u1', '2026-12-26'),
    ).rejects.toThrow(/Telegram delivery failed/);
    const failed = fake.logs.get('u1:2026-12-26');
    expect(failed?.status).toBe('FAILED');
    expect(failed?.leaseExpiresAt).toBeNull();
    expect(failed?.error).toBe('Telegram delivery failed');

    shouldSucceed = true;
    const retryResult = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
    );
    expect(retryResult).toEqual({ status: 'sent', taskCount: 1 });
    expect(fake.logs.get('u1:2026-12-26')?.status).toBe('SENT');

    const dupResult = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
    );
    expect(dupResult).toEqual({ status: 'skipped_duplicate' });
    expect(telegramService.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('keeps daily reminders independent per user and matches configured Phnom Penh HH:mm on tick', async () => {
    const fake = createFakePrisma({
      settings: [
        {
          userId: 'u1',
          telegramEnabled: true,
          telegramChatId: 'chat-1',
          dailyReminderEnabled: true,
          dailyReminderTime: '20:00',
        },
        {
          userId: 'u2',
          telegramEnabled: true,
          telegramChatId: 'chat-2',
          dailyReminderEnabled: true,
          dailyReminderTime: '21:30',
        },
      ],
      tasks: [
        {
          id: 't1',
          userId: 'u1',
          title: 'User 1 task',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
        {
          id: 't2',
          userId: 'u2',
          title: 'User 2 task',
          isDone: false,
          scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
        },
      ],
    });

    const { processor, dailyReminderService, telegramService } =
      createProcessor(fake);

    const tick = await processor.processTick(
      new Date('2026-12-26T13:00:00.000Z'),
    );
    expect(tick).toEqual({ status: 'tick_completed', enqueuedCount: 1 });
    expect(dailyReminderService.enqueueUserDailyReminder).toHaveBeenCalledWith(
      'u1',
      '2026-12-26',
      '20:00',
    );

    await processor.processUserDailyReminder('u1', '2026-12-26');
    expect(
      await processor.processUserDailyReminder('u2', '2026-12-26'),
    ).toEqual({ status: 'sent', taskCount: 1 });
    expect(telegramService.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('produces identical job IDs for the same user/date/time and distinct IDs for different HHmm slots', () => {
    const slot2000a = buildDailyReminderJobId('u1', '2026-12-26', '20:00');
    const slot2000b = buildDailyReminderJobId('u1', '2026-12-26', '20:00');
    const slot2100 = buildDailyReminderJobId('u1', '2026-12-26', '21:00');

    expect(slot2000a).toBe('daily-incomplete-u1-2026-12-26-2000');
    expect(slot2000a).toBe(slot2000b);
    expect(slot2100).toBe('daily-incomplete-u1-2026-12-26-2100');
    expect(slot2000a).not.toBe(slot2100);
  });

  it('allows a later time-slot job to enqueue after an earlier slot completed, while SENT blocks duplicate delivery and FAILED retries', async () => {
    const settings = [
      {
        userId: 'u1',
        telegramEnabled: true,
        telegramChatId: 'chat-1',
        dailyReminderEnabled: true,
        dailyReminderTime: '20:00',
      },
    ];
    const tasks = [
      {
        id: 't1',
        userId: 'u1',
        title: 'Added after 20:00',
        isDone: false,
        scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
      },
    ];

    const fake = createFakePrisma({ settings, tasks });
    const completedJobIds = new Set<string>();
    const telegramService = {
      sendMessage: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
    } as unknown as TelegramService;

    const dailyReminderService = {
      enqueueUserDailyReminder: vi.fn(
        async (userId: string, localDate: string, scheduledTime: string) => {
          const jobId = buildDailyReminderJobId(
            userId,
            localDate,
            scheduledTime,
          );
          if (!completedJobIds.has(jobId)) {
            completedJobIds.add(jobId);
          }
          return { jobId };
        },
      ),
    } as unknown as DailyReminderService;

    const processor = new DailyReminderProcessor(
      fake.prisma,
      telegramService,
      dailyReminderService,
    );

    // 20:00 Asia/Phnom_Penh -> first slot runs and Telegram fails (status = FAILED).
    const firstTick = await processor.processTick(
      new Date('2026-12-26T13:00:00.000Z'),
    );
    expect(firstTick.enqueuedCount).toBe(1);
    expect(completedJobIds.has('daily-incomplete-u1-2026-12-26-2000')).toBe(
      true,
    );

    await expect(
      processor.processUserDailyReminder('u1', '2026-12-26'),
    ).rejects.toThrow(/Telegram delivery failed/);
    expect(fake.logs.get('u1:2026-12-26')?.status).toBe('FAILED');

    // User moves reminder time to 21:00 -> distinct job ID is enqueued and retries the FAILED row.
    settings[0].dailyReminderTime = '21:00';
    (
      telegramService.sendMessage as ReturnType<typeof vi.fn>
    ).mockResolvedValue(true);

    const secondTick = await processor.processTick(
      new Date('2026-12-26T14:00:00.000Z'),
    );
    expect(secondTick.enqueuedCount).toBe(1);
    expect(completedJobIds.has('daily-incomplete-u1-2026-12-26-2100')).toBe(
      true,
    );

    const retryResult = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
    );
    expect(retryResult).toEqual({ status: 'sent', taskCount: 1 });
    expect(fake.logs.get('u1:2026-12-26')?.status).toBe('SENT');

    // Even if a third slot (22:00) is enqueued with a new job ID, PostgreSQL SENT blocks delivery.
    settings[0].dailyReminderTime = '22:00';
    await processor.processTick(new Date('2026-12-26T15:00:00.000Z'));
    expect(completedJobIds.has('daily-incomplete-u1-2026-12-26-2200')).toBe(
      true,
    );
    const blockedResult = await processor.processUserDailyReminder(
      'u1',
      '2026-12-26',
    );
    expect(blockedResult).toEqual({ status: 'skipped_duplicate' });
    expect(telegramService.sendMessage).toHaveBeenCalledTimes(2);
  });
});
