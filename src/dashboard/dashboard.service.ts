import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import type { AnalyticsRange } from './dto/dashboard-analytics-query.dto.js';

const DASHBOARD_TIMEZONE = 'Asia/Phnom_Penh';
const UPCOMING_TASKS_LIMIT = 5;
const PINNED_NOTES_LIMIT = 5;
const RANGE_DAYS: Record<AnalyticsRange, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

const TASK_SELECT = {
  id: true,
  title: true,
  description: true,
  scheduledAt: true,
  alertAt: true,
  isDone: true,
  createdAt: true,
  updatedAt: true,
} as const;

const NOTE_SELECT = {
  id: true,
  title: true,
  content: true,
  isPinned: true,
  createdAt: true,
  updatedAt: true,
} as const;

function getLocalDateString(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function shiftDateString(dateStr: string, deltaDays: number): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getDashboard(userId: string) {
    const now = new Date();
    const todayDateStr = getLocalDateString(now, DASHBOARD_TIMEZONE);
    const { start: todayStart, end: todayEnd } = getUtcRangeForLocalDate(
      todayDateStr,
      DASHBOARD_TIMEZONE,
    );

    const [
      totalTasks,
      pendingTasks,
      completedTasks,
      overdueTasks,
      todayTasks,
      upcomingTasks,
      pinnedNotes,
    ] = await Promise.all([
      this.prisma.task.count({
        where: { userId },
      }),
      this.prisma.task.count({
        where: { userId, isDone: false },
      }),
      this.prisma.task.count({
        where: { userId, isDone: true },
      }),
      this.prisma.task.count({
        where: {
          userId,
          isDone: false,
          scheduledAt: { lt: now },
        },
      }),
      this.prisma.task.findMany({
        where: {
          userId,
          scheduledAt: {
            gte: todayStart,
            lt: todayEnd,
          },
        },
        select: TASK_SELECT,
        orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'desc' }],
      }),
      this.prisma.task.findMany({
        where: {
          userId,
          isDone: false,
          scheduledAt: { gte: now },
        },
        select: TASK_SELECT,
        orderBy: { scheduledAt: 'asc' },
        take: UPCOMING_TASKS_LIMIT,
      }),
      this.prisma.note.findMany({
        where: {
          userId,
          isPinned: true,
        },
        select: NOTE_SELECT,
        orderBy: { updatedAt: 'desc' },
        take: PINNED_NOTES_LIMIT,
      }),
    ]);

    const totalToday = todayTasks.length;
    const completedToday = todayTasks.filter((task) => task.isDone).length;
    const completionPercentage =
      totalToday === 0 ? 0 : Math.round((completedToday / totalToday) * 100);

    return {
      data: {
        statistics: {
          totalTasks,
          pendingTasks,
          completedTasks,
          overdueTasks,
        },
        todayTasks,
        upcomingTasks,
        pinnedNotes,
        dailyProgress: {
          completedToday,
          totalToday,
          completionPercentage,
        },
      },
    };
  }

  async getAnalytics(userId: string, range: AnalyticsRange = '7d') {
    const safeRange: AnalyticsRange = range in RANGE_DAYS ? range : '7d';
    const totalDays = RANGE_DAYS[safeRange];
    const now = new Date();
    const todayDateStr = getLocalDateString(now, DASHBOARD_TIMEZONE);
    const startDateStr = shiftDateString(todayDateStr, -(totalDays - 1));

    const { start: rangeStart } = getUtcRangeForLocalDate(
      startDateStr,
      DASHBOARD_TIMEZONE,
    );
    const { end: rangeEnd } = getUtcRangeForLocalDate(
      todayDateStr,
      DASHBOARD_TIMEZONE,
    );

    const [
      createdTasks,
      completedTasksInRange,
      completedCount,
      overdueCount,
      pendingCount,
    ] = await Promise.all([
      this.prisma.task.findMany({
        where: {
          userId,
          createdAt: {
            gte: rangeStart,
            lt: rangeEnd,
          },
        },
        select: { createdAt: true },
      }),
      this.prisma.task.findMany({
        where: {
          userId,
          isDone: true,
          updatedAt: {
            gte: rangeStart,
            lt: rangeEnd,
          },
        },
        select: { updatedAt: true },
      }),
      this.prisma.task.count({
        where: {
          userId,
          isDone: true,
        },
      }),
      this.prisma.task.count({
        where: {
          userId,
          isDone: false,
          scheduledAt: { lt: now },
        },
      }),
      this.prisma.task.count({
        where: {
          userId,
          isDone: false,
          scheduledAt: { gte: now },
        },
      }),
    ]);

    const createdByDate = new Map<string, number>();
    const completedByDate = new Map<string, number>();

    for (const task of createdTasks) {
      const dateKey = getLocalDateString(task.createdAt, DASHBOARD_TIMEZONE);
      createdByDate.set(dateKey, (createdByDate.get(dateKey) ?? 0) + 1);
    }

    for (const task of completedTasksInRange) {
      const dateKey = getLocalDateString(task.updatedAt, DASHBOARD_TIMEZONE);
      completedByDate.set(dateKey, (completedByDate.get(dateKey) ?? 0) + 1);
    }

    const activity = Array.from({ length: totalDays }, (_, index) => {
      const date = shiftDateString(startDateStr, index);
      return {
        date,
        created: createdByDate.get(date) ?? 0,
        completed: completedByDate.get(date) ?? 0,
      };
    });

    const totalTasks = completedCount + pendingCount + overdueCount;

    return {
      data: {
        range: safeRange,
        timezone: DASHBOARD_TIMEZONE,
        activity,
        statusDistribution: {
          completed: completedCount,
          pending: pendingCount,
          overdue: overdueCount,
        },
        totalTasks,
      },
    };
  }
}
