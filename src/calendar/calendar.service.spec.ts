import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { CalendarService } from './calendar.service.js';

const mockUserId = 'user-1';

describe('CalendarService', () => {
  let service: CalendarService;
  let prisma: {
    task: {
      findMany: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(async () => {
    prisma = {
      task: {
        findMany: vi.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CalendarService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<CalendarService>(CalendarService);
  });

  describe('getMonth', () => {
    it('should return monthly calendar data with day summaries and statistics', async () => {
      prisma.task.findMany.mockResolvedValue([
        // 2026-12-25 00:30:00 in Asia/Phnom_Penh (UTC+7)
        { scheduledAt: new Date('2026-12-24T17:30:00.000Z'), isDone: true },
        // 2026-12-25 14:00:00 in Asia/Phnom_Penh
        { scheduledAt: new Date('2026-12-25T07:00:00.000Z'), isDone: false },
        // 2026-12-25 23:59:00 in Asia/Phnom_Penh
        { scheduledAt: new Date('2026-12-25T16:59:00.000Z'), isDone: false },
        // 2026-12-01 00:00:00 in Asia/Phnom_Penh
        { scheduledAt: new Date('2026-11-30T17:00:00.000Z'), isDone: true },
      ]);

      const result = await service.getMonth(mockUserId, {
        year: 2026,
        month: 12,
      });

      expect(prisma.task.findMany).toHaveBeenCalledWith({
        where: {
          userId: mockUserId,
          scheduledAt: {
            gte: new Date('2026-11-30T17:00:00.000Z'),
            lt: new Date('2026-12-31T17:00:00.000Z'),
          },
        },
        select: {
          scheduledAt: true,
          isDone: true,
        },
      });

      expect(result.data.year).toBe(2026);
      expect(result.data.month).toBe(12);
      expect(result.data.statistics).toEqual({
        totalTasks: 4,
        completedTasks: 2,
        pendingTasks: 2,
      });
      expect(result.data.days).toHaveLength(31);
      expect(result.data.days[0]).toEqual({
        date: '2026-12-01',
        totalTasks: 1,
        completedTasks: 1,
        pendingTasks: 0,
      });
      expect(result.data.days[24]).toEqual({
        date: '2026-12-25',
        totalTasks: 3,
        completedTasks: 1,
        pendingTasks: 2,
      });
      expect(result.data.days[1]).toEqual({
        date: '2026-12-02',
        totalTasks: 0,
        completedTasks: 0,
        pendingTasks: 0,
      });
    });

    it('should return correct number of days for 30-day months', async () => {
      prisma.task.findMany.mockResolvedValue([]);

      const result = await service.getMonth(mockUserId, {
        year: 2026,
        month: 4,
      });

      expect(result.data.days).toHaveLength(30);
      expect(result.data.days[0].date).toBe('2026-04-01');
      expect(result.data.days[29].date).toBe('2026-04-30');
    });

    it('should handle leap year February (29 days) and non-leap year February (28 days)', async () => {
      prisma.task.findMany.mockResolvedValue([]);

      const leapYear = await service.getMonth(mockUserId, {
        year: 2024,
        month: 2,
      });
      expect(leapYear.data.days).toHaveLength(29);
      expect(leapYear.data.days[28].date).toBe('2024-02-29');

      const commonYear = await service.getMonth(mockUserId, {
        year: 2026,
        month: 2,
      });
      expect(commonYear.data.days).toHaveLength(28);
      expect(commonYear.data.days[27].date).toBe('2026-02-28');
    });

    it('should return zero statistics and all days empty when user has no tasks', async () => {
      prisma.task.findMany.mockResolvedValue([]);

      const result = await service.getMonth(mockUserId, {
        year: 2026,
        month: 1,
      });

      expect(result.data.statistics).toEqual({
        totalTasks: 0,
        completedTasks: 0,
        pendingTasks: 0,
      });
      expect(result.data.days).toHaveLength(31);
      expect(result.data.days.every((day) => day.totalTasks === 0)).toBe(true);
    });

    it('should reject invalid year and month values', async () => {
      await expect(
        service.getMonth(mockUserId, { year: 1800, month: 12 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.getMonth(mockUserId, { year: 2026, month: 0 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.getMonth(mockUserId, { year: 2026, month: 13 }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.task.findMany).not.toHaveBeenCalled();
    });

    it('should scope monthly query to authenticated userId', async () => {
      prisma.task.findMany.mockResolvedValue([]);

      await service.getMonth('isolated-user', { year: 2026, month: 12 });

      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'isolated-user' }),
        }),
      );
    });
  });

  describe('getDay', () => {
    it('should return tasks for the requested date in Asia/Phnom_Penh sorted by scheduledAt asc', async () => {
      const mockTasks = [
        {
          id: 'task-1',
          title: 'Morning meeting',
          description: 'Standup',
          scheduledAt: new Date('2026-12-25T02:00:00.000Z'),
          alertAt: null,
          isDone: false,
          createdAt: new Date('2026-12-24T10:00:00.000Z'),
          updatedAt: new Date('2026-12-24T10:00:00.000Z'),
        },
      ];
      prisma.task.findMany.mockResolvedValue(mockTasks);

      const result = await service.getDay(mockUserId, { date: '2026-12-25' });

      expect(prisma.task.findMany).toHaveBeenCalledWith({
        where: {
          userId: mockUserId,
          scheduledAt: {
            gte: new Date('2026-12-24T17:00:00.000Z'),
            lt: new Date('2026-12-25T17:00:00.000Z'),
          },
        },
        select: {
          id: true,
          title: true,
          description: true,
          scheduledAt: true,
          alertAt: true,
          isDone: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { scheduledAt: 'asc' },
      });
      expect(result).toEqual({ data: mockTasks });
    });

    it('should reject invalid date formats and non-existent calendar dates', async () => {
      await expect(
        service.getDay(mockUserId, { date: '25-12-2026' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.getDay(mockUserId, { date: '2026-02-30' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.task.findMany).not.toHaveBeenCalled();
    });

    it('should isolate daily query to the authenticated userId', async () => {
      prisma.task.findMany.mockResolvedValue([]);

      await service.getDay('isolated-user', { date: '2026-12-25' });

      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'isolated-user' }),
        }),
      );
    });
  });
});
