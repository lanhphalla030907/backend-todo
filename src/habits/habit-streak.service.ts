import { Injectable } from '@nestjs/common';
import { HabitFrequency } from '../generated/prisma/enums.js';
import {
  HabitScheduleService,
  getTodayLocalDate,
  shiftLocalDate,
  toLocalDateString,
  validateLocalDateString,
} from './habit-schedule.service.js';

export interface CalculateHabitStreakInput {
  frequency: HabitFrequency;
  scheduledDays: number[];
  startDate: Date | string;
  completedDates: Array<Date | string>;
  /** Local YYYY-MM-DD reference date, or instant converted in Asia/Phnom_Penh. */
  referenceDate?: Date | string;
}

export interface HabitStreakStats {
  currentStreak: number;
  longestStreak: number;
  totalCompletions: number;
  completionRate: number;
  lastCompletedDate: string | null;
}

/**
 * Deterministic, pure streak calculation engine.
 *
 * Current-streak convention when `referenceDate` (today) is scheduled:
 * - If today IS completed, `currentStreak` includes today.
 * - If today is NOT yet completed, `currentStreak` preserves the active streak
 *   ending on the most recent prior scheduled day (so users don't see their
 *   streak drop to 0 mid-day before checking in). If that prior scheduled day
 *   was missed, `currentStreak` is 0.
 * - Unscheduled days never break a streak and never affect `completionRate`.
 */
@Injectable()
export class HabitStreakService {
  constructor(private readonly scheduleService: HabitScheduleService) {}

  calculate(input: CalculateHabitStreakInput): HabitStreakStats {
    const startStr = toLocalDateString(input.startDate);
    const refStr =
      input.referenceDate === undefined
        ? getTodayLocalDate()
        : typeof input.referenceDate === 'string'
          ? validateLocalDateString(input.referenceDate, 'referenceDate')
          : getTodayLocalDate(input.referenceDate);

    if (refStr < startStr) {
      return {
        currentStreak: 0,
        longestStreak: 0,
        totalCompletions: 0,
        completionRate: 0,
        lastCompletedDate: null,
      };
    }

    const schedule = {
      frequency: input.frequency,
      scheduledDays: input.scheduledDays,
      startDate: startStr,
    };

    const validCompleted = new Set<string>();
    let lastCompletedDate: string | null = null;

    for (const raw of input.completedDates) {
      const dateStr = toLocalDateString(raw);
      if (dateStr < startStr || dateStr > refStr) {
        continue;
      }
      if (!this.scheduleService.isScheduledOnDate(schedule, dateStr)) {
        continue;
      }
      validCompleted.add(dateStr);
      if (lastCompletedDate === null || dateStr > lastCompletedDate) {
        lastCompletedDate = dateStr;
      }
    }

    let scheduledDaysCount = 0;
    let runningStreak = 0;
    let longestStreak = 0;

    let cursor = startStr;
    while (cursor <= refStr) {
      if (this.scheduleService.isScheduledOnDate(schedule, cursor)) {
        scheduledDaysCount += 1;
        if (validCompleted.has(cursor)) {
          runningStreak += 1;
          if (runningStreak > longestStreak) {
            longestStreak = runningStreak;
          }
        } else {
          runningStreak = 0;
        }
      }
      cursor = shiftLocalDate(cursor, 1);
    }

    const isRefScheduled = this.scheduleService.isScheduledOnDate(
      schedule,
      refStr,
    );

    let currentStreak = runningStreak;
    if (isRefScheduled && !validCompleted.has(refStr)) {
      currentStreak = this.computeStreakEndingBefore(
        schedule,
        startStr,
        refStr,
        validCompleted,
      );
    }

    const totalCompletions = validCompleted.size;
    const completionRate =
      scheduledDaysCount === 0
        ? 0
        : Math.round((totalCompletions / scheduledDaysCount) * 100);

    return {
      currentStreak,
      longestStreak,
      totalCompletions,
      completionRate,
      lastCompletedDate,
    };
  }

  private computeStreakEndingBefore(
    schedule: {
      frequency: HabitFrequency;
      scheduledDays: number[];
      startDate: string;
    },
    startStr: string,
    refStr: string,
    completed: Set<string>,
  ): number {
    let streak = 0;
    let cursor = shiftLocalDate(refStr, -1);

    while (cursor >= startStr) {
      if (this.scheduleService.isScheduledOnDate(schedule, cursor)) {
        if (completed.has(cursor)) {
          streak += 1;
        } else {
          break;
        }
      }
      cursor = shiftLocalDate(cursor, -1);
    }

    return streak;
  }
}
