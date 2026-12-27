import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  FocusSessionStatus,
  FocusSessionType,
  ReviewRating,
} from '../generated/prisma/enums.js';
import {
  HabitScheduleService,
  getDayOfWeekFromLocalDate,
  localDateToUtcMidnight,
  shiftLocalDate,
  toLocalDateString,
  validateLocalDateString,
} from '../habits/habit-schedule.service.js';
import {
  DAILY_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
} from '../notifications/daily-reminder.service.js';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import { DEFAULT_FOCUS_GOAL_MINUTES } from '../focus/dto/update-focus-goal.dto.js';
import type { UpsertWeeklyReflectionDto } from './dto/upsert-weekly-reflection.dto.js';
import type { WeeklySummaryQueryDto } from './dto/weekly-summary-query.dto.js';

const REFLECTION_SELECT = {
  id: true,
  weekStart: true,
  wins: true,
  challenges: true,
  lessonsLearned: true,
  improvements: true,
  weeklyRating: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Returns the Monday (`YYYY-MM-DD`) of the week containing `dateStr`. */
export function getMondayOfWeek(dateStr: string): string {
  validateLocalDateString(dateStr, 'date');
  const dow = getDayOfWeekFromLocalDate(dateStr); // 0=Sun..6=Sat
  const daysSinceMonday = dow === 0 ? 6 : dow - 1;
  return shiftLocalDate(dateStr, -daysSinceMonday);
}

@Injectable()
export class WeeklyReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly habitScheduleService: HabitScheduleService,
  ) {}

  async getSummary(
    userId: string,
    query: WeeklySummaryQueryDto = {},
    now: Date = new Date(),
  ) {
    const todayLocal = getPhnomPenhDateString(now);

    let weekStart: string;
    if (query.weekStart !== undefined) {
      weekStart = validateLocalDateString(query.weekStart, 'weekStart');
      if (getDayOfWeekFromLocalDate(weekStart) !== 1) {
        throw new BadRequestException(
          'weekStart must be a Monday (YYYY-MM-DD)',
        );
      }
    } else {
      weekStart = getMondayOfWeek(todayLocal);
    }

    const weekDates = Array.from({ length: 7 }, (_, i) =>
      shiftLocalDate(weekStart, i),
    );
    const weekEnd = weekDates[6];

    const { start: weekStartUtc } = getUtcRangeForLocalDate(
      weekStart,
      DAILY_REMINDER_TIMEZONE,
    );
    const { end: weekEndUtc } = getUtcRangeForLocalDate(
      weekEnd,
      DAILY_REMINDER_TIMEZONE,
    );

    const [
      tasks,
      habits,
      habitCompletions,
      focusSessions,
      focusGoal,
      reviewLogs,
    ] = await Promise.all([
      this.prisma.task.findMany({
        where: {
          userId,
          scheduledAt: {
            gte: weekStartUtc,
            lt: weekEndUtc,
          },
        },
        select: {
          isDone: true,
          scheduledAt: true,
        },
      }),
      this.prisma.habit.findMany({
        where: {
          userId,
          startDate: { lte: localDateToUtcMidnight(weekEnd) },
          OR: [
            { archivedAt: null },
            { archivedAt: { gte: weekStartUtc } },
          ],
        },
        select: {
          id: true,
          frequency: true,
          scheduledDays: true,
          startDate: true,
          archivedAt: true,
        },
      }),
      this.prisma.habitCompletion.findMany({
        where: {
          userId,
          completedDate: {
            gte: localDateToUtcMidnight(weekStart),
            lte: localDateToUtcMidnight(weekEnd),
          },
        },
        select: {
          habitId: true,
          completedDate: true,
        },
      }),
      this.prisma.focusSession.findMany({
        where: {
          userId,
          type: FocusSessionType.FOCUS,
          status: FocusSessionStatus.COMPLETED,
          startedAt: {
            gte: weekStartUtc,
            lt: weekEndUtc,
          },
        },
        select: {
          actualDurationSeconds: true,
          startedAt: true,
        },
      }),
      this.prisma.focusDailyGoal.findUnique({
        where: { userId },
        select: {
          targetMinutes: true,
          enabled: true,
        },
      }),
      this.prisma.flashcardReviewLog.findMany({
        where: {
          userId,
          localDate: {
            gte: weekStart,
            lte: weekEnd,
          },
        },
        select: {
          flashcardId: true,
          rating: true,
          localDate: true,
        },
      }),
    ]);

    // --- Per-day accumulators ---
    const tasksCompletedByDay = new Map<string, number>();
    const habitsCompletedByDay = new Map<string, number>();
    const focusSecondsByDay = new Map<string, number>();
    const reviewsByDay = new Map<string, number>();

    // --- Tasks ---
    const totalTasksDue = tasks.length;
    let completedTasks = 0;
    let overdueTasks = 0;

    for (const t of tasks) {
      if (t.isDone) {
        completedTasks += 1;
        const dayKey = getPhnomPenhDateString(t.scheduledAt);
        if (dayKey <= todayLocal) {
          tasksCompletedByDay.set(
            dayKey,
            (tasksCompletedByDay.get(dayKey) ?? 0) + 1,
          );
        }
      } else if (t.scheduledAt < now) {
        overdueTasks += 1;
      }
    }

    const incompleteTasks = totalTasksDue - completedTasks;
    const taskCompletionRate =
      totalTasksDue === 0
        ? 0
        : Math.round((completedTasks / totalTasksDue) * 100);

    // --- Habits ---
    const completionSet = new Set<string>();
    for (const c of habitCompletions) {
      const dateStr = toLocalDateString(c.completedDate);
      if (dateStr <= todayLocal) {
        completionSet.add(`${c.habitId}:${dateStr}`);
      }
    }

    let scheduledOccurrences = 0;
    let completedOccurrences = 0;

    for (const habit of habits) {
      const archivedDateLocal = habit.archivedAt
        ? getPhnomPenhDateString(habit.archivedAt)
        : null;

      for (const dateStr of weekDates) {
        // Do not count future days as missed or completed historical activity.
        if (dateStr > todayLocal) {
          continue;
        }
        if (archivedDateLocal && dateStr > archivedDateLocal) {
          continue;
        }
        if (!this.habitScheduleService.isScheduledOnDate(habit, dateStr)) {
          continue;
        }

        scheduledOccurrences += 1;
        if (completionSet.has(`${habit.id}:${dateStr}`)) {
          completedOccurrences += 1;
          habitsCompletedByDay.set(
            dateStr,
            (habitsCompletedByDay.get(dateStr) ?? 0) + 1,
          );
        }
      }
    }

    const missedOccurrences = scheduledOccurrences - completedOccurrences;
    const weeklyConsistency =
      scheduledOccurrences === 0
        ? 0
        : Math.round((completedOccurrences / scheduledOccurrences) * 100);

    // --- Focus ---
    let totalFocusSeconds = 0;
    let completedFocusSessions = 0;

    for (const s of focusSessions) {
      const dayKey = getPhnomPenhDateString(s.startedAt);
      if (dayKey > todayLocal) {
        continue;
      }
      const actualSec = Math.max(0, s.actualDurationSeconds ?? 0);
      totalFocusSeconds += actualSec;
      completedFocusSessions += 1;
      focusSecondsByDay.set(
        dayKey,
        (focusSecondsByDay.get(dayKey) ?? 0) + actualSec,
      );
    }

    const totalFocusMinutes = Math.round(totalFocusSeconds / 60);
    const averageSessionSeconds =
      completedFocusSessions === 0
        ? 0
        : Math.round(totalFocusSeconds / completedFocusSessions);

    const dailyGoalTargetMinutes =
      focusGoal?.targetMinutes ?? DEFAULT_FOCUS_GOAL_MINUTES;
    const dailyGoalEnabled = focusGoal?.enabled ?? true;

    const focusByDay = weekDates.map((date) => ({
      date,
      focusMinutes: Math.round((focusSecondsByDay.get(date) ?? 0) / 60),
    }));

    const daysGoalAchieved = dailyGoalEnabled
      ? focusByDay.filter(
          (d) => d.date <= todayLocal && d.focusMinutes >= dailyGoalTargetMinutes,
        ).length
      : 0;

    // --- Flashcards ---
    const uniqueCardIds = new Set<string>();
    const ratingDistribution: Record<ReviewRating, number> = {
      [ReviewRating.AGAIN]: 0,
      [ReviewRating.HARD]: 0,
      [ReviewRating.GOOD]: 0,
      [ReviewRating.EASY]: 0,
    };
    let totalReviews = 0;

    for (const r of reviewLogs) {
      if (r.localDate > todayLocal) {
        continue;
      }
      totalReviews += 1;
      uniqueCardIds.add(r.flashcardId);
      if (r.rating in ratingDistribution) {
        ratingDistribution[r.rating] += 1;
      }
      reviewsByDay.set(
        r.localDate,
        (reviewsByDay.get(r.localDate) ?? 0) + 1,
      );
    }

    const flashcardsByDay = weekDates.map((date) => ({
      date,
      reviews: reviewsByDay.get(date) ?? 0,
    }));

    // --- Combined 7-day timeline (Monday -> Sunday) ---
    const dailyActivity = weekDates.map((date) => ({
      date,
      isFuture: date > todayLocal,
      tasksCompleted: tasksCompletedByDay.get(date) ?? 0,
      habitsCompleted: habitsCompletedByDay.get(date) ?? 0,
      focusMinutes: Math.round((focusSecondsByDay.get(date) ?? 0) / 60),
      flashcardReviews: reviewsByDay.get(date) ?? 0,
    }));

    return {
      data: {
        weekStart,
        weekEnd,
        timezone: DAILY_REMINDER_TIMEZONE,
        tasks: {
          totalDue: totalTasksDue,
          completed: completedTasks,
          incomplete: incompleteTasks,
          overdue: overdueTasks,
          completionRate: taskCompletionRate,
        },
        habits: {
          scheduledOccurrences,
          completedOccurrences,
          missedOccurrences,
          weeklyConsistency,
        },
        focus: {
          totalFocusMinutes,
          completedSessions: completedFocusSessions,
          averageSessionSeconds,
          dailyGoalTargetMinutes,
          dailyGoalEnabled,
          daysGoalAchieved,
          byDay: focusByDay,
        },
        flashcards: {
          totalReviews,
          uniqueCardsReviewed: uniqueCardIds.size,
          ratingDistribution,
          byDay: flashcardsByDay,
        },
        dailyActivity,
      },
    };
  }

  private resolveWeekStart(rawWeekStart?: string, now: Date = new Date()): string {
    if (rawWeekStart !== undefined) {
      const validated = validateLocalDateString(rawWeekStart, 'weekStart');
      if (getDayOfWeekFromLocalDate(validated) !== 1) {
        throw new BadRequestException(
          'weekStart must be a Monday (YYYY-MM-DD)',
        );
      }
      return validated;
    }

    return getMondayOfWeek(getPhnomPenhDateString(now));
  }

  async getReflection(
    userId: string,
    query: WeeklySummaryQueryDto = {},
    now: Date = new Date(),
  ) {
    const weekStart = this.resolveWeekStart(query.weekStart, now);
    const reflection = await this.prisma.weeklyReflection.findUnique({
      where: {
        userId_weekStart: {
          userId,
          weekStart: localDateToUtcMidnight(weekStart),
        },
      },
      select: REFLECTION_SELECT,
    });

    if (!reflection) {
      return { data: null };
    }

    return {
      data: {
        ...reflection,
        weekStart: toLocalDateString(reflection.weekStart),
      },
    };
  }

  async upsertReflection(
    userId: string,
    query: WeeklySummaryQueryDto = {},
    dto: UpsertWeeklyReflectionDto = {},
    now: Date = new Date(),
  ) {
    const weekStart = this.resolveWeekStart(query.weekStart, now);

    if (dto.weeklyRating !== undefined && dto.weeklyRating !== null) {
      if (
        !Number.isInteger(dto.weeklyRating) ||
        dto.weeklyRating < 1 ||
        dto.weeklyRating > 5
      ) {
        throw new BadRequestException(
          'weeklyRating must be an integer between 1 and 5',
        );
      }
    }

    const weekStartDate = localDateToUtcMidnight(weekStart);

    const saved = await this.prisma.weeklyReflection.upsert({
      where: {
        userId_weekStart: {
          userId,
          weekStart: weekStartDate,
        },
      },
      create: {
        userId,
        weekStart: weekStartDate,
        wins: dto.wins ?? '',
        challenges: dto.challenges ?? '',
        lessonsLearned: dto.lessonsLearned ?? '',
        improvements: dto.improvements ?? '',
        weeklyRating: dto.weeklyRating ?? null,
      },
      update: {
        ...(dto.wins !== undefined ? { wins: dto.wins } : {}),
        ...(dto.challenges !== undefined ? { challenges: dto.challenges } : {}),
        ...(dto.lessonsLearned !== undefined
          ? { lessonsLearned: dto.lessonsLearned }
          : {}),
        ...(dto.improvements !== undefined
          ? { improvements: dto.improvements }
          : {}),
        ...(dto.weeklyRating !== undefined
          ? { weeklyRating: dto.weeklyRating }
          : {}),
      },
      select: REFLECTION_SELECT,
    });

    return {
      message: 'Weekly reflection saved successfully',
      data: {
        ...saved,
        weekStart: toLocalDateString(saved.weekStart),
      },
    };
  }

  async deleteReflection(
    userId: string,
    query: WeeklySummaryQueryDto = {},
    now: Date = new Date(),
  ) {
    const weekStart = this.resolveWeekStart(query.weekStart, now);
    const deleted = await this.prisma.weeklyReflection.deleteMany({
      where: {
        userId,
        weekStart: localDateToUtcMidnight(weekStart),
      },
    });

    if (deleted.count === 0) {
      throw new NotFoundException('Weekly reflection not found');
    }

    return {
      message: 'Weekly reflection deleted successfully',
    };
  }
}
