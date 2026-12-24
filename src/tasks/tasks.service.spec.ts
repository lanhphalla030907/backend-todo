import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { TasksService, getUtcRangeForLocalDate } from './tasks.service.js';

const mockUserId = 'user-1';
const otherUserId = 'user-2';

const baseTask = {
  id: 'task-1',
  title: 'Finish backend API',
  description: 'Complete task module',
  scheduledAt: new Date('2026-12-25T09:00:00.000Z'),
  alertAt: new Date('2026-12-25T08:30:00.000Z'),
  isDone: false,
  createdAt: new Date('2026-12-24T10:00:00.000Z'),
  updatedAt: new Date('2026-12-24T10:00:00.000Z'),
};

describe('TasksService', () => {
  let service: TasksService;
  let prisma: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    notificationSetting: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    task: {
      create: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      deleteMany: ReturnType<typeof vi.fn>;
    };
  };
  let notificationsService: {
    scheduleTaskReminder: ReturnType<typeof vi.fn>;
    rescheduleTaskReminder: ReturnType<typeof vi.fn>;
    cancelTaskReminder: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: vi.fn(),
      },
      notificationSetting: {
        findUnique: vi.fn().mockResolvedValue({ reminderMinutesBefore: 30 }),
      },
      task: {
        create: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
        deleteMany: vi.fn(),
      },
    };

    notificationsService = {
      scheduleTaskReminder: vi.fn().mockResolvedValue({ jobId: 'job-1' }),
      rescheduleTaskReminder: vi.fn().mockResolvedValue({ jobId: 'job-2' }),
      cancelTaskReminder: vi.fn().mockResolvedValue(1),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TasksService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
        {
          provide: NotificationsService,
          useValue: notificationsService,
        },
      ],
    }).compile();

    service = module.get<TasksService>(TasksService);
  });

  describe('create', () => {
    it('should create a task successfully', async () => {
      prisma.task.create.mockResolvedValue(baseTask);

      const result = await service.create(mockUserId, {
        title: '  Finish backend API  ',
        description: '  Complete task module  ',
        scheduledAt: '2026-12-25T09:00:00.000Z',
        alertAt: '2026-12-25T08:30:00.000Z',
      });

      expect(prisma.task.create).toHaveBeenCalledWith({
        data: {
          title: 'Finish backend API',
          description: 'Complete task module',
          scheduledAt: new Date('2026-12-25T09:00:00.000Z'),
          alertAt: new Date('2026-12-25T08:30:00.000Z'),
          isDone: false,
          userId: mockUserId,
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
      });
      expect(result).toEqual({
        message: 'Task created successfully',
        data: baseTask,
      });
      expect(notificationsService.scheduleTaskReminder).toHaveBeenCalledWith(
        mockUserId,
        baseTask,
        undefined,
      );
    });

    it('should create a task without optional description and alertAt', async () => {
      const taskWithoutOptionals = {
        ...baseTask,
        description: null,
        alertAt: null,
      };
      prisma.task.create.mockResolvedValue(taskWithoutOptionals);

      const result = await service.create(mockUserId, {
        title: 'Quick task',
        scheduledAt: '2026-12-25T09:00:00.000Z',
      });

      expect(prisma.task.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            description: null,
            alertAt: null,
            userId: mockUserId,
          }),
        }),
      );
      expect(result.data.description).toBeNull();
      expect(result.data.alertAt).toBeNull();
    });

    it('should reject an empty or whitespace-only title', async () => {
      await expect(
        service.create(mockUserId, {
          title: '   ',
          scheduledAt: '2026-12-25T09:00:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.task.create).not.toHaveBeenCalled();
    });

    it('should reject an invalid scheduledAt date', async () => {
      await expect(
        service.create(mockUserId, {
          title: 'Task',
          scheduledAt: 'not-a-date',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.task.create).not.toHaveBeenCalled();
    });

    it('should reject an invalid alertAt date', async () => {
      await expect(
        service.create(mockUserId, {
          title: 'Task',
          scheduledAt: '2026-12-25T09:00:00.000Z',
          alertAt: 'invalid-date',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.task.create).not.toHaveBeenCalled();
    });

    it('should reject alertAt later than scheduledAt', async () => {
      await expect(
        service.create(mockUserId, {
          title: 'Task',
          scheduledAt: '2026-12-25T09:00:00.000Z',
          alertAt: '2026-12-25T09:01:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.task.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('should get only the current user tasks with default pagination', async () => {
      prisma.task.findMany.mockResolvedValue([baseTask]);
      prisma.task.count.mockResolvedValue(1);

      const result = await service.findAll(mockUserId, {});

      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUserId },
          skip: 0,
          take: 10,
        }),
      );
      expect(prisma.task.count).toHaveBeenCalledWith({
        where: { userId: mockUserId },
      });
      expect(result).toEqual({
        data: [baseTask],
        pagination: {
          page: 1,
          limit: 10,
          total: 1,
          totalPages: 1,
        },
      });
    });

    it('should support pagination, status, and search filters', async () => {
      prisma.task.findMany.mockResolvedValue([]);
      prisma.task.count.mockResolvedValue(25);

      const result = await service.findAll(mockUserId, {
        status: 'completed',
        search: 'backend',
        page: 2,
        limit: 10,
      });

      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: mockUserId,
            isDone: true,
            OR: [
              { title: { contains: 'backend', mode: 'insensitive' } },
              { description: { contains: 'backend', mode: 'insensitive' } },
            ],
          },
          skip: 10,
          take: 10,
        }),
      );
      expect(result.pagination).toEqual({
        page: 2,
        limit: 10,
        total: 25,
        totalPages: 3,
      });
    });

    it('should filter by pending status', async () => {
      prisma.task.findMany.mockResolvedValue([baseTask]);
      prisma.task.count.mockResolvedValue(1);

      await service.findAll(mockUserId, { status: 'pending' });

      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: mockUserId,
            isDone: false,
          },
        }),
      );
    });

    it('should filter by date using the user timezone', async () => {
      prisma.user.findUnique.mockResolvedValue({ timezone: 'Asia/Phnom_Penh' });
      prisma.task.findMany.mockResolvedValue([baseTask]);
      prisma.task.count.mockResolvedValue(1);

      await service.findAll(mockUserId, { date: '2026-12-25' });

      const expectedRange = getUtcRangeForLocalDate(
        '2026-12-25',
        'Asia/Phnom_Penh',
      );
      expect(expectedRange.start.toISOString()).toBe(
        '2026-12-24T17:00:00.000Z',
      );
      expect(expectedRange.end.toISOString()).toBe('2026-12-25T17:00:00.000Z');
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: mockUserId,
            scheduledAt: {
              gte: expectedRange.start,
              lt: expectedRange.end,
            },
          },
        }),
      );
    });

    it('should fall back to Asia/Phnom_Penh when user timezone is missing', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.task.findMany.mockResolvedValue([]);
      prisma.task.count.mockResolvedValue(0);

      const result = await service.findAll(mockUserId, { date: '2026-12-25' });

      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: mockUserId,
            scheduledAt: {
              gte: new Date('2026-12-24T17:00:00.000Z'),
              lt: new Date('2026-12-25T17:00:00.000Z'),
            },
          },
        }),
      );
      expect(result.pagination.totalPages).toBe(0);
    });
  });

  describe('findOne', () => {
    it('should return a task owned by the current user', async () => {
      prisma.task.findFirst.mockResolvedValue(baseTask);

      const result = await service.findOne(mockUserId, 'task-1');

      expect(prisma.task.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'task-1', userId: mockUserId },
        }),
      );
      expect(result).toEqual({ data: baseTask });
    });

    it('should throw NotFoundException when task does not exist or belongs to another user', async () => {
      prisma.task.findFirst.mockResolvedValue(null);

      await expect(service.findOne(otherUserId, 'task-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('should update only provided fields without overwriting others', async () => {
      const updatedTask = { ...baseTask, title: 'Updated title' };
      prisma.task.findFirst.mockResolvedValue(baseTask);
      prisma.task.update.mockResolvedValue(updatedTask);

      const result = await service.update(mockUserId, 'task-1', {
        title: 'Updated title',
      });

      expect(prisma.task.update).toHaveBeenCalledWith({
        where: { id: 'task-1', userId: mockUserId },
        data: { title: 'Updated title' },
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
      });
      expect(result).toEqual({
        message: 'Task updated successfully',
        data: updatedTask,
      });
    });

    it('should reject update if resulting alertAt is later than scheduledAt', async () => {
      prisma.task.findFirst.mockResolvedValue(baseTask);

      await expect(
        service.update(mockUserId, 'task-1', {
          scheduledAt: '2026-12-25T08:00:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.task.update).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when updating another user task', async () => {
      prisma.task.findFirst.mockResolvedValue(null);

      await expect(
        service.update(otherUserId, 'task-1', { title: 'Hack' }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.task.update).not.toHaveBeenCalled();
    });
  });

  describe('complete / undo', () => {
    it('should mark task as completed', async () => {
      const completedTask = { ...baseTask, isDone: true };
      prisma.task.findFirst.mockResolvedValue({ id: 'task-1' });
      prisma.task.update.mockResolvedValue(completedTask);

      const result = await service.complete(mockUserId, 'task-1');

      expect(prisma.task.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'task-1', userId: mockUserId },
          data: { isDone: true },
        }),
      );
      expect(result).toEqual({
        message: 'Task marked as completed',
        data: completedTask,
      });
      expect(notificationsService.cancelTaskReminder).toHaveBeenCalledWith(
        'task-1',
      );
    });

    it('should mark task as not completed on undo', async () => {
      const pendingTask = { ...baseTask, isDone: false };
      prisma.task.findFirst.mockResolvedValue({ id: 'task-1' });
      prisma.task.update.mockResolvedValue(pendingTask);

      const result = await service.undo(mockUserId, 'task-1');

      expect(prisma.task.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'task-1', userId: mockUserId },
          data: { isDone: false },
        }),
      );
      expect(result).toEqual({
        message: 'Task marked as not completed',
        data: pendingTask,
      });
    });

    it('should throw NotFoundException when completing another user task', async () => {
      prisma.task.findFirst.mockResolvedValue(null);

      await expect(service.complete(otherUserId, 'task-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('remove', () => {
    it('should delete a task owned by the current user', async () => {
      prisma.task.deleteMany.mockResolvedValue({ count: 1 });

      const result = await service.remove(mockUserId, 'task-1');

      expect(prisma.task.deleteMany).toHaveBeenCalledWith({
        where: { id: 'task-1', userId: mockUserId },
      });
      expect(result).toEqual({ message: 'Task deleted successfully' });
      expect(notificationsService.cancelTaskReminder).toHaveBeenCalledWith(
        'task-1',
      );
    });

    it('should throw NotFoundException when deleting a missing or other user task', async () => {
      prisma.task.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.remove(otherUserId, 'task-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
