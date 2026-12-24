import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import { CalendarMonthDto } from './dto/calendar-month.dto.js';
import { CalendarDayDto } from './dto/calendar-day.dto.js';

const CALENDAR_TIMEZONE = 'Asia/Phnom_Penh';
const MIN_YEAR = 1970;
const MAX_YEAR = 2100;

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

export interface CalendarDaySummary {
  date: string;
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function formatLocalDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  async getMonth(userId: string, query: CalendarMonthDto) {
    const { year, month } = query;

    if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
      throw new BadRequestException(
        `year must be an integer between ${MIN_YEAR} and ${MAX_YEAR}`,
      );
    }

    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new BadRequestException('month must be an integer between 1 and 12');
    }

    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const firstDayStr = `${year}-${padTwo(month)}-01`;
    const lastDayStr = `${year}-${padTwo(month)}-${padTwo(daysInMonth)}`;

    const { start: monthStart } = getUtcRangeForLocalDate(
      firstDayStr,
      CALENDAR_TIMEZONE,
    );
    const { end: monthEnd } = getUtcRangeForLocalDate(
      lastDayStr,
      CALENDAR_TIMEZONE,
    );

    const tasks = await this.prisma.task.findMany({
      where: {
        userId,
        scheduledAt: {
          gte: monthStart,
          lt: monthEnd,
        },
      },
      select: {
        scheduledAt: true,
        isDone: true,
      },
    });

    const dayMap = new Map<string, CalendarDaySummary>();
    const days: CalendarDaySummary[] = [];

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${padTwo(month)}-${padTwo(day)}`;
      const entry: CalendarDaySummary = {
        date: dateStr,
        totalTasks: 0,
        completedTasks: 0,
        pendingTasks: 0,
      };
      dayMap.set(dateStr, entry);
      days.push(entry);
    }

    let totalTasks = 0;
    let completedTasks = 0;
    let pendingTasks = 0;

    for (const task of tasks) {
      const localDate = formatLocalDate(task.scheduledAt, CALENDAR_TIMEZONE);
      const entry = dayMap.get(localDate);
      if (!entry) {
        continue;
      }

      entry.totalTasks += 1;
      totalTasks += 1;

      if (task.isDone) {
        entry.completedTasks += 1;
        completedTasks += 1;
      } else {
        entry.pendingTasks += 1;
        pendingTasks += 1;
      }
    }

    return {
      data: {
        year,
        month,
        statistics: {
          totalTasks,
          completedTasks,
          pendingTasks,
        },
        days,
      },
    };
  }

  async getDay(userId: string, query: CalendarDayDto) {
    const { start, end } = getUtcRangeForLocalDate(
      query.date,
      CALENDAR_TIMEZONE,
    );

    const tasks = await this.prisma.task.findMany({
      where: {
        userId,
        scheduledAt: {
          gte: start,
          lt: end,
        },
      },
      select: TASK_SELECT,
      orderBy: { scheduledAt: 'asc' },
    });

    return {
      data: tasks,
    };
  }
}
