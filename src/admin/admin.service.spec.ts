import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { AdminService } from './admin.service.js';

const fixedNow = new Date('2026-12-25T05:00:00.000Z'); // 2026-12-25 12:00 +07
const TODAY_START = new Date('2026-12-24T17:00:00.000Z');
const TODAY_END = new Date('2026-12-25T17:00:00.000Z');
const LAST_7D_START = new Date('2026-12-18T17:00:00.000Z');
const LAST_30D_START = new Date('2026-11-25T17:00:00.000Z');

type UserRow = {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: Date;
  lastActiveAt: Date | null;
};

const sampleUsers: UserRow[] = [
  {
    id: 'u1',
    name: 'Alice',
    email: 'alice@example.com',
    role: 'ADMIN',
    createdAt: new Date('2026-12-24T18:00:00.000Z'), // 2026-12-25 local
    lastActiveAt: new Date('2026-12-25T04:00:00.000Z'), // 2026-12-25 local
  },
  {
    id: 'u2',
    name: 'Bob',
    email: 'bob@example.com',
    role: 'USER',
    createdAt: new Date('2026-12-20T02:00:00.000Z'), // 2026-12-20 local
    lastActiveAt: null,
  },
];

describe('AdminService', () => {
  let prisma: {
    user: {
      count: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    task: {
      count: ReturnType<typeof vi.fn>;
      groupBy: ReturnType<typeof vi.fn>;
    };
    $queryRaw: ReturnType<typeof vi.fn>;
  };
  let service: AdminService;

  beforeEach(() => {
    prisma = {
      user: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn(),
      },
      task: {
        count: vi.fn().mockResolvedValue(0),
        groupBy: vi.fn().mockResolvedValue([]),
      },
      $queryRaw: vi.fn().mockResolvedValue([]),
    };
    service = new AdminService(prisma as unknown as PrismaService);
  });

  describe('getOverview', () => {
    it('computes all 6 KPIs using Asia/Phnom_Penh day boundaries', async () => {
      prisma.user.count
        .mockResolvedValueOnce(3)  // dailyActiveUsers
        .mockResolvedValueOnce(2)  // weeklyActiveUsers
        .mockResolvedValueOnce(5)  // monthlyActiveUsers
        .mockResolvedValueOnce(12) // totalUsers
        .mockResolvedValueOnce(1); // newUsersToday
      prisma.task.count.mockResolvedValueOnce(40);

      const result = await service.getOverview(fixedNow);

      expect(result.data.timezone).toBe('Asia/Phnom_Penh');
      expect(result.data.kpis).toEqual({
        totalUsers: 12,
        activeUsersToday: 3,
        newUsersToday: 1,
        activeUsersLast7Days: 2,
        activeUsersLast30Days: 5,
        totalTasks: 40,
      });

      const calls = prisma.user.count.mock.calls.map((c) => c[0]);
      expect(calls[0]).toEqual({ where: { lastActiveAt: { gte: TODAY_START, lt: TODAY_END } } });
      expect(calls[1]).toEqual({ where: { lastActiveAt: { gte: LAST_7D_START, lt: TODAY_END } } });
      expect(calls[2]).toEqual({ where: { lastActiveAt: { gte: LAST_30D_START, lt: TODAY_END } } });
      expect(prisma.user.count.mock.calls[3]).toEqual([]); // totalUsers
      expect(calls[4]).toEqual({ where: { createdAt: { gte: TODAY_START, lt: TODAY_END } } });
      expect(prisma.task.count.mock.calls[0]).toEqual([]);
    });
  });

  describe('getUserGrowth', () => {
    it('returns a continuous 7-day registration series from SQL aggregates', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([
        { bucket: '2026-12-20', count: 2 },
        { bucket: '2026-12-25', count: 3 },
      ]);

      const result = await service.getUserGrowth('7d', fixedNow);

      expect(result.data.range).toBe('7d');
      expect(result.data.startDate).toBe('2026-12-19');
      expect(result.data.endDate).toBe('2026-12-25');
      expect(result.data.totalNewUsers).toBe(5);
      expect(result.data.series).toHaveLength(7);
      expect(result.data.series).toEqual([
        { date: '2026-12-19', newUsers: 0 },
        { date: '2026-12-20', newUsers: 2 },
        { date: '2026-12-21', newUsers: 0 },
        { date: '2026-12-22', newUsers: 0 },
        { date: '2026-12-23', newUsers: 0 },
        { date: '2026-12-24', newUsers: 0 },
        { date: '2026-12-25', newUsers: 3 },
      ]);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('supports 30d and 90d zero-filled ranges', async () => {
      const res30 = await service.getUserGrowth('30d', fixedNow);
      expect(res30.data.series).toHaveLength(30);
      expect(res30.data.series[0].date).toBe('2026-11-26');

      const res90 = await service.getUserGrowth('90d', fixedNow);
      expect(res90.data.series).toHaveLength(90);
      expect(res90.data.series[89].date).toBe('2026-12-25');
    });
  });

  describe('getUserActivity', () => {
    it('returns zero-filled daily, weekly and monthly active-user series plus summary', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ bucket: '2026-12-24', count: 2 }]) // daily
        .mockResolvedValueOnce([{ bucket: '2026-12-21', count: 4 }]) // weekly (Mon)
        .mockResolvedValueOnce([{ bucket: '2026-12', count: 6 }]);  // monthly
      prisma.user.count
        .mockResolvedValueOnce(2) // DAU
        .mockResolvedValueOnce(4) // WAU
        .mockResolvedValueOnce(6); // MAU

      const result = await service.getUserActivity('7d', fixedNow);

      expect(result.data.summary).toEqual({
        dailyActiveUsers: 2,
        weeklyActiveUsers: 4,
        monthlyActiveUsers: 6,
      });
      expect(result.data.daily).toHaveLength(7);
      expect(result.data.daily.find((p) => p.date === '2026-12-24')).toEqual({
        date: '2026-12-24',
        activeUsers: 2,
      });
      expect(result.data.weekly).toEqual([
        { weekStart: '2026-12-14', activeUsers: 0 },
        { weekStart: '2026-12-21', activeUsers: 4 },
      ]);
      expect(result.data.monthly).toEqual([
        { month: '2026-12', activeUsers: 6 },
      ]);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    });
  });

  describe('getEngagement', () => {
    it('merges tasks created, tasks completed and notes created into a daily series', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ bucket: '2026-12-24', count: 5 }]) // tasks created
        .mockResolvedValueOnce([{ bucket: '2026-12-25', count: 3 }]) // tasks completed
        .mockResolvedValueOnce([{ bucket: '2026-12-24', count: 1 }]); // notes created

      const result = await service.getEngagement('7d', fixedNow);

      expect(result.data.series).toHaveLength(7);
      expect(result.data.series.find((p) => p.date === '2026-12-24')).toEqual({
        date: '2026-12-24',
        tasksCreated: 5,
        tasksCompleted: 0,
        notesCreated: 1,
      });
      expect(result.data.series.find((p) => p.date === '2026-12-25')).toEqual({
        date: '2026-12-25',
        tasksCreated: 0,
        tasksCompleted: 3,
        notesCreated: 0,
      });
      expect(result.data.totals).toEqual({
        tasksCreated: 5,
        tasksCompleted: 3,
        notesCreated: 1,
      });
    });
  });

  describe('getUsers', () => {
    it('returns paginated users with task counts, status and no sensitive fields', async () => {
      prisma.user.count.mockResolvedValueOnce(2);
      prisma.user.findMany.mockResolvedValueOnce(sampleUsers);
      prisma.task.groupBy.mockResolvedValueOnce([
        { userId: 'u1', _count: { _all: 4 } },
      ]);

      const result = await service.getUsers(
        { page: 1, limit: 10, sortBy: 'createdAt', sortOrder: 'desc', activity: 'all' },
        fixedNow,
      );

      expect(result.data.pagination).toEqual({ page: 1, limit: 10, total: 2, totalPages: 1 });
      expect(result.data.users).toEqual([
        { ...sampleUsers[0], totalTasks: 4, status: 'ACTIVE' },
        { ...sampleUsers[1], totalTasks: 0, status: 'INACTIVE' },
      ]);
      expect(result.data.users[0]).not.toHaveProperty('passwordHash');
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            createdAt: true,
            lastActiveAt: true,
          },
          orderBy: { createdAt: 'desc' },
          skip: 0,
          take: 10,
        }),
      );
      expect(prisma.task.groupBy).toHaveBeenCalledWith({
        by: ['userId'],
        where: { userId: { in: ['u1', 'u2'] } },
        _count: { _all: true },
      });
    });

    it('applies search, activity window and nulls-last sorting for lastActiveAt', async () => {
      await service.getUsers(
        {
          page: 2,
          limit: 5,
          search: 'ali',
          activity: '7d',
          sortBy: 'lastActiveAt',
          sortOrder: 'desc',
        },
        fixedNow,
      );

      expect(prisma.user.count).toHaveBeenCalledWith({
        where: {
          OR: [
            { name: { contains: 'ali', mode: 'insensitive' } },
            { email: { contains: 'ali', mode: 'insensitive' } },
          ],
          lastActiveAt: { gte: LAST_7D_START, lt: TODAY_END },
        },
      });
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { lastActiveAt: { sort: 'desc', nulls: 'last' } },
          skip: 5,
          take: 5,
        }),
      );
    });

    it('uses a 30-day Phnom Penh window for the 30d activity filter', async () => {
      await service.getUsers({ activity: '30d' }, fixedNow);

      expect(prisma.user.count).toHaveBeenCalledWith({
        where: { lastActiveAt: { gte: LAST_30D_START, lt: TODAY_END } },
      });
    });

    it('skips task aggregation when no users match the page', async () => {
      prisma.user.findMany.mockResolvedValueOnce([]);

      const result = await service.getUsers({}, fixedNow);

      expect(result.data.users).toEqual([]);
      expect(prisma.task.groupBy).not.toHaveBeenCalled();
    });
  });
});
