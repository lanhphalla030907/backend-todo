import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  HabitCategory,
  HabitFrequency,
} from '../generated/prisma/enums.js';
import {
  HABIT_TIMEZONE,
  HabitScheduleService,
  getTodayLocalDate,
  localDateToUtcMidnight,
  toLocalDateString,
} from './habit-schedule.service.js';
import {
  HabitStreakService,
  type HabitStreakStats,
} from './habit-streak.service.js';
import {
  CheckInHabitDto,
  HabitDateQueryDto,
} from './dto/check-in-habit.dto.js';
import { CreateHabitDto } from './dto/create-habit.dto.js';
import { HabitHistoryQueryDto } from './dto/habit-history-query.dto.js';
import { QueryHabitDto } from './dto/query-habit.dto.js';
import { UpdateHabitDto } from './dto/update-habit.dto.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const HABIT_SELECT = {
  id: true,
  title: true,
  description: true,
  category: true,
  icon: true,
  color: true,
  frequency: true,
  scheduledDays: true,
  reminderEnabled: true,
  reminderTime: true,
  startDate: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const COMPLETION_SELECT = {
  id: true,
  habitId: true,
  completedDate: true,
  note: true,
  createdAt: true,
} as const;

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

type SelectedHabit = {
  id: string;
  title: string;
  description: string | null;
  category: HabitCategory;
  icon: string | null;
  color: string | null;
  frequency: HabitFrequency;
  scheduledDays: number[];
  reminderEnabled: boolean;
  reminderTime: string | null;
  startDate: Date;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class HabitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduleService: HabitScheduleService,
    private readonly streakService: HabitStreakService,
  ) {}

  async create(userId: string, dto: CreateHabitDto, now: Date = new Date()) {
    const title = this.validateNonEmptyText(dto.title, 'title');
    const frequency = dto.frequency ?? HabitFrequency.DAILY;
    const scheduledDays = this.scheduleService.validateAndNormalizeSchedule(
      frequency,
      dto.scheduledDays ?? [],
    );
    const reminderTime = this.scheduleService.validateReminderTime(
      dto.reminderTime,
    );
    const startDateStr = dto.startDate
      ? this.scheduleService.validateLocalDate(dto.startDate, 'startDate')
      : getTodayLocalDate(now);

    const habit = await this.prisma.habit.create({
      data: {
        userId,
        title,
        description: dto.description?.trim() || null,
        category: dto.category ?? HabitCategory.OTHER,
        icon: dto.icon?.trim() || null,
        color: dto.color?.trim() || null,
        frequency,
        scheduledDays,
        reminderEnabled: dto.reminderEnabled ?? false,
        reminderTime,
        startDate: localDateToUtcMidnight(startDateStr),
      },
      select: HABIT_SELECT,
    });

    return {
      message: 'Habit created successfully',
      data: this.serializeHabit(habit),
    };
  }

  async findAll(
    userId: string,
    query: QueryHabitDto = {},
    now: Date = new Date(),
  ) {
    const { page, limit, skip } = this.normalizePagination(
      query.page,
      query.limit,
    );

    const where: Prisma.HabitWhereInput = { userId };

    if (query.archived === true) {
      where.archivedAt = { not: null };
    } else if (query.archived === false) {
      where.archivedAt = null;
    }

    if (query.category) {
      where.category = query.category;
    }

    if (query.frequency) {
      where.frequency = query.frequency;
    }

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [habits, total] = await Promise.all([
      this.prisma.habit.findMany({
        where,
        select: HABIT_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.habit.count({ where }),
    ]);

    const completionsMap = await this.loadCompletionsByHabitIds(
      userId,
      habits.map((h) => h.id),
    );
    const todayStr = getTodayLocalDate(now);

    return {
      data: habits.map((habit) => ({
        ...this.serializeHabit(habit),
        stats: this.streakService.calculate({
          frequency: habit.frequency,
          scheduledDays: habit.scheduledDays,
          startDate: habit.startDate,
          completedDates: completionsMap.get(habit.id) ?? [],
          referenceDate: todayStr,
        }),
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getToday(
    userId: string,
    query: HabitDateQueryDto = {},
    now: Date = new Date(),
  ) {
    const targetDate = query.date
      ? this.scheduleService.validateLocalDate(query.date, 'date')
      : getTodayLocalDate(now);

    const activeHabits = await this.prisma.habit.findMany({
      where: {
        userId,
        archivedAt: null,
        startDate: { lte: localDateToUtcMidnight(targetDate) },
      },
      select: HABIT_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const scheduledHabits = activeHabits.filter((habit) =>
      this.scheduleService.shouldAppearInTodayList(habit, targetDate),
    );

    const completionsMap = await this.loadCompletionsByHabitIds(
      userId,
      scheduledHabits.map((h) => h.id),
    );

    const items = scheduledHabits.map((habit) => {
      const completedDates = completionsMap.get(habit.id) ?? [];
      const completedToday = completedDates.includes(targetDate);
      const stats = this.streakService.calculate({
        frequency: habit.frequency,
        scheduledDays: habit.scheduledDays,
        startDate: habit.startDate,
        completedDates,
        referenceDate: targetDate,
      });

      return {
        ...this.serializeHabit(habit),
        completed: completedToday,
        stats,
      };
    });

    const completedCount = items.filter((item) => item.completed).length;

    return {
      data: {
        date: targetDate,
        timezone: HABIT_TIMEZONE,
        summary: {
          scheduled: items.length,
          completed: completedCount,
          remaining: items.length - completedCount,
        },
        habits: items,
      },
    };
  }

  async getOverallStats(userId: string, now: Date = new Date()) {
    const todayStr = getTodayLocalDate(now);

    const habits = await this.prisma.habit.findMany({
      where: { userId },
      select: HABIT_SELECT,
    });

    const completionsMap = await this.loadCompletionsByHabitIds(
      userId,
      habits.map((h) => h.id),
    );

    let activeCount = 0;
    let archivedCount = 0;
    let scheduledToday = 0;
    let completedToday = 0;
    let totalCompletions = 0;
    let longestActiveStreak = 0;

    for (const habit of habits) {
      const completedDates = completionsMap.get(habit.id) ?? [];
      const stats = this.streakService.calculate({
        frequency: habit.frequency,
        scheduledDays: habit.scheduledDays,
        startDate: habit.startDate,
        completedDates,
        referenceDate: todayStr,
      });

      totalCompletions += stats.totalCompletions;

      if (habit.archivedAt) {
        archivedCount += 1;
      } else {
        activeCount += 1;
        if (stats.currentStreak > longestActiveStreak) {
          longestActiveStreak = stats.currentStreak;
        }
        if (this.scheduleService.shouldAppearInTodayList(habit, todayStr)) {
          scheduledToday += 1;
          if (completedDates.includes(todayStr)) {
            completedToday += 1;
          }
        }
      }
    }

    return {
      data: {
        date: todayStr,
        timezone: HABIT_TIMEZONE,
        totalHabits: habits.length,
        activeHabits: activeCount,
        archivedHabits: archivedCount,
        scheduledToday,
        completedToday,
        completionRateToday:
          scheduledToday === 0
            ? 0
            : Math.round((completedToday / scheduledToday) * 100),
        totalCompletions,
        longestActiveStreak,
      },
    };
  }

  async findOne(userId: string, id: string, now: Date = new Date()) {
    const habit = await this.prisma.habit.findFirst({
      where: { id, userId },
      select: HABIT_SELECT,
    });

    if (!habit) {
      throw new NotFoundException('Habit not found');
    }

    const completionsMap = await this.loadCompletionsByHabitIds(userId, [
      habit.id,
    ]);
    const todayStr = getTodayLocalDate(now);

    return {
      data: {
        ...this.serializeHabit(habit),
        stats: this.streakService.calculate({
          frequency: habit.frequency,
          scheduledDays: habit.scheduledDays,
          startDate: habit.startDate,
          completedDates: completionsMap.get(habit.id) ?? [],
          referenceDate: todayStr,
        }),
      },
    };
  }

  async getHabitStats(userId: string, id: string, now: Date = new Date()) {
    const habit = await this.prisma.habit.findFirst({
      where: { id, userId },
      select: HABIT_SELECT,
    });

    if (!habit) {
      throw new NotFoundException('Habit not found');
    }

    const completionsMap = await this.loadCompletionsByHabitIds(userId, [
      habit.id,
    ]);
    const todayStr = getTodayLocalDate(now);

    const stats: HabitStreakStats = this.streakService.calculate({
      frequency: habit.frequency,
      scheduledDays: habit.scheduledDays,
      startDate: habit.startDate,
      completedDates: completionsMap.get(habit.id) ?? [],
      referenceDate: todayStr,
    });

    return {
      data: {
        habitId: habit.id,
        date: todayStr,
        timezone: HABIT_TIMEZONE,
        archived: Boolean(habit.archivedAt),
        ...stats,
      },
    };
  }

  async getHistory(
    userId: string,
    id: string,
    query: HabitHistoryQueryDto = {},
  ) {
    const existing = await this.prisma.habit.findFirst({
      where: { id, userId },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Habit not found');
    }

    const { page, limit, skip } = this.normalizePagination(
      query.page,
      query.limit,
    );

    const where: Prisma.HabitCompletionWhereInput = {
      userId,
      habitId: existing.id,
    };

    const [completions, total] = await Promise.all([
      this.prisma.habitCompletion.findMany({
        where,
        select: COMPLETION_SELECT,
        orderBy: [{ completedDate: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.habitCompletion.count({ where }),
    ]);

    return {
      data: completions.map((c) => ({
        id: c.id,
        habitId: c.habitId,
        completedDate: toLocalDateString(c.completedDate),
        note: c.note,
        createdAt: c.createdAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateHabitDto,
    now: Date = new Date(),
  ) {
    const existing = await this.prisma.habit.findFirst({
      where: { id, userId },
      select: HABIT_SELECT,
    });

    if (!existing) {
      throw new NotFoundException('Habit not found');
    }

    const updateData: Prisma.HabitUncheckedUpdateInput = {};

    if (dto.title !== undefined) {
      updateData.title = this.validateNonEmptyText(dto.title, 'title');
    }
    if (dto.description !== undefined) {
      updateData.description = dto.description?.trim() || null;
    }
    if (dto.category !== undefined) {
      updateData.category = dto.category;
    }
    if (dto.icon !== undefined) {
      updateData.icon = dto.icon?.trim() || null;
    }
    if (dto.color !== undefined) {
      updateData.color = dto.color?.trim() || null;
    }
    if (dto.reminderEnabled !== undefined) {
      updateData.reminderEnabled = dto.reminderEnabled;
    }
    if (dto.reminderTime !== undefined) {
      updateData.reminderTime = this.scheduleService.validateReminderTime(
        dto.reminderTime,
      );
    }
    if (dto.startDate !== undefined) {
      const validStart = this.scheduleService.validateLocalDate(
        dto.startDate,
        'startDate',
      );
      updateData.startDate = localDateToUtcMidnight(validStart);
    }

    if (dto.frequency !== undefined || dto.scheduledDays !== undefined) {
      const nextFrequency = dto.frequency ?? existing.frequency;
      const nextDays =
        dto.scheduledDays !== undefined
          ? dto.scheduledDays
          : nextFrequency === HabitFrequency.DAILY
            ? []
            : existing.scheduledDays;
      updateData.frequency = nextFrequency;
      updateData.scheduledDays =
        this.scheduleService.validateAndNormalizeSchedule(
          nextFrequency,
          nextDays,
        );
    }

    if (dto.archived === true) {
      updateData.archivedAt = existing.archivedAt ?? now;
    } else if (dto.archived === false) {
      updateData.archivedAt = null;
    }

    if (Object.keys(updateData).length === 0) {
      return {
        message: 'Habit updated successfully',
        data: this.serializeHabit(existing),
      };
    }

    const updated = await this.prisma.habit.update({
      where: { id: existing.id, userId },
      data: updateData,
      select: HABIT_SELECT,
    });

    return {
      message: 'Habit updated successfully',
      data: this.serializeHabit(updated),
    };
  }

  /**
   * Soft-deletes (archives) a habit so historical completion records are preserved.
   */
  async remove(userId: string, id: string, now: Date = new Date()) {
    const existing = await this.prisma.habit.findFirst({
      where: { id, userId },
      select: { id: true, archivedAt: true },
    });

    if (!existing) {
      throw new NotFoundException('Habit not found');
    }

    const updated = await this.prisma.habit.update({
      where: { id: existing.id, userId },
      data: { archivedAt: existing.archivedAt ?? now },
      select: HABIT_SELECT,
    });

    return {
      message: 'Habit archived successfully',
      data: this.serializeHabit(updated),
    };
  }

  async checkIn(
    userId: string,
    id: string,
    dto: CheckInHabitDto = {},
    now: Date = new Date(),
  ) {
    const targetDate = dto.date
      ? this.scheduleService.validateLocalDate(dto.date, 'date')
      : getTodayLocalDate(now);

    return this.prisma.$transaction(async (tx) => {
      const habit = await tx.habit.findFirst({
        where: { id, userId },
        select: HABIT_SELECT,
      });

      if (!habit) {
        throw new NotFoundException('Habit not found');
      }

      this.scheduleService.validateCompletionDate(habit, targetDate, now);

      let completion: {
        id: string;
        habitId: string;
        completedDate: Date;
        note: string | null;
        createdAt: Date;
      };

      try {
        completion = await tx.habitCompletion.create({
          data: {
            habitId: habit.id,
            userId,
            completedDate: localDateToUtcMidnight(targetDate),
            note: dto.note?.trim() || null,
          },
          select: COMPLETION_SELECT,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'Habit is already checked in for this date',
          );
        }
        throw error;
      }

      const allCompletions = await tx.habitCompletion.findMany({
        where: { userId, habitId: habit.id },
        select: { completedDate: true },
      });

      const stats = this.streakService.calculate({
        frequency: habit.frequency,
        scheduledDays: habit.scheduledDays,
        startDate: habit.startDate,
        completedDates: allCompletions.map((c) => c.completedDate),
        referenceDate: getTodayLocalDate(now),
      });

      return {
        message: 'Habit checked in successfully',
        data: {
          completion: {
            id: completion.id,
            habitId: completion.habitId,
            completedDate: toLocalDateString(completion.completedDate),
            note: completion.note,
            createdAt: completion.createdAt,
          },
          completed: true,
          currentStreak: stats.currentStreak,
          longestStreak: stats.longestStreak,
          totalCompletions: stats.totalCompletions,
          completionRate: stats.completionRate,
          lastCompletedDate: stats.lastCompletedDate,
        },
      };
    });
  }

  async undoCheckIn(
    userId: string,
    id: string,
    query: HabitDateQueryDto = {},
    now: Date = new Date(),
  ) {
    const habit = await this.prisma.habit.findFirst({
      where: { id, userId },
      select: HABIT_SELECT,
    });

    if (!habit) {
      throw new NotFoundException('Habit not found');
    }

    const targetDate = query.date
      ? this.scheduleService.validateLocalDate(query.date, 'date')
      : getTodayLocalDate(now);

    const deleted = await this.prisma.habitCompletion.deleteMany({
      where: {
        userId,
        habitId: habit.id,
        completedDate: localDateToUtcMidnight(targetDate),
      },
    });

    if (deleted.count === 0) {
      throw new NotFoundException('Check-in not found for the specified date');
    }

    const remaining = await this.prisma.habitCompletion.findMany({
      where: { userId, habitId: habit.id },
      select: { completedDate: true },
    });

    const stats = this.streakService.calculate({
      frequency: habit.frequency,
      scheduledDays: habit.scheduledDays,
      startDate: habit.startDate,
      completedDates: remaining.map((c) => c.completedDate),
      referenceDate: getTodayLocalDate(now),
    });

    return {
      message: 'Habit check-in removed successfully',
      data: {
        habitId: habit.id,
        completedDate: targetDate,
        completed: false,
        currentStreak: stats.currentStreak,
        longestStreak: stats.longestStreak,
        totalCompletions: stats.totalCompletions,
        completionRate: stats.completionRate,
        lastCompletedDate: stats.lastCompletedDate,
      },
    };
  }

  private async loadCompletionsByHabitIds(
    userId: string,
    habitIds: string[],
  ): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (habitIds.length === 0) {
      return map;
    }

    const rows = await this.prisma.habitCompletion.findMany({
      where: {
        userId,
        habitId: { in: habitIds },
      },
      select: {
        habitId: true,
        completedDate: true,
      },
    });

    for (const row of rows) {
      const list = map.get(row.habitId) ?? [];
      list.push(toLocalDateString(row.completedDate));
      map.set(row.habitId, list);
    }

    return map;
  }

  private serializeHabit(habit: SelectedHabit) {
    return {
      ...habit,
      startDate: toLocalDateString(habit.startDate),
    };
  }

  private validateNonEmptyText(value: unknown, fieldName: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new BadRequestException(`${fieldName} cannot be empty`);
    }
    return value.trim();
  }

  private normalizePagination(
    rawPage?: number,
    rawLimit?: number,
  ): { page: number; limit: number; skip: number } {
    const page =
      rawPage && Number.isInteger(rawPage) && rawPage >= 1
        ? rawPage
        : DEFAULT_PAGE;
    const limit =
      rawLimit && Number.isInteger(rawLimit) && rawLimit >= 1
        ? Math.min(rawLimit, MAX_LIMIT)
        : DEFAULT_LIMIT;

    return { page, limit, skip: (page - 1) * limit };
  }
}
