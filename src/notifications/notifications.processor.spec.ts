import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelegramService } from '../telegram/telegram.service.js';
import {
  NotificationsProcessor,
  formatPhnomPenhDateTime,
} from './notifications.processor.js';
import {
  NotificationJobData,
  buildNotificationJobId,
} from './notifications.types.js';

const baseJob: NotificationJobData = {
  userId: 'user-1',
  taskId: 'task-1',
  notificationType: 'TASK_REMINDER',
  scheduledFor: '2026-12-25T08:30:00.000Z',
};

const baseTask = {
  id: 'task-1',
  title: 'Finish Tomorrow backend',
  description: 'Ship notification worker',
  scheduledAt: new Date('2026-12-25T09:00:00.000Z'),
  isDone: false,
};

describe('NotificationsProcessor', () => {
  let processor: NotificationsProcessor;
  let prisma: {
    notificationLog: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    task: {
      findFirst: ReturnType<typeof vi.fn>;
    };
    notificationSetting: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };
  let telegramService: {
    sendMessage: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    prisma = {
      notificationLog: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'log-1' }),
      },
      task: {
        findFirst: vi.fn().mockResolvedValue(baseTask),
      },
      notificationSetting: {
        findUnique: vi.fn().mockResolvedValue({
          telegramEnabled: true,
          telegramChatId: '123456789',
        }),
      },
    };

    telegramService = {
      sendMessage: vi.fn().mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        {
          provide: PrismaService,
          useValue: prisma,
        },
        {
          provide: TelegramService,
          useValue: telegramService,
        },
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  it('should deliver a Telegram reminder successfully and record a SENT log', async () => {
    const result = await processor.processJob(baseJob, 'job-1');

    expect(result).toEqual({ status: 'sent' });
    expect(prisma.task.findFirst).toHaveBeenCalledWith({
      where: { id: baseJob.taskId, userId: baseJob.userId },
      select: {
        id: true,
        title: true,
        description: true,
        scheduledAt: true,
        isDone: true,
      },
    });
    expect(telegramService.sendMessage).toHaveBeenCalledWith(
      '123456789',
      expect.stringContaining('Finish Tomorrow backend'),
    );
    expect(prisma.notificationLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: baseJob.userId,
          taskId: baseJob.taskId,
          channel: 'TELEGRAM',
          status: 'SENT',
        }),
      }),
    );
  });

  it('should skip completed tasks without sending a notification', async () => {
    prisma.task.findFirst.mockResolvedValue({ ...baseTask, isDone: true });

    const result = await processor.processJob(baseJob, 'job-2');

    expect(result).toEqual({ status: 'skipped_completed' });
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
    expect(prisma.notificationLog.create).not.toHaveBeenCalled();
  });

  it('should skip deleted or unowned tasks without sending a notification', async () => {
    prisma.task.findFirst.mockResolvedValue(null);

    const result = await processor.processJob(baseJob, 'job-3');

    expect(result).toEqual({ status: 'skipped_not_found' });
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
    expect(prisma.notificationLog.create).not.toHaveBeenCalled();
  });

  it('should skip delivery when Telegram notifications are disabled', async () => {
    prisma.notificationSetting.findUnique.mockResolvedValue({
      telegramEnabled: false,
      telegramChatId: '123456789',
    });

    const result = await processor.processJob(baseJob, 'job-4');

    expect(result).toEqual({ status: 'skipped_telegram_disabled' });
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
    expect(prisma.notificationLog.create).not.toHaveBeenCalled();
  });

  it('should skip delivery when Telegram is not linked', async () => {
    prisma.notificationSetting.findUnique.mockResolvedValue({
      telegramEnabled: true,
      telegramChatId: null,
    });

    const result = await processor.processJob(baseJob, 'job-5');

    expect(result).toEqual({ status: 'skipped_telegram_not_linked' });
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
    expect(prisma.notificationLog.create).not.toHaveBeenCalled();
  });

  it('should log FAILED and throw for BullMQ retry when Telegram API fails', async () => {
    telegramService.sendMessage.mockResolvedValue(false);

    await expect(processor.processJob(baseJob, 'job-6')).rejects.toThrow(
      'Telegram notification delivery failed',
    );

    expect(prisma.notificationLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: baseJob.userId,
          taskId: baseJob.taskId,
          channel: 'TELEGRAM',
          status: 'FAILED',
          error: 'Telegram delivery failed',
        }),
      }),
    );
  });

  it('should skip duplicate jobs that were already delivered', async () => {
    prisma.notificationLog.findFirst.mockResolvedValue({ id: 'existing-log' });

    const result = await processor.processJob(baseJob, 'job-7');

    expect(result).toEqual({ status: 'skipped_duplicate' });
    expect(prisma.task.findFirst).not.toHaveBeenCalled();
    expect(telegramService.sendMessage).not.toHaveBeenCalled();
  });

  it('should generate deterministic job IDs for identical task and reminder time', () => {
    const id1 = buildNotificationJobId(baseJob);
    const id2 = buildNotificationJobId({ ...baseJob });
    const idDifferentTime = buildNotificationJobId({
      ...baseJob,
      scheduledFor: '2026-12-25T09:00:00.000Z',
    });

    expect(id1).toBe(id2);
    expect(id1).not.toBe(idDifferentTime);
  });

  it('should format Telegram reminder message in Asia/Phnom_Penh without raw ISO timestamps or Ref label', async () => {
    prisma.task.findFirst.mockResolvedValue({
      id: 'task-1',
      title: 'Learn English 1h',
      description: null,
      scheduledAt: new Date('2026-12-25T15:42:00.000Z'),
      isDone: false,
    });

    await processor.processJob(
      {
        ...baseJob,
        scheduledFor: '2026-12-25T15:41:00.000Z',
      },
      'job-format',
    );

    const expectedMessage = [
      '📚 Tomorrow Reminder',
      '',
      'Learn English 1h',
      '',
      '🕒 Scheduled: Dec 25, 2026 at 10:42 PM',
      '🔔 Reminder: Dec 25, 2026 at 10:41 PM',
      '🌏 Timezone: Phnom Penh (UTC+7)',
    ].join('\n');

    expect(telegramService.sendMessage).toHaveBeenCalledWith(
      '123456789',
      expectedMessage,
    );
    expect(expectedMessage).not.toContain('T15:42:00.000Z');
    expect(expectedMessage).not.toContain('Ref:');
    expect(prisma.notificationLog.findFirst).toHaveBeenCalledWith({
      where: {
        userId: baseJob.userId,
        taskId: baseJob.taskId,
        channel: 'TELEGRAM',
        status: 'SENT',
        OR: [
          { message: { contains: 'Dec 25, 2026 at 10:41 PM' } },
          { message: { contains: '2026-12-25T15:41:00.000Z' } },
        ],
      },
      select: { id: true },
    });
  });

  it('should handle invalid or missing dates safely without throwing', async () => {
    expect(formatPhnomPenhDateTime(null)).toBeNull();
    expect(formatPhnomPenhDateTime(undefined)).toBeNull();
    expect(formatPhnomPenhDateTime('')).toBeNull();
    expect(formatPhnomPenhDateTime('not-a-date')).toBeNull();
    expect(formatPhnomPenhDateTime(new Date('invalid'))).toBeNull();

    prisma.task.findFirst.mockResolvedValue({
      id: 'task-1',
      title: 'Fallback date task',
      description: 'Notes line',
      scheduledAt: new Date('invalid'),
      isDone: false,
    });

    const result = await processor.processJob(
      { ...baseJob, scheduledFor: 'invalid-iso' },
      'job-invalid-date',
    );

    expect(result).toEqual({ status: 'sent' });
    const sentMessage = telegramService.sendMessage.mock.calls[0][1] as string;
    expect(sentMessage).toContain('🕒 Scheduled: Not scheduled');
    expect(sentMessage).toContain('🔔 Reminder: Unavailable');
    expect(sentMessage).not.toContain('Invalid Date');
  });

  it('should convert UTC timestamps crossing midnight accurately to Asia/Phnom_Penh (UTC+7)', () => {
    expect(formatPhnomPenhDateTime('2026-12-25T15:42:00.000Z')).toBe(
      'Dec 25, 2026 at 10:42 PM',
    );
    expect(formatPhnomPenhDateTime('2026-12-25T18:30:00.000Z')).toBe(
      'Dec 26, 2026 at 1:30 AM',
    );
    expect(formatPhnomPenhDateTime(new Date('2026-12-25T09:00:00.000Z'))).toBe(
      'Dec 25, 2026 at 4:00 PM',
    );
  });
});
