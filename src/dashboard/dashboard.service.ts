import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';

const DASHBOARD_TIMEZONE = 'Asia/Phnom_Penh';
const UPCOMING_TASKS_LIMIT = 5;
const PINNED_NOTES_LIMIT = 5;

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
}
