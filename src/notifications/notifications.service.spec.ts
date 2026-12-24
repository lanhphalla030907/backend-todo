import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REMINDER_MINUTES,
  NotificationsService,
  calculateReminderTime,
} from './notifications.service.js';
import { buildNotificationJobId } from './notifications.types.js';

const fixedNow = new Date('2026-12-25T08:00:00.000Z');
const futureScheduled = new Date('2026-12-25T10:00:00.000Z');
const explicitAlert = new Date('2026-12-25T09:15:00.000Z');

describe('NotificationsService scheduling', () => {
  let service: NotificationsService;
  let mockQueue: {
    add: ReturnType<typeof vi.fn>;
    getJobs: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    service = new NotificationsService();
    mockQueue = {
      add: vi.fn().mockResolvedValue({ id: 'mock-job-id' }),
      getJobs: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined),
    };

    // Inject mock queue directly to avoid connecting to Redis in unit tests
    (service as unknown as { queue: typeof mockQueue }).queue = mockQueue;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('calculateReminderTime', () => {
    it('should prioritize explicit alertAt over reminderMinutesBefore', () => {
      const reminder = calculateReminderTime(
        { scheduledAt: futureScheduled, alertAt: explicitAlert, isDone: false },
        45,
      );
      expect(reminder).toEqual(explicitAlert);
    });

    it('should default to 30 minutes before scheduledAt when no setting is provided', () => {
      const reminder = calculateReminderTime({
        scheduledAt: futureScheduled,
        alertAt: null,
        isDone: false,
      });

      expect(DEFAULT_REMINDER_MINUTES).toBe(30);
      expect(reminder).toEqual(new Date('2026-12-25T09:30:00.000Z'));
    });

    it('should respect custom reminderMinutesBefore', () => {
      const reminder = calculateReminderTime(
        { scheduledAt: futureScheduled, alertAt: null, isDone: false },
        15,
      );
      expect(reminder).toEqual(new Date('2026-12-25T09:45:00.000Z'));
    });

    it('should return null for completed tasks', () => {
      const reminder = calculateReminderTime(
        { scheduledAt: futureScheduled, alertAt: explicitAlert, isDone: true },
        30,
      );
      expect(reminder).toBeNull();
    });
  });

  describe('scheduleTaskReminder', () => {
    it('should enqueue a reminder with deterministic jobId and exponential backoff', async () => {
      const result = await service.scheduleTaskReminder(
        'user-1',
        {
          id: 'task-1',
          scheduledAt: futureScheduled,
          alertAt: null,
          isDone: false,
        },
        30,
      );

      const expectedScheduledFor = '2026-12-25T09:30:00.000Z';
      const expectedJobId = buildNotificationJobId({
        userId: 'user-1',
        taskId: 'task-1',
        notificationType: 'TASK_REMINDER',
        scheduledFor: expectedScheduledFor,
      });

      expect(result).toEqual({ jobId: expectedJobId });
      expect(mockQueue.add).toHaveBeenCalledWith(
        'TASK_REMINDER',
        {
          userId: 'user-1',
          taskId: 'task-1',
          notificationType: 'TASK_REMINDER',
          scheduledFor: expectedScheduledFor,
        },
        expect.objectContaining({
          jobId: expectedJobId,
          delay: 90 * 60 * 1000,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
        }),
      );
    });

    it('should not schedule reminders in the past', async () => {
      const pastScheduled = new Date('2026-12-25T08:10:00.000Z'); // -30m = 07:40 (past)
      const result = await service.scheduleTaskReminder(
        'user-1',
        {
          id: 'task-1',
          scheduledAt: pastScheduled,
          alertAt: null,
          isDone: false,
        },
        30,
      );

      expect(result).toBeNull();
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it('should not schedule reminders for completed tasks', async () => {
      const result = await service.scheduleTaskReminder(
        'user-1',
        {
          id: 'task-1',
          scheduledAt: futureScheduled,
          alertAt: explicitAlert,
          isDone: true,
        },
        30,
      );

      expect(result).toBeNull();
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it('should produce the same deterministic jobId when scheduled twice for the same time', async () => {
      const first = await service.scheduleTaskReminder(
        'user-1',
        { id: 'task-1', scheduledAt: futureScheduled, alertAt: null, isDone: false },
        30,
      );
      const second = await service.scheduleTaskReminder(
        'user-1',
        { id: 'task-1', scheduledAt: futureScheduled, alertAt: null, isDone: false },
        30,
      );

      expect(first?.jobId).toBe(second?.jobId);
    });
  });

  describe('cancelTaskReminder and rescheduleTaskReminder', () => {
    it('should remove only pending jobs belonging to the target taskId', async () => {
      const removeTask1 = vi.fn().mockResolvedValue(undefined);
      const removeTask2 = vi.fn().mockResolvedValue(undefined);

      mockQueue.getJobs.mockResolvedValue([
        { data: { taskId: 'task-1' }, remove: removeTask1 },
        { data: { taskId: 'task-2' }, remove: removeTask2 },
      ]);

      const count = await service.cancelTaskReminder('task-1');

      expect(count).toBe(1);
      expect(removeTask1).toHaveBeenCalledTimes(1);
      expect(removeTask2).not.toHaveBeenCalled();
    });

    it('should cancel existing reminder before scheduling the new one', async () => {
      const removeOld = vi.fn().mockResolvedValue(undefined);
      mockQueue.getJobs.mockResolvedValue([
        { data: { taskId: 'task-1' }, remove: removeOld },
      ]);

      const result = await service.rescheduleTaskReminder(
        'user-1',
        {
          id: 'task-1',
          scheduledAt: futureScheduled,
          alertAt: explicitAlert,
          isDone: false,
        },
        30,
      );

      expect(removeOld).toHaveBeenCalledTimes(1);
      expect(mockQueue.add).toHaveBeenCalledTimes(1);
      expect(result?.jobId).toBeDefined();
    });
  });
});
