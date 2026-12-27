import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FocusSessionStatus,
  FocusSessionType,
  HabitFrequency,
  ReviewRating,
} from '../generated/prisma/enums.js';
import { HabitScheduleService } from '../habits/habit-schedule.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  WeeklyReviewService,
  getMondayOfWeek,
} from './weekly-review.service.js';

const USER_ID = 'user-1';
// 2026-12-27 10:00:00 Asia/Phnom_Penh (Sunday) -> weekStart = 2026-12-21 (Monday), weekEnd = 2026-12-27 (Sunday)
const FIXED_SUNDAY = new Date('2026-12-27T03:00:00.000Z');
// 2026-12-23 10:00:00 Asia/Phnom_Penh (Wednesday) -> weekStart = 2026-12-21, future days = Thu..Sun
const FIXED_WEDNESDAY = new Date('2026-12-23T03:00:00.000Z');

function createPrismaMock() {
  return {
    task: { findMany: vi.fn().mockResolvedValue([]) },
    habit: { findMany: vi.fn().mockResolvedValue([]) },
    habitCompletion: { findMany: vi.fn().mockResolvedValue([]) },
    focusSession: { findMany: vi.fn().mockResolvedValue([]) },
    focusDailyGoal: { findUnique: vi.fn().mockResolvedValue(null) },
    flashcardReviewLog: { findMany: vi.fn().mockResolvedValue([]) },
  };
}

describe('WeeklyReviewService', () => {
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: WeeklyReviewService;

  beforeEach(() => {
    prisma = createPrismaMock();
    service = new WeeklyReviewService(
      prisma as unknown as PrismaService,
      new HabitScheduleService(),
    );
  });

  it('computes Monday of the week correctly including Sunday boundary', () => {
    expect(getMondayOfWeek('2026-12-21')).toBe('2026-12-21'); // Mon
    expect(getMondayOfWeek('2026-12-27')).toBe('2026-12-21'); // Sun
    expect(getMondayOfWeek('2027-01-01')).toBe('2026-12-28'); // Fri across year
  });

  it('rejects invalid or non-Monday weekStart values', async () => {
    await expect(
      service.getSummary(USER_ID, { weekStart: '2026-02-30' }, FIXED_SUNDAY),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.getSummary(USER_ID, { weekStart: '2026-12-22' }, FIXED_SUNDAY), // Tuesday
    ).rejects.toThrow(BadRequestException);
  });

  it('returns empty zeroed summary for a user with no activity', async () => {
    const res = await service.getSummary(USER_ID, {}, FIXED_SUNDAY);

    expect(res.data.weekStart).toBe('2026-12-21');
    expect(res.data.weekEnd).toBe('2026-12-27');
    expect(res.data.timezone).toBe('Asia/Phnom_Penh');
    expect(res.data.dailyActivity).toHaveLength(7);
    expect(res.data.tasks).toEqual({
      totalDue: 0,
      completed: 0,
      incomplete: 0,
      overdue: 0,
      completionRate: 0,
    });
    expect(res.data.habits).toEqual({
      scheduledOccurrences: 0,
      completedOccurrences: 0,
      missedOccurrences: 0,
      weeklyConsistency: 0,
    });
    expect(res.data.focus).toMatchObject({
      totalFocusMinutes: 0,
      completedSessions: 0,
      averageSessionSeconds: 0,
      dailyGoalTargetMinutes: 120,
      dailyGoalEnabled: true,
      daysGoalAchieved: 0,
    });
    expect(res.data.flashcards).toMatchObject({
      totalReviews: 0,
      uniqueCardsReviewed: 0,
      ratingDistribution: {
        [ReviewRating.AGAIN]: 0,
        [ReviewRating.HARD]: 0,
        [ReviewRating.GOOD]: 0,
        [ReviewRating.EASY]: 0,
      },
    });
  });

  it('aggregates tasks, habits, focus, and flashcards accurately and scopes all queries by userId', async () => {
    prisma.task.findMany.mockResolvedValue([
      { isDone: true, scheduledAt: new Date('2026-12-21T03:00:00.000Z') },
      { isDone: false, scheduledAt: new Date('2026-12-22T03:00:00.000Z') }, // overdue
      { isDone: false, scheduledAt: new Date('2026-12-27T10:00:00.000Z') }, // upcoming
    ]);
    prisma.habit.findMany.mockResolvedValue([
      {
        id: 'h-1',
        frequency: HabitFrequency.SELECTED_DAYS,
        scheduledDays: [1, 3, 5], // Mon, Wed, Fri
        startDate: new Date('2026-12-01T00:00:00.000Z'),
        archivedAt: null,
      },
    ]);
    prisma.habitCompletion.findMany.mockResolvedValue([
      { habitId: 'h-1', completedDate: new Date('2026-12-21T00:00:00.000Z') },
      { habitId: 'h-1', completedDate: new Date('2026-12-23T00:00:00.000Z') },
    ]);
    prisma.focusSession.findMany.mockResolvedValue([
      {
        actualDurationSeconds: 1800, // 30m Mon
        startedAt: new Date('2026-12-21T03:00:00.000Z'),
      },
      {
        actualDurationSeconds: 3600, // 60m Tue (goal achieved!)
        startedAt: new Date('2026-12-22T03:00:00.000Z'),
      },
    ]);
    prisma.focusDailyGoal.findUnique.mockResolvedValue({
      targetMinutes: 60,
      enabled: true,
    });
    prisma.flashcardReviewLog.findMany.mockResolvedValue([
      { flashcardId: 'c-1', rating: ReviewRating.GOOD, localDate: '2026-12-21' },
      { flashcardId: 'c-1', rating: ReviewRating.EASY, localDate: '2026-12-22' },
      { flashcardId: 'c-2', rating: ReviewRating.AGAIN, localDate: '2026-12-22' },
    ]);

    const res = await service.getSummary(USER_ID, {}, FIXED_SUNDAY);

    // Ownership checks
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: USER_ID }),
      }),
    );
    expect(prisma.focusSession.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: USER_ID,
          type: FocusSessionType.FOCUS,
          status: FocusSessionStatus.COMPLETED,
        }),
      }),
    );

    expect(res.data.tasks).toEqual({
      totalDue: 3,
      completed: 1,
      incomplete: 2,
      overdue: 1,
      completionRate: 33,
    });
    expect(res.data.habits).toEqual({
      scheduledOccurrences: 3,
      completedOccurrences: 2,
      missedOccurrences: 1,
      weeklyConsistency: 67,
    });
    expect(res.data.focus).toMatchObject({
      totalFocusMinutes: 90,
      completedSessions: 2,
      averageSessionSeconds: 2700,
      dailyGoalTargetMinutes: 60,
      dailyGoalEnabled: true,
      daysGoalAchieved: 1,
    });
    expect(res.data.flashcards).toMatchObject({
      totalReviews: 3,
      uniqueCardsReviewed: 2,
      ratingDistribution: {
        [ReviewRating.AGAIN]: 1,
        [ReviewRating.HARD]: 0,
        [ReviewRating.GOOD]: 1,
        [ReviewRating.EASY]: 1,
      },
    });
  });

  it('does not count future dates in the current week as missed or completed', async () => {
    prisma.habit.findMany.mockResolvedValue([
      {
        id: 'h-daily',
        frequency: HabitFrequency.DAILY,
        scheduledDays: [],
        startDate: new Date('2026-12-21T00:00:00.000Z'),
        archivedAt: null,
      },
    ]);
    prisma.habitCompletion.findMany.mockResolvedValue([
      { habitId: 'h-daily', completedDate: new Date('2026-12-21T00:00:00.000Z') },
      { habitId: 'h-daily', completedDate: new Date('2026-12-22T00:00:00.000Z') },
      // Future completion on Thursday should be ignored
      { habitId: 'h-daily', completedDate: new Date('2026-12-24T00:00:00.000Z') },
    ]);

    const res = await service.getSummary(USER_ID, {}, FIXED_WEDNESDAY);

    // Only Mon, Tue, Wed (3 days) elapsed
    expect(res.data.habits).toEqual({
      scheduledOccurrences: 3,
      completedOccurrences: 2,
      missedOccurrences: 1,
      weeklyConsistency: 67,
    });
    expect(res.data.dailyActivity[2]?.isFuture).toBe(false); // Wed
    expect(res.data.dailyActivity[3]?.isFuture).toBe(true); // Thu
  });

  it('uses Asia/Phnom_Penh boundary around UTC midnight', async () => {
    // 2026-12-27T17:30:00.000Z = 2026-12-28 00:30:00 Asia/Phnom_Penh (Monday!)
    const localMondayMorning = new Date('2026-12-27T17:30:00.000Z');
    const res = await service.getSummary(USER_ID, {}, localMondayMorning);

    expect(res.data.weekStart).toBe('2026-12-28');
    expect(res.data.weekEnd).toBe('2027-01-03');
  });
});
