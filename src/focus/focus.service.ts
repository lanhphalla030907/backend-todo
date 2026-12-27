import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  FocusSessionMode,
  FocusSessionStatus,
  FocusSessionType,
} from '../generated/prisma/enums.js';
import {
  shiftLocalDate,
  validateLocalDateString,
} from '../habits/habit-schedule.service.js';
import {
  DAILY_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
} from '../notifications/daily-reminder.service.js';
import {
  FOCUS_NOTIFICATION_PENDING_ERROR,
  FocusNotificationService,
} from '../notifications/focus-notification.service.js';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import {
  type FocusStatsQueryDto,
  type FocusStatsRange,
} from './dto/focus-stats-query.dto.js';
import { QueryFocusSessionsDto } from './dto/query-focus-sessions.dto.js';
import {
  MAX_SESSION_DURATION_SECONDS,
  MIN_SESSION_DURATION_SECONDS,
  StartFocusSessionDto,
} from './dto/start-focus-session.dto.js';
import {
  DEFAULT_FOCUS_GOAL_MINUTES,
  MAX_FOCUS_GOAL_MINUTES,
  MIN_FOCUS_GOAL_MINUTES,
  UpdateFocusGoalDto,
} from './dto/update-focus-goal.dto.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const RANGE_DAYS: Record<FocusStatsRange, number> = {
  daily: 1,
  weekly: 7,
  monthly: 30,
};

const FOCUS_SESSION_SELECT = {
  id: true,
  taskId: true,
  task: {
    select: {
      id: true,
      title: true,
      isDone: true,
    },
  },
  type: true,
  status: true,
  mode: true,
  plannedDurationSeconds: true,
  actualDurationSeconds: true,
  startedAt: true,
  endedAt: true,
  interruptedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const FOCUS_GOAL_SELECT = {
  id: true,
  targetMinutes: true,
  enabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Computes elapsed seconds from server-side timestamps without trusting client input.
 */
export function calculateElapsedSeconds(startedAt: Date, endedAt: Date): number {
  const diffMs = endedAt.getTime() - startedAt.getTime();
  return Math.max(0, Math.round(diffMs / 1000));
}

@Injectable()
export class FocusService {
  private readonly logger = new Logger(FocusService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly focusNotificationService?: FocusNotificationService,
  ) {}

  async startSession(
    userId: string,
    dto: StartFocusSessionDto,
    now: Date = new Date(),
  ) {
    if (
      !Number.isInteger(dto.plannedDurationSeconds) ||
      dto.plannedDurationSeconds < MIN_SESSION_DURATION_SECONDS ||
      dto.plannedDurationSeconds > MAX_SESSION_DURATION_SECONDS
    ) {
      throw new BadRequestException(
        `plannedDurationSeconds must be an integer between ${MIN_SESSION_DURATION_SECONDS} and ${MAX_SESSION_DURATION_SECONDS}`,
      );
    }

    if (dto.taskId !== undefined) {
      await this.assertTaskOwnership(userId, dto.taskId);
    }

    try {
      const session = await this.prisma.focusSession.create({
        data: {
          userId,
          taskId: dto.taskId ?? null,
          type: dto.type ?? FocusSessionType.FOCUS,
          mode: dto.mode ?? FocusSessionMode.POMODORO,
          status: FocusSessionStatus.IN_PROGRESS,
          plannedDurationSeconds: dto.plannedDurationSeconds,
          startedAt: now,
        },
        select: FOCUS_SESSION_SELECT,
      });

      return {
        message: 'Focus session started successfully',
        data: session,
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          'An active focus session is already in progress',
        );
      }
      throw error;
    }
  }

  async completeSession(
    userId: string,
    id: string,
    now: Date = new Date(),
  ) {
    const result = await this.finalizeSession(
      userId,
      id,
      FocusSessionStatus.COMPLETED,
      now,
    );

    // Best-effort enqueue after transaction commit so queue outages never
    // roll back or fail a completed focus session.
    if (this.focusNotificationService && result.data?.id) {
      try {
        await this.focusNotificationService.enqueueCompletedSession(
          userId,
          result.data.id,
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.warn(
          `Failed to enqueue focus completion notification for session ${result.data.id}: ${message}`,
        );
      }
    }

    return result;
  }

  async interruptSession(
    userId: string,
    id: string,
    now: Date = new Date(),
  ) {
    return this.finalizeSession(
      userId,
      id,
      FocusSessionStatus.INTERRUPTED,
      now,
    );
  }

  private async finalizeSession(
    userId: string,
    id: string,
    nextStatus: 'COMPLETED' | 'INTERRUPTED',
    now: Date,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.focusSession.findFirst({
        where: { id, userId },
        select: {
          id: true,
          status: true,
          startedAt: true,
        },
      });

      if (!existing) {
        throw new NotFoundException('Focus session not found');
      }

      if (existing.status !== FocusSessionStatus.IN_PROGRESS) {
        throw new ConflictException(
          `Focus session is already ${existing.status.toLowerCase()}`,
        );
      }

      const actualDurationSeconds = calculateElapsedSeconds(
        existing.startedAt,
        now,
      );

      // Atomic status guard prevents concurrent complete/interrupt races.
      const updatedCount = await tx.focusSession.updateMany({
        where: {
          id: existing.id,
          userId,
          status: FocusSessionStatus.IN_PROGRESS,
        },
        data: {
          status: nextStatus,
          actualDurationSeconds,
          endedAt: now,
          ...(nextStatus === FocusSessionStatus.INTERRUPTED
            ? { interruptedAt: now }
            : {}),
        },
      });

      if (updatedCount.count !== 1) {
        throw new ConflictException(
          'Focus session was updated concurrently; please refresh',
        );
      }

      // Durable transactional outbox: ensures notification intent survives
      // Redis outages or process restarts right after commit.
      if (nextStatus === FocusSessionStatus.COMPLETED) {
        await tx.focusNotificationLog.create({
          data: {
            sessionId: existing.id,
            userId,
            status: 'FAILED',
            error: FOCUS_NOTIFICATION_PENDING_ERROR,
          },
          select: { id: true },
        });
      }

      const updated = await tx.focusSession.findFirst({
        where: { id: existing.id, userId },
        select: FOCUS_SESSION_SELECT,
      });

      return {
        message:
          nextStatus === FocusSessionStatus.COMPLETED
            ? 'Focus session completed successfully'
            : 'Focus session interrupted successfully',
        data: updated,
      };
    });
  }

  async getActiveSession(userId: string) {
    const session = await this.prisma.focusSession.findFirst({
      where: {
        userId,
        status: FocusSessionStatus.IN_PROGRESS,
      },
      orderBy: { startedAt: 'desc' },
      select: FOCUS_SESSION_SELECT,
    });

    return {
      data: session,
    };
  }

  async findAll(userId: string, query: QueryFocusSessionsDto = {}) {
    const { page, limit, skip } = this.normalizePagination(
      query.page,
      query.limit,
    );

    const where: Prisma.FocusSessionWhereInput = { userId };

    if (query.type) where.type = query.type;
    if (query.status) where.status = query.status;
    if (query.mode) where.mode = query.mode;
    if (query.taskId) where.taskId = query.taskId;

    if (query.startDate || query.endDate) {
      const startedAt: Prisma.DateTimeFilter = {};
      if (query.startDate) {
        validateLocalDateString(query.startDate, 'startDate');
        startedAt.gte = getUtcRangeForLocalDate(
          query.startDate,
          DAILY_REMINDER_TIMEZONE,
        ).start;
      }
      if (query.endDate) {
        validateLocalDateString(query.endDate, 'endDate');
        startedAt.lt = getUtcRangeForLocalDate(
          query.endDate,
          DAILY_REMINDER_TIMEZONE,
        ).end;
      }
      if (
        query.startDate &&
        query.endDate &&
        query.startDate > query.endDate
      ) {
        throw new BadRequestException(
          'startDate must be on or before endDate',
        );
      }
      where.startedAt = startedAt;
    }

    const [sessions, total] = await Promise.all([
      this.prisma.focusSession.findMany({
        where,
        select: FOCUS_SESSION_SELECT,
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.focusSession.count({ where }),
    ]);

    return {
      data: sessions,
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async findOne(userId: string, id: string) {
    const session = await this.prisma.focusSession.findFirst({
      where: { id, userId },
      select: FOCUS_SESSION_SELECT,
    });

    if (!session) {
      throw new NotFoundException('Focus session not found');
    }

    return {
      data: session,
    };
  }

  async getGoal(userId: string) {
    const goal = await this.prisma.focusDailyGoal.findUnique({
      where: { userId },
      select: FOCUS_GOAL_SELECT,
    });

    if (!goal) {
      return {
        data: {
          id: null,
          targetMinutes: DEFAULT_FOCUS_GOAL_MINUTES,
          enabled: true,
          createdAt: null,
          updatedAt: null,
        },
      };
    }

    return {
      data: goal,
    };
  }

  async updateGoal(userId: string, dto: UpdateFocusGoalDto) {
    if (dto.targetMinutes !== undefined) {
      if (
        !Number.isInteger(dto.targetMinutes) ||
        dto.targetMinutes < MIN_FOCUS_GOAL_MINUTES ||
        dto.targetMinutes > MAX_FOCUS_GOAL_MINUTES
      ) {
        throw new BadRequestException(
          `targetMinutes must be an integer between ${MIN_FOCUS_GOAL_MINUTES} and ${MAX_FOCUS_GOAL_MINUTES}`,
        );
      }
    }

    const goal = await this.prisma.focusDailyGoal.upsert({
      where: { userId },
      create: {
        userId,
        targetMinutes: dto.targetMinutes ?? DEFAULT_FOCUS_GOAL_MINUTES,
        enabled: dto.enabled ?? true,
      },
      update: {
        ...(dto.targetMinutes !== undefined
          ? { targetMinutes: dto.targetMinutes }
          : {}),
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      },
      select: FOCUS_GOAL_SELECT,
    });

    return {
      message: 'Focus daily goal updated successfully',
      data: goal,
    };
  }

  async getStats(
    userId: string,
    query: FocusStatsQueryDto = {},
    now: Date = new Date(),
  ) {
    const range: FocusStatsRange =
      query.range && query.range in RANGE_DAYS ? query.range : 'weekly';
    const totalDays = RANGE_DAYS[range];
    const refDateStr = query.date
      ? validateLocalDateString(query.date, 'date')
      : getPhnomPenhDateString(now);
    const startDateStr = shiftLocalDate(refDateStr, -(totalDays - 1));

    const { start: rangeStart } = getUtcRangeForLocalDate(
      startDateStr,
      DAILY_REMINDER_TIMEZONE,
    );
    const { start: todayStart, end: todayEnd } = getUtcRangeForLocalDate(
      refDateStr,
      DAILY_REMINDER_TIMEZONE,
    );

    const [sessions, goalRecord] = await Promise.all([
      this.prisma.focusSession.findMany({
        where: {
          userId,
          type: FocusSessionType.FOCUS,
          status: {
            in: [
              FocusSessionStatus.COMPLETED,
              FocusSessionStatus.INTERRUPTED,
            ],
          },
          startedAt: {
            gte: rangeStart,
            lt: todayEnd,
          },
        },
        select: {
          status: true,
          actualDurationSeconds: true,
          startedAt: true,
          taskId: true,
          task: {
            select: {
              id: true,
              title: true,
            },
          },
        },
      }),
      this.prisma.focusDailyGoal.findUnique({
        where: { userId },
        select: { targetMinutes: true, enabled: true },
      }),
    ]);

    let completedSessions = 0;
    let interruptedSessions = 0;
    let totalActualSeconds = 0;
    let todayActualSeconds = 0;

    const secondsByDay = new Map<string, number>();
    const byTaskMap = new Map<
      string,
      { taskId: string; title: string; seconds: number; sessions: number }
    >();

    for (const s of sessions) {
      if (s.status === FocusSessionStatus.INTERRUPTED) {
        interruptedSessions += 1;
        continue;
      }

      if (s.status !== FocusSessionStatus.COMPLETED) {
        continue;
      }

      const actualSec = Math.max(0, s.actualDurationSeconds ?? 0);
      completedSessions += 1;
      totalActualSeconds += actualSec;

      if (s.startedAt >= todayStart && s.startedAt < todayEnd) {
        todayActualSeconds += actualSec;
      }

      const dayKey = getPhnomPenhDateString(s.startedAt);
      secondsByDay.set(dayKey, (secondsByDay.get(dayKey) ?? 0) + actualSec);

      if (s.taskId && s.task) {
        const entry = byTaskMap.get(s.taskId) ?? {
          taskId: s.taskId,
          title: s.task.title,
          seconds: 0,
          sessions: 0,
        };
        entry.seconds += actualSec;
        entry.sessions += 1;
        byTaskMap.set(s.taskId, entry);
      }
    }

    const totalFinished = completedSessions + interruptedSessions;
    const completionRate =
      totalFinished === 0
        ? 0
        : Math.round((completedSessions / totalFinished) * 100);

    const averageSessionSeconds =
      completedSessions === 0
        ? 0
        : Math.round(totalActualSeconds / completedSessions);

    const todayFocusMinutes = Math.round(todayActualSeconds / 60);
    const targetMinutes =
      goalRecord?.targetMinutes ?? DEFAULT_FOCUS_GOAL_MINUTES;
    const goalEnabled = goalRecord?.enabled ?? true;
    const remainingMinutes = goalEnabled
      ? Math.max(0, targetMinutes - todayFocusMinutes)
      : 0;
    const goalAchieved = goalEnabled && todayFocusMinutes >= targetMinutes;
    const goalProgressPct =
      !goalEnabled || targetMinutes <= 0
        ? 0
        : Math.min(100, Math.round((todayFocusMinutes / targetMinutes) * 100));

    const byDay = Array.from({ length: totalDays }, (_, idx) => {
      const date = shiftLocalDate(startDateStr, idx);
      return {
        date,
        focusMinutes: Math.round((secondsByDay.get(date) ?? 0) / 60),
      };
    });

    const byTask = Array.from(byTaskMap.values())
      .map((entry) => ({
        taskId: entry.taskId,
        title: entry.title,
        focusMinutes: Math.round(entry.seconds / 60),
        sessions: entry.sessions,
      }))
      .sort((a, b) => b.focusMinutes - a.focusMinutes);

    let mostProductiveDay: { date: string; focusMinutes: number } | null = null;
    for (const d of byDay) {
      if (
        d.focusMinutes > 0 &&
        (!mostProductiveDay || d.focusMinutes > mostProductiveDay.focusMinutes)
      ) {
        mostProductiveDay = d;
      }
    }

    const mostFocusedTask = byTask.length > 0 ? byTask[0] : null;

    return {
      data: {
        range,
        date: refDateStr,
        timezone: DAILY_REMINDER_TIMEZONE,
        completedFocusSessions: completedSessions,
        interruptedFocusSessions: interruptedSessions,
        totalFocusMinutes: Math.round(totalActualSeconds / 60),
        todayFocusMinutes,
        averageSessionSeconds,
        completionRate,
        mostProductiveDay,
        mostFocusedTask,
        dailyGoal: {
          targetMinutes,
          enabled: goalEnabled,
          completedMinutes: todayFocusMinutes,
          remainingMinutes,
          goalAchieved,
          progressPercentage: goalProgressPct,
        },
        byDay,
        byTask,
      },
    };
  }

  async getTaskStats(userId: string, taskId: string) {
    await this.assertTaskOwnership(userId, taskId);

    const whereCompletedFocus: Prisma.FocusSessionWhereInput = {
      userId,
      taskId,
      type: FocusSessionType.FOCUS,
      status: FocusSessionStatus.COMPLETED,
    };

    const [aggregate, recentSessions] = await Promise.all([
      this.prisma.focusSession.aggregate({
        where: whereCompletedFocus,
        _count: { _all: true },
        _sum: { actualDurationSeconds: true },
        _max: { endedAt: true, startedAt: true },
      }),
      this.prisma.focusSession.findMany({
        where: whereCompletedFocus,
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: 10,
        select: {
          id: true,
          mode: true,
          plannedDurationSeconds: true,
          actualDurationSeconds: true,
          startedAt: true,
          endedAt: true,
        },
      }),
    ]);

    const totalSessions = aggregate._count._all;
    const totalFocusSeconds = Math.max(
      0,
      aggregate._sum.actualDurationSeconds ?? 0,
    );
    const averageSessionSeconds =
      totalSessions === 0 ? 0 : Math.round(totalFocusSeconds / totalSessions);

    return {
      data: {
        taskId,
        totalSessions,
        totalFocusSeconds,
        totalFocusMinutes: Math.round(totalFocusSeconds / 60),
        averageSessionSeconds,
        lastSessionAt: aggregate._max.endedAt ?? aggregate._max.startedAt ?? null,
        recentSessions,
      },
    };
  }

  private async assertTaskOwnership(
    userId: string,
    taskId: string,
  ): Promise<void> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, userId },
      select: { id: true },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }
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
