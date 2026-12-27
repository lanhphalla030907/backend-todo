import { describe, expect, it } from 'vitest';
import { HabitFrequency } from '../generated/prisma/enums.js';
import { HabitScheduleService } from './habit-schedule.service.js';
import { HabitStreakService } from './habit-streak.service.js';

describe('HabitStreakService', () => {
  const scheduleService = new HabitScheduleService();
  const streakService = new HabitStreakService(scheduleService);

  it('calculates current and longest streak for consecutive DAILY completions', () => {
    const result = streakService.calculate({
      frequency: HabitFrequency.DAILY,
      scheduledDays: [],
      startDate: '2026-12-20',
      completedDates: [
        '2026-12-20',
        '2026-12-21',
        '2026-12-22',
        '2026-12-24',
        '2026-12-25',
      ],
      referenceDate: '2026-12-25',
    });

    expect(result).toEqual({
      currentStreak: 2,
      longestStreak: 3,
      totalCompletions: 5,
      completionRate: 83,
      lastCompletedDate: '2026-12-25',
    });
  });

  it('does not break streaks on unscheduled days for SELECTED_DAYS habits', () => {
    // Mon (1), Wed (3), Fri (5)
    // 2026-12-21=Mon, 23=Wed, 25=Fri, 28=Mon
    const result = streakService.calculate({
      frequency: HabitFrequency.SELECTED_DAYS,
      scheduledDays: [1, 3, 5],
      startDate: '2026-12-21',
      completedDates: ['2026-12-21', '2026-12-23', '2026-12-25', '2026-12-28'],
      referenceDate: '2026-12-28',
    });

    expect(result).toEqual({
      currentStreak: 4,
      longestStreak: 4,
      totalCompletions: 4,
      completionRate: 100,
      lastCompletedDate: '2026-12-28',
    });
  });

  it('breaks streak on a missed scheduled day', () => {
    const result = streakService.calculate({
      frequency: HabitFrequency.SELECTED_DAYS,
      scheduledDays: [1, 3, 5],
      startDate: '2026-12-21',
      completedDates: ['2026-12-21', '2026-12-25', '2026-12-28'], // missed Wed 23
      referenceDate: '2026-12-28',
    });

    expect(result).toEqual({
      currentStreak: 2,
      longestStreak: 2,
      totalCompletions: 3,
      completionRate: 75,
      lastCompletedDate: '2026-12-28',
    });
  });

  it('preserves prior active streak when today is scheduled but not yet completed', () => {
    const result = streakService.calculate({
      frequency: HabitFrequency.DAILY,
      scheduledDays: [],
      startDate: '2026-12-24',
      completedDates: ['2026-12-24', '2026-12-25', '2026-12-26'],
      referenceDate: '2026-12-27',
    });

    expect(result.currentStreak).toBe(3);
    expect(result.longestStreak).toBe(3);
    expect(result.totalCompletions).toBe(3);
    expect(result.completionRate).toBe(75);
  });

  it('returns currentStreak 0 when both today and previous scheduled day were missed', () => {
    const result = streakService.calculate({
      frequency: HabitFrequency.DAILY,
      scheduledDays: [],
      startDate: '2026-12-20',
      completedDates: ['2026-12-20', '2026-12-21'],
      referenceDate: '2026-12-27',
    });

    expect(result.currentStreak).toBe(0);
    expect(result.longestStreak).toBe(2);
  });

  it('ignores future completions and dates before startDate', () => {
    const result = streakService.calculate({
      frequency: HabitFrequency.DAILY,
      scheduledDays: [],
      startDate: '2026-12-25',
      completedDates: [
        '2026-12-24', // before startDate
        '2026-12-25',
        '2026-12-26',
        '2026-12-29', // future
      ],
      referenceDate: '2026-12-26',
    });

    expect(result).toEqual({
      currentStreak: 2,
      longestStreak: 2,
      totalCompletions: 2,
      completionRate: 100,
      lastCompletedDate: '2026-12-26',
    });
  });

  it('returns zeros when referenceDate is before startDate', () => {
    const result = streakService.calculate({
      frequency: HabitFrequency.DAILY,
      scheduledDays: [],
      startDate: '2026-12-30',
      completedDates: ['2026-12-30'],
      referenceDate: '2026-12-27',
    });

    expect(result).toEqual({
      currentStreak: 0,
      longestStreak: 0,
      totalCompletions: 0,
      completionRate: 0,
      lastCompletedDate: null,
    });
  });
});
