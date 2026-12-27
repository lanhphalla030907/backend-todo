import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HabitFrequency } from '../generated/prisma/enums.js';
import { HabitScheduleService } from '../habits/habit-schedule.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { TelegramService } from '../telegram/telegram.service.js';
import { CLAIM_IN_PROGRESS_PREFIX } from './daily-reminder.processor.js';
import {
  buildHabitReminderJobId,
  formatHabitReminderMessage,
  sanitizeTelegramHabitTitle,
  type HabitReminderService,
} from './habit-reminder.service.js';
import { HabitReminderProcessor } from './habit-reminder.processor.js';

// 2026-12-27 07:30:00 Asia/Phnom_Penh (Sunday, weekday=0) = 2026-12-27T00:30:00.000Z
const FIXED_TIME = new Date('2026-12-27T00:30:00.000Z');
const LOCAL_DATE = '2026-12-27';
const USER_ID = 'user-1';
const HABIT_ID = 'habit-1';
const CHAT_ID = '123456789';

function makeHabit(overrides: Record<string, unknown> = {}) {
  return {
    id: HABIT_ID,
    userId: USER_ID,
    title: 'Read English',
    frequency: HabitFrequency.DAILY,
    scheduledDays: [],
    startDate: new Date('2026-12-01T00:00:00.000Z'),
    archivedAt: null,
    reminderEnabled: true,
    reminderTime: '07:30',
    ...overrides,
  };
}

function makeUniqueError() {
  return Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
  });
}

describe('Habit daily Telegram reminders', () => {
  let prisma: {
    habit: { findMany: ReturnType<typeof vi.fn>; findFirst: ReturnType<typeof vi.fn> };
    notificationSetting: { findUnique: ReturnType<typeof vi.fn> };
    habitReminderLog: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    habitCompletion: { findUnique: ReturnType<typeof vi.fn> };
    notificationLog: { create: ReturnType<typeof vi.fn> };
  };
  let telegram: { sendMessage: ReturnType<typeof vi.fn> };
  let service: { enqueueHabitReminder: ReturnType<typeof vi.fn> };
  let processor: HabitReminderProcessor;

  beforeEach(() => {
    prisma = {
      habit: { findMany: vi.fn(), findFirst: vi.fn() },
      notificationSetting: { findUnique: vi.fn() },
      habitReminderLog: {
        findUnique: vi.fn(),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      habitCompletion: { findUnique: vi.fn() },
      notificationLog: { create: vi.fn() },
    };
    telegram = { sendMessage: vi.fn() };
    service = { enqueueHabitReminder: vi.fn().mockResolvedValue({ jobId: 'j1' }) };

    processor = new HabitReminderProcessor(
      prisma as unknown as PrismaService,
      telegram as unknown as TelegramService,
      service as unknown as HabitReminderService,
      new HabitScheduleService(),
    );
  });

  it('formats clean reminder messages and sanitizes titles without exposing notes', () => {
    const msg = formatHabitReminderMessage('Read\nEnglish\x00Book');
    expect(msg).toContain('🔥 Habit Reminder');
    expect(msg).toContain('• Read English Book');
    expect(sanitizeTelegramHabitTitle('   ')).toBe('Untitled habit');
    expect(buildHabitReminderJobId('h1', '2026-12-27', '07:30')).toBe(
      'habit-reminder-h1-2026-12-27-0730',
    );
  });

  it('enqueues only habits scheduled for the current Asia/Phnom_Penh weekday in bounded batches', async () => {
    prisma.habit.findMany.mockResolvedValueOnce([
      makeHabit({ id: 'h-daily', frequency: HabitFrequency.DAILY }),
      makeHabit({
        id: 'h-sun',
        frequency: HabitFrequency.SELECTED_DAYS,
        scheduledDays: [0], // Sunday matches 2026-12-27
      }),
      makeHabit({
        id: 'h-mon',
        frequency: HabitFrequency.SELECTED_DAYS,
        scheduledDays: [1], // Monday excluded on Sunday
      }),
    ]);

    const result = await processor.processTick(FIXED_TIME);

    expect(service.enqueueHabitReminder).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ status: 'tick_completed', enqueuedCount: 2 });
  });

  it('uses Asia/Phnom_Penh date across UTC midnight boundary', async () => {
    // 2026-12-31T17:00:00Z = 2027-01-01 00:00 local (Friday, weekday=5)
    const localMidnight = new Date('2026-12-31T17:00:00.000Z');
    prisma.habit.findMany.mockResolvedValueOnce([
      makeHabit({ id: 'h-fri', reminderTime: '00:00' }),
    ]);

    await processor.processTick(localMidnight);

    expect(service.enqueueHabitReminder).toHaveBeenCalledWith({
      habitId: 'h-fri',
      userId: USER_ID,
      localDate: '2027-01-01',
      scheduledTime: '00:00',
    });
  });

  it('re-checks live DB state and skips archived, disabled, time-changed, or unscheduled habits', async () => {
    const jobData = {
      habitId: HABIT_ID,
      userId: USER_ID,
      localDate: LOCAL_DATE,
      scheduledTime: '07:30',
    };

    prisma.habit.findFirst.mockResolvedValueOnce(null);
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_not_found' });

    prisma.habit.findFirst.mockResolvedValueOnce(
      makeHabit({ archivedAt: FIXED_TIME }),
    );
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_archived' });

    prisma.habit.findFirst.mockResolvedValueOnce(
      makeHabit({ reminderEnabled: false }),
    );
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_disabled' });

    prisma.habit.findFirst.mockResolvedValueOnce(
      makeHabit({ reminderTime: '08:00' }),
    );
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_time_changed' });

    prisma.habit.findFirst.mockResolvedValueOnce(
      makeHabit({ frequency: HabitFrequency.SELECTED_DAYS, scheduledDays: [1] }),
    );
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_not_scheduled' });
  });

  it('skips when Telegram is disabled, unlinked, or habit is already completed today', async () => {
    const jobData = {
      habitId: HABIT_ID,
      userId: USER_ID,
      localDate: LOCAL_DATE,
      scheduledTime: '07:30',
    };

    prisma.habit.findFirst.mockResolvedValue(makeHabit());

    prisma.notificationSetting.findUnique.mockResolvedValueOnce({
      telegramEnabled: false,
      telegramChatId: CHAT_ID,
    });
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_telegram_disabled' });

    prisma.notificationSetting.findUnique.mockResolvedValueOnce({
      telegramEnabled: true,
      telegramChatId: null,
    });
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_telegram_not_linked' });

    prisma.notificationSetting.findUnique.mockResolvedValue({
      telegramEnabled: true,
      telegramChatId: CHAT_ID,
    });
    prisma.habitReminderLog.findUnique.mockResolvedValue(null);
    prisma.habitCompletion.findUnique.mockResolvedValue({ id: 'comp-1' });
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_already_completed' });
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('claims slot, delivers Telegram reminder, and marks SENT with fencing token', async () => {
    const jobData = {
      habitId: HABIT_ID,
      userId: USER_ID,
      localDate: LOCAL_DATE,
      scheduledTime: '07:30',
    };

    prisma.habit.findFirst.mockResolvedValue(makeHabit());
    prisma.notificationSetting.findUnique.mockResolvedValue({
      telegramEnabled: true,
      telegramChatId: CHAT_ID,
    });
    prisma.habitReminderLog.findUnique.mockResolvedValue(null);
    prisma.habitCompletion.findUnique.mockResolvedValue(null);
    prisma.habitReminderLog.create.mockResolvedValue({ id: 'rl-1' });
    prisma.habitReminderLog.updateMany.mockResolvedValue({ count: 1 });
    prisma.notificationLog.create.mockResolvedValue({ id: 'nl-1' });
    telegram.sendMessage.mockResolvedValue(true);

    const res = await processor.processHabitReminder(jobData, FIXED_TIME);
    expect(res).toEqual({ status: 'sent' });

    const claimToken =
      prisma.habitReminderLog.create.mock.calls[0]?.[0]?.data?.error;
    expect(claimToken).toMatch(/^IN_PROGRESS:/);
    expect(prisma.habitReminderLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          habitId: HABIT_ID,
          localDate: LOCAL_DATE,
          status: 'FAILED',
          error: claimToken,
        },
        data: expect.objectContaining({
          status: 'SENT',
          leaseExpiresAt: null,
          error: null,
        }),
      }),
    );
  });

  it('skips duplicate SENT / active lease, reclaims expired lease, and retries failed Telegram delivery', async () => {
    const jobData = {
      habitId: HABIT_ID,
      userId: USER_ID,
      localDate: LOCAL_DATE,
      scheduledTime: '07:30',
    };
    prisma.habit.findFirst.mockResolvedValue(makeHabit());
    prisma.notificationSetting.findUnique.mockResolvedValue({
      telegramEnabled: true,
      telegramChatId: CHAT_ID,
    });
    prisma.habitCompletion.findUnique.mockResolvedValue(null);

    // Already SENT
    prisma.habitReminderLog.findUnique.mockResolvedValueOnce({
      status: 'SENT',
      error: null,
      leaseExpiresAt: null,
    });
    expect(
      await processor.processHabitReminder(jobData, FIXED_TIME),
    ).toEqual({ status: 'skipped_duplicate' });

    // Expired lease reclaim + Telegram failure -> throws for retry
    prisma.habitReminderLog.findUnique.mockResolvedValueOnce({
      status: 'FAILED',
      error: `${CLAIM_IN_PROGRESS_PREFIX}:dead-worker`,
      leaseExpiresAt: new Date(FIXED_TIME.getTime() - 1000),
    });
    prisma.habitReminderLog.create.mockRejectedValueOnce(makeUniqueError());
    prisma.habitReminderLog.updateMany
      .mockResolvedValueOnce({ count: 1 }) // reclaim
      .mockResolvedValueOnce({ count: 1 }); // mark FAILED
    prisma.notificationLog.create.mockResolvedValue({ id: 'nl-1' });
    telegram.sendMessage.mockRejectedValueOnce(new Error('Telegram timeout'));

    await expect(
      processor.processHabitReminder(jobData, FIXED_TIME),
    ).rejects.toThrow('Habit reminder Telegram delivery failed');
  });
});
