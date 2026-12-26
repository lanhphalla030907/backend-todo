import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import type { AnalyticsRange } from './dto/admin-range-query.dto.js';
import type { AdminUsersQueryDto } from './dto/admin-users-query.dto.js';
import {
  ADMIN_TIMEZONE,
  buildDailySeries,
  buildMonthlySeries,
  buildWeeklySeries,
  countsFromRows,
  getLocalDateString,
  getRangeBounds,
  shiftDateString,
} from './timezone.js';

type CountRow = { bucket: string; count: number };

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async getOverview(now = new Date()) {
    const bounds = getRangeBounds('30d', now);
    const todayStart = getUtcRangeForLocalDate(bounds.endDateStr, ADMIN_TIMEZONE).start;
    const activeCounts = await this.getActiveUserCounts(now, todayStart, bounds.endUtc);

    const [totalUsers, newUsersToday, totalTasks] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({
        where: { createdAt: { gte: todayStart, lt: bounds.endUtc } },
      }),
      this.prisma.task.count(),
    ]);

    return {
      data: {
        timezone: ADMIN_TIMEZONE,
        generatedAt: now.toISOString(),
        kpis: {
          totalUsers,
          activeUsersToday: activeCounts.dailyActiveUsers,
          newUsersToday,
          activeUsersLast7Days: activeCounts.weeklyActiveUsers,
          activeUsersLast30Days: activeCounts.monthlyActiveUsers,
          totalTasks,
        },
      },
    };
  }

  async getUserGrowth(range: AnalyticsRange = '30d', now = new Date()) {
    const bounds = getRangeBounds(range, now);
    const rows = await this.prisma.$queryRaw<CountRow[]>(Prisma.sql`
      SELECT to_char(("createdAt" AT TIME ZONE ${ADMIN_TIMEZONE})::date, 'YYYY-MM-DD') AS bucket,
             COUNT(*)::int AS count
      FROM "users"
      WHERE "createdAt" >= ${bounds.startUtc} AND "createdAt" < ${bounds.endUtc}
      GROUP BY 1
      ORDER BY 1
    `);

    const series = buildDailySeries(
      bounds.startDateStr,
      bounds.endDateStr,
      countsFromRows(rows as unknown as Array<Record<string, unknown>>, 'bucket'),
      'newUsers',
    );

    return {
      data: {
        range: bounds.range,
        timezone: ADMIN_TIMEZONE,
        startDate: bounds.startDateStr,
        endDate: bounds.endDateStr,
        totalNewUsers: series.reduce((sum, point) => sum + point.newUsers, 0),
        series,
      },
    };
  }

  async getUserActivity(range: AnalyticsRange = '30d', now = new Date()) {
    const bounds = getRangeBounds(range, now);
    const todayStart = getUtcRangeForLocalDate(bounds.endDateStr, ADMIN_TIMEZONE).start;

    const [dailyRows, weeklyRows, monthlyRows, activeCounts] = await Promise.all([
      this.prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT to_char(("lastActiveAt" AT TIME ZONE ${ADMIN_TIMEZONE})::date, 'YYYY-MM-DD') AS bucket,
               COUNT(DISTINCT "id")::int AS count
        FROM "users"
        WHERE "lastActiveAt" >= ${bounds.startUtc} AND "lastActiveAt" < ${bounds.endUtc}
        GROUP BY 1
        ORDER BY 1
      `),
      this.prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT to_char(date_trunc('week', ("lastActiveAt" AT TIME ZONE ${ADMIN_TIMEZONE})), 'YYYY-MM-DD') AS bucket,
               COUNT(DISTINCT "id")::int AS count
        FROM "users"
        WHERE "lastActiveAt" >= ${bounds.startUtc} AND "lastActiveAt" < ${bounds.endUtc}
        GROUP BY 1
        ORDER BY 1
      `),
      this.prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT to_char(date_trunc('month', ("lastActiveAt" AT TIME ZONE ${ADMIN_TIMEZONE})), 'YYYY-MM') AS bucket,
               COUNT(DISTINCT "id")::int AS count
        FROM "users"
        WHERE "lastActiveAt" >= ${bounds.startUtc} AND "lastActiveAt" < ${bounds.endUtc}
        GROUP BY 1
        ORDER BY 1
      `),
      this.getActiveUserCounts(now, todayStart, bounds.endUtc),
    ]);

    return {
      data: {
        range: bounds.range,
        timezone: ADMIN_TIMEZONE,
        startDate: bounds.startDateStr,
        endDate: bounds.endDateStr,
        summary: activeCounts,
        daily: buildDailySeries(
          bounds.startDateStr,
          bounds.endDateStr,
          countsFromRows(dailyRows as unknown as Array<Record<string, unknown>>, 'bucket'),
          'activeUsers',
        ),
        weekly: buildWeeklySeries(
          bounds.startDateStr,
          bounds.endDateStr,
          countsFromRows(weeklyRows as unknown as Array<Record<string, unknown>>, 'bucket'),
          'activeUsers',
        ),
        monthly: buildMonthlySeries(
          bounds.startDateStr,
          bounds.endDateStr,
          countsFromRows(monthlyRows as unknown as Array<Record<string, unknown>>, 'bucket'),
          'activeUsers',
        ),
      },
    };
  }

  async getEngagement(range: AnalyticsRange = '30d', now = new Date()) {
    const bounds = getRangeBounds(range, now);

    const [createdTaskRows, completedTaskRows, createdNoteRows] = await Promise.all([
      this.prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT to_char(("createdAt" AT TIME ZONE ${ADMIN_TIMEZONE})::date, 'YYYY-MM-DD') AS bucket,
               COUNT(*)::int AS count
        FROM "tasks"
        WHERE "createdAt" >= ${bounds.startUtc} AND "createdAt" < ${bounds.endUtc}
        GROUP BY 1
        ORDER BY 1
      `),
      // Consistent with user-facing dashboard analytics: completion time is updatedAt.
      this.prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT to_char(("updatedAt" AT TIME ZONE ${ADMIN_TIMEZONE})::date, 'YYYY-MM-DD') AS bucket,
               COUNT(*)::int AS count
        FROM "tasks"
        WHERE "isDone" = true
          AND "updatedAt" >= ${bounds.startUtc} AND "updatedAt" < ${bounds.endUtc}
        GROUP BY 1
        ORDER BY 1
      `),
      this.prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT to_char(("createdAt" AT TIME ZONE ${ADMIN_TIMEZONE})::date, 'YYYY-MM-DD') AS bucket,
               COUNT(*)::int AS count
        FROM "notes"
        WHERE "createdAt" >= ${bounds.startUtc} AND "createdAt" < ${bounds.endUtc}
        GROUP BY 1
        ORDER BY 1
      `),
    ]);

    const tasksCreated = countsFromRows(
      createdTaskRows as unknown as Array<Record<string, unknown>>,
      'bucket',
    );
    const tasksCompleted = countsFromRows(
      completedTaskRows as unknown as Array<Record<string, unknown>>,
      'bucket',
    );
    const notesCreated = countsFromRows(
      createdNoteRows as unknown as Array<Record<string, unknown>>,
      'bucket',
    );

    const dates = buildDailySeries(
      bounds.startDateStr,
      bounds.endDateStr,
      tasksCreated,
      'tasksCreated',
    );

    const series = dates.map(({ date, tasksCreated: created }) => ({
      date,
      tasksCreated: created,
      tasksCompleted: tasksCompleted.get(date) ?? 0,
      notesCreated: notesCreated.get(date) ?? 0,
    }));

    return {
      data: {
        range: bounds.range,
        timezone: ADMIN_TIMEZONE,
        startDate: bounds.startDateStr,
        endDate: bounds.endDateStr,
        totals: {
          tasksCreated: series.reduce((sum, p) => sum + p.tasksCreated, 0),
          tasksCompleted: series.reduce((sum, p) => sum + p.tasksCompleted, 0),
          notesCreated: series.reduce((sum, p) => sum + p.notesCreated, 0),
        },
        series,
      },
    };
  }

  async getUsers(query: AdminUsersQueryDto, now = new Date()) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const sortBy = query.sortBy ?? 'createdAt';
    const sortOrder = query.sortOrder ?? 'desc';
    const activity = query.activity ?? 'all';
    const search = query.search?.trim() || undefined;

    const todayStr = getLocalDateString(now, ADMIN_TIMEZONE);
    const todayEnd = getUtcRangeForLocalDate(todayStr, ADMIN_TIMEZONE).end;
    const activeSince = getUtcRangeForLocalDate(
      shiftDateString(todayStr, -29),
      ADMIN_TIMEZONE,
    ).start;

    const where: Prisma.UserWhereInput = {};

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (activity === '7d' || activity === '30d') {
      const days = activity === '7d' ? 7 : 30;
      const windowStart = getUtcRangeForLocalDate(
        shiftDateString(todayStr, -(days - 1)),
        ADMIN_TIMEZONE,
      ).start;
      where.lastActiveAt = { gte: windowStart, lt: todayEnd };
    }

    const orderBy: Prisma.UserOrderByWithRelationInput =
      sortBy === 'lastActiveAt'
        ? { lastActiveAt: { sort: sortOrder, nulls: 'last' } }
        : { createdAt: sortOrder };

    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          createdAt: true,
          lastActiveAt: true,
        },
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    // Only aggregate tasks for the users on this page (never load all tasks).
    const taskCounts = users.length
      ? await this.prisma.task.groupBy({
          by: ['userId'],
          where: { userId: { in: users.map((user) => user.id) } },
          _count: { _all: true },
        })
      : [];

    const taskCountByUser = new Map(
      taskCounts.map((row) => [row.userId, row._count._all]),
    );

    return {
      data: {
        users: users.map((user) => ({
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          createdAt: user.createdAt,
          lastActiveAt: user.lastActiveAt,
          totalTasks: taskCountByUser.get(user.id) ?? 0,
          status:
            user.lastActiveAt && user.lastActiveAt >= activeSince
              ? 'ACTIVE'
              : 'INACTIVE',
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        filters: { search: search ?? null, sortBy, sortOrder, activity },
        timezone: ADMIN_TIMEZONE,
      },
    };
  }

  private async getActiveUserCounts(
    now: Date,
    todayStart: Date,
    todayEnd: Date,
  ) {
    const todayStr = getLocalDateString(now, ADMIN_TIMEZONE);
    const last7DaysStart = getUtcRangeForLocalDate(
      shiftDateString(todayStr, -6),
      ADMIN_TIMEZONE,
    ).start;
    const last30DaysStart = getUtcRangeForLocalDate(
      shiftDateString(todayStr, -29),
      ADMIN_TIMEZONE,
    ).start;

    const [dailyActiveUsers, weeklyActiveUsers, monthlyActiveUsers] =
      await Promise.all([
        this.prisma.user.count({
          where: { lastActiveAt: { gte: todayStart, lt: todayEnd } },
        }),
        this.prisma.user.count({
          where: { lastActiveAt: { gte: last7DaysStart, lt: todayEnd } },
        }),
        this.prisma.user.count({
          where: { lastActiveAt: { gte: last30DaysStart, lt: todayEnd } },
        }),
      ]);

    return { dailyActiveUsers, weeklyActiveUsers, monthlyActiveUsers };
  }
}
