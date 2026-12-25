import { Test, TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { DashboardService } from './dashboard.service.js';

const mockUserId = 'user-1';
const fixedNow = new Date('2026-12-25T05:00:00.000Z'); // 2026-12-25 12:00:00 in Asia/Phnom_Penh

const mockTodayTasks = [
  {
    id: 'task-1',
    title: 'Morning standup',
    description: 'Team sync',
    scheduledAt: new Date('2026-12-25T02:00:00.000Z'),
    alertAt: null,
    isDone: true,
    createdAt: new Date('2026-12-24T10:00:00.000Z'),
    updatedAt: new Date('2026-12-25T02:10:00.000Z'),
  },
  {
    id: 'task-2',
    title: 'Build dashboard',
    description: 'Finish endpoint',
    scheduledAt: new Date('2026-12-25T08:00:00.000Z'),
    alertAt: new Date('2026-12-25T07:45:00.000Z'),
    isDone: false,
    createdAt: new Date('2026-12-24T11:00:00.000Z'),
    updatedAt: new Date('2026-12-24T11:00:00.000Z'),
  },
  {
    id: 'task-3',
    title: 'Write tests',
    description: null,
    scheduledAt: new Date('2026-12-25T10:00:00.000Z'),
    alertAt: null,
    isDone: false,
    createdAt: new Date('2026-12-24T12:00:00.000Z'),
    updatedAt: new Date('2026-12-24T12:00:00.000Z'),
  },
];

const mockUpcomingTasks = [
  mockTodayTasks[1],
  mockTodayTasks[2],
  {
    id: 'task-4',
    title: 'Deploy backend',
    description: 'Production release',
    scheduledAt: new Date('2026-12-26T04:00:00.000Z'),
    alertAt: null,
    isDone: false,
    createdAt: new Date('2026-12-24T13:00:00.000Z'),
    updatedAt: new Date('2026-12-24T13:00:00.000Z'),
  },
];

const mockPinnedNotes = [
  {
    id: 'note-1',
    title: 'Release Checklist',
    content: 'Verify migrations',
    isPinned: true,
    createdAt: new Date('2026-12-24T08:00:00.000Z'),
    updatedAt: new Date('2026-12-25T04:00:00.000Z'),
  },
];

describe('DashboardService', () => {
  let service: DashboardService;
  let prisma: {
    task: {
      count: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    note: {
      findMany: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    prisma = {
      task: {
        count: vi.fn(),
        findMany: vi.fn(),
      },
      note: {
        findMany: vi.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DashboardService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<DashboardService>(DashboardService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should return complete dashboard data with statistics, today tasks, upcoming tasks, pinned notes, and daily progress', async () => {
    prisma.task.count
      .mockResolvedValueOnce(10) // totalTasks
      .mockResolvedValueOnce(6) // pendingTasks
      .mockResolvedValueOnce(4) // completedTasks
      .mockResolvedValueOnce(2); // overdueTasks

    prisma.task.findMany
      .mockResolvedValueOnce(mockTodayTasks)
      .mockResolvedValueOnce(mockUpcomingTasks);

    prisma.note.findMany.mockResolvedValue(mockPinnedNotes);

    const result = await service.getDashboard(mockUserId);

    expect(result).toEqual({
      data: {
        statistics: {
          totalTasks: 10,
          pendingTasks: 6,
          completedTasks: 4,
          overdueTasks: 2,
        },
        todayTasks: mockTodayTasks,
        upcomingTasks: mockUpcomingTasks,
        pinnedNotes: mockPinnedNotes,
        dailyProgress: {
          completedToday: 1,
          totalToday: 3,
          completionPercentage: 33,
        },
      },
    });
  });

  it('should query today tasks using Asia/Phnom_Penh day boundaries', async () => {
    prisma.task.count.mockResolvedValue(0);
    prisma.task.findMany.mockResolvedValue([]);
    prisma.note.findMany.mockResolvedValue([]);

    await service.getDashboard(mockUserId);

    // 2026-12-25 in Asia/Phnom_Penh (UTC+7) is [2026-12-24T17:00:00Z, 2026-12-25T17:00:00Z)
    expect(prisma.task.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          userId: mockUserId,
          scheduledAt: {
            gte: new Date('2026-12-24T17:00:00.000Z'),
            lt: new Date('2026-12-25T17:00:00.000Z'),
          },
        },
        orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'desc' }],
      }),
    );
  });

  it('should limit upcoming pending tasks to 5 ordered by scheduledAt ascending', async () => {
    prisma.task.count.mockResolvedValue(0);
    prisma.task.findMany.mockResolvedValue([]);
    prisma.note.findMany.mockResolvedValue([]);

    await service.getDashboard(mockUserId);

    expect(prisma.task.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          userId: mockUserId,
          isDone: false,
          scheduledAt: { gte: fixedNow },
        },
        orderBy: { scheduledAt: 'asc' },
        take: 5,
      }),
    );
  });

  it('should limit pinned notes to 5 ordered by updatedAt descending', async () => {
    prisma.task.count.mockResolvedValue(0);
    prisma.task.findMany.mockResolvedValue([]);
    prisma.note.findMany.mockResolvedValue([]);

    await service.getDashboard(mockUserId);

    expect(prisma.note.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: mockUserId,
          isPinned: true,
        },
        orderBy: { updatedAt: 'desc' },
        take: 5,
      }),
    );
  });

  it('should handle empty dashboard and avoid division by zero in dailyProgress', async () => {
    prisma.task.count.mockResolvedValue(0);
    prisma.task.findMany.mockResolvedValue([]);
    prisma.note.findMany.mockResolvedValue([]);

    const result = await service.getDashboard(mockUserId);

    expect(result).toEqual({
      data: {
        statistics: {
          totalTasks: 0,
          pendingTasks: 0,
          completedTasks: 0,
          overdueTasks: 0,
        },
        todayTasks: [],
        upcomingTasks: [],
        pinnedNotes: [],
        dailyProgress: {
          completedToday: 0,
          totalToday: 0,
          completionPercentage: 0,
        },
      },
    });
  });

  it('should isolate every Prisma query to the authenticated userId', async () => {
    const targetUserId = 'isolated-user-42';
    prisma.task.count.mockResolvedValue(0);
    prisma.task.findMany.mockResolvedValue([]);
    prisma.note.findMany.mockResolvedValue([]);

    await service.getDashboard(targetUserId);

    for (const call of prisma.task.count.mock.calls) {
      expect(call[0].where.userId).toBe(targetUserId);
    }
    for (const call of prisma.task.findMany.mock.calls) {
      expect(call[0].where.userId).toBe(targetUserId);
    }
    for (const call of prisma.note.findMany.mock.calls) {
      expect(call[0].where.userId).toBe(targetUserId);
    }
  });

  describe('getAnalytics', () => {
    it('returns continuous 7-day activity series bucketed in Asia/Phnom_Penh timezone', async () => {
      prisma.task.findMany
        .mockResolvedValueOnce([
          // 2026-12-24 16:59:59Z = 2026-12-24 23:59:59+07 -> 2026-12-24
          { createdAt: new Date('2026-12-24T16:59:59.000Z') },
          // 2026-12-24 17:00:00Z = 2026-12-25 00:00:00+07 -> 2026-12-25
          { createdAt: new Date('2026-12-24T17:00:00.000Z') },
          // 2026-12-25 02:00:00Z = 2026-12-25 09:00:00+07 -> 2026-12-25
          { createdAt: new Date('2026-12-25T02:00:00.000Z') },
        ])
        .mockResolvedValueOnce([
          { updatedAt: new Date('2026-12-25T03:00:00.000Z') },
        ]);

      prisma.task.count
        .mockResolvedValueOnce(4) // completed
        .mockResolvedValueOnce(2) // overdue
        .mockResolvedValueOnce(5); // pending

      const result = await service.getAnalytics(mockUserId, '7d');

      expect(result.data.range).toBe('7d');
      expect(result.data.timezone).toBe('Asia/Phnom_Penh');
      expect(result.data.activity).toHaveLength(7);
      expect(result.data.activity).toEqual([
        { date: '2026-12-19', created: 0, completed: 0 },
        { date: '2026-12-20', created: 0, completed: 0 },
        { date: '2026-12-21', created: 0, completed: 0 },
        { date: '2026-12-22', created: 0, completed: 0 },
        { date: '2026-12-23', created: 0, completed: 0 },
        { date: '2026-12-24', created: 1, completed: 0 },
        { date: '2026-12-25', created: 2, completed: 1 },
      ]);
      expect(result.data.statusDistribution).toEqual({
        completed: 4,
        pending: 5,
        overdue: 2,
      });
      expect(result.data.totalTasks).toBe(11);
    });

    it('supports 30d and 90d ranges with continuous zero-filled dates', async () => {
      prisma.task.findMany.mockResolvedValue([]);
      prisma.task.count.mockResolvedValue(0);

      const res30 = await service.getAnalytics(mockUserId, '30d');
      expect(res30.data.range).toBe('30d');
      expect(res30.data.activity).toHaveLength(30);
      expect(res30.data.activity[0].date).toBe('2026-11-26');
      expect(res30.data.activity[29].date).toBe('2026-12-25');

      const res90 = await service.getAnalytics(mockUserId, '90d');
      expect(res90.data.range).toBe('90d');
      expect(res90.data.activity).toHaveLength(90);
      expect(res90.data.activity[89].date).toBe('2026-12-25');
    });

    it('returns empty zero-filled analytics when user has no tasks', async () => {
      prisma.task.findMany.mockResolvedValue([]);
      prisma.task.count.mockResolvedValue(0);

      const result = await service.getAnalytics(mockUserId, '7d');

      expect(result.data.totalTasks).toBe(0);
      expect(result.data.statusDistribution).toEqual({
        completed: 0,
        pending: 0,
        overdue: 0,
      });
      expect(result.data.activity.every((d) => d.created === 0 && d.completed === 0)).toBe(true);
    });

    it('scopes every analytics Prisma query strictly to the authenticated userId', async () => {
      const targetUserId = 'analytics-user-99';
      prisma.task.findMany.mockResolvedValue([]);
      prisma.task.count.mockResolvedValue(0);

      await service.getAnalytics(targetUserId, '7d');

      for (const call of prisma.task.findMany.mock.calls) {
        expect(call[0].where.userId).toBe(targetUserId);
      }
      for (const call of prisma.task.count.mock.calls) {
        expect(call[0].where.userId).toBe(targetUserId);
      }
    });
  });
});
