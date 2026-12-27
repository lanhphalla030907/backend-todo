import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FocusSessionMode,
  FocusSessionStatus,
  FocusSessionType,
} from '../generated/prisma/enums.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { StartFocusSessionDto } from './dto/start-focus-session.dto.js';
import {
  FocusService,
  calculateElapsedSeconds,
} from './focus.service.js';

const USER_ID = 'user-1';
// 2026-12-27 10:00:00 Asia/Phnom_Penh = 2026-12-27T03:00:00.000Z
const START_TIME = new Date('2026-12-27T03:00:00.000Z');
const END_TIME = new Date('2026-12-27T03:25:00.000Z'); // +1500s (25m)

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    taskId: null,
    task: null,
    type: FocusSessionType.FOCUS,
    status: FocusSessionStatus.IN_PROGRESS,
    mode: FocusSessionMode.POMODORO,
    plannedDurationSeconds: 1500,
    actualDurationSeconds: null,
    startedAt: START_TIME,
    endedAt: null,
    interruptedAt: null,
    createdAt: START_TIME,
    updatedAt: START_TIME,
    ...overrides,
  };
}

function createPrismaMock() {
  const tx = {
    focusSession: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    focusNotificationLog: {
      create: vi.fn().mockResolvedValue({ id: 'outbox-1' }),
    },
  };

  return {
    focusSession: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      aggregate: vi.fn(),
    },
    focusDailyGoal: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    task: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
    __tx: tx,
  };
}

describe('FocusService', () => {
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: FocusService;

  beforeEach(() => {
    prisma = createPrismaMock();
    service = new FocusService(prisma as unknown as PrismaService);
  });

  describe('startSession', () => {
    it('starts a Pomodoro session and derives userId from auth', async () => {
      const created = makeSession();
      prisma.focusSession.create.mockResolvedValue(created);

      const res = await service.startSession(
        USER_ID,
        {
          type: FocusSessionType.FOCUS,
          mode: FocusSessionMode.POMODORO,
          plannedDurationSeconds: 1500,
        },
        START_TIME,
      );

      expect(prisma.focusSession.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: USER_ID,
            type: FocusSessionType.FOCUS,
            mode: FocusSessionMode.POMODORO,
            status: FocusSessionStatus.IN_PROGRESS,
            plannedDurationSeconds: 1500,
            startedAt: START_TIME,
          }),
        }),
      );
      expect(res.data).toEqual(created);
    });

    it('starts a custom session linked to a verified owned task', async () => {
      prisma.task.findFirst.mockResolvedValue({ id: 'task-1' });
      prisma.focusSession.create.mockResolvedValue(
        makeSession({
          mode: FocusSessionMode.CUSTOM,
          plannedDurationSeconds: 3600,
          taskId: 'task-1',
        }),
      );

      await service.startSession(
        USER_ID,
        {
          type: FocusSessionType.FOCUS,
          mode: FocusSessionMode.CUSTOM,
          plannedDurationSeconds: 3600,
          taskId: 'task-1',
        },
        START_TIME,
      );

      expect(prisma.task.findFirst).toHaveBeenCalledWith({
        where: { id: 'task-1', userId: USER_ID },
        select: { id: true },
      });
    });

    it('rejects linking a task belonging to another user', async () => {
      prisma.task.findFirst.mockResolvedValue(null);

      await expect(
        service.startSession(USER_ID, {
          plannedDurationSeconds: 1500,
          taskId: 'other-users-task',
        }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.focusSession.create).not.toHaveBeenCalled();
    });

    it('returns 409 ConflictException when an active session already exists (P2002)', async () => {
      prisma.focusSession.create.mockRejectedValue(
        Object.assign(new Error('Unique violation'), { code: 'P2002' }),
      );

      await expect(
        service.startSession(USER_ID, { plannedDurationSeconds: 1500 }),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects invalid duration, type, mode, or spoofed userId via ValidationPipe', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      await expect(
        service.startSession(USER_ID, { plannedDurationSeconds: 10 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { plannedDurationSeconds: 1500, userId: 'spoofed' },
          { type: 'body', metatype: StartFocusSessionDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { type: 'NAP', plannedDurationSeconds: 1500 },
          { type: 'body', metatype: StartFocusSessionDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('completeSession & interruptSession', () => {
    it('calculates actualDurationSeconds from server timestamps', () => {
      expect(calculateElapsedSeconds(START_TIME, END_TIME)).toBe(1500);
      expect(calculateElapsedSeconds(END_TIME, START_TIME)).toBe(0);
    });

    it('completes an IN_PROGRESS session atomically', async () => {
      prisma.__tx.focusSession.findFirst
        .mockResolvedValueOnce({
          id: 'session-1',
          status: FocusSessionStatus.IN_PROGRESS,
          startedAt: START_TIME,
        })
        .mockResolvedValueOnce(
          makeSession({
            status: FocusSessionStatus.COMPLETED,
            actualDurationSeconds: 1500,
            endedAt: END_TIME,
          }),
        );
      prisma.__tx.focusSession.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.completeSession(USER_ID, 'session-1', END_TIME);

      expect(prisma.__tx.focusSession.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'session-1',
          userId: USER_ID,
          status: FocusSessionStatus.IN_PROGRESS,
        },
        data: {
          status: FocusSessionStatus.COMPLETED,
          actualDurationSeconds: 1500,
          endedAt: END_TIME,
        },
      });
      expect(res.data?.status).toBe(FocusSessionStatus.COMPLETED);
      expect(res.data?.actualDurationSeconds).toBe(1500);
      expect(prisma.__tx.focusNotificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            sessionId: 'session-1',
            userId: USER_ID,
            status: 'FAILED',
            error: 'PENDING_ENQUEUE',
          },
        }),
      );
    });

    it('interrupts an IN_PROGRESS session and sets interruptedAt + endedAt', async () => {
      const interruptTime = new Date('2026-12-27T03:10:00.000Z'); // +600s
      prisma.__tx.focusSession.findFirst
        .mockResolvedValueOnce({
          id: 'session-1',
          status: FocusSessionStatus.IN_PROGRESS,
          startedAt: START_TIME,
        })
        .mockResolvedValueOnce(
          makeSession({
            status: FocusSessionStatus.INTERRUPTED,
            actualDurationSeconds: 600,
            endedAt: interruptTime,
            interruptedAt: interruptTime,
          }),
        );
      prisma.__tx.focusSession.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.interruptSession(
        USER_ID,
        'session-1',
        interruptTime,
      );

      expect(prisma.__tx.focusSession.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'session-1',
          userId: USER_ID,
          status: FocusSessionStatus.IN_PROGRESS,
        },
        data: {
          status: FocusSessionStatus.INTERRUPTED,
          actualDurationSeconds: 600,
          endedAt: interruptTime,
          interruptedAt: interruptTime,
        },
      });
      expect(res.data?.actualDurationSeconds).toBe(600);
      expect(prisma.__tx.focusNotificationLog.create).not.toHaveBeenCalled();
    });

    it('rejects completing or interrupting already finalized or foreign sessions', async () => {
      prisma.__tx.focusSession.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.completeSession(USER_ID, 'foreign', END_TIME),
      ).rejects.toThrow(NotFoundException);

      prisma.__tx.focusSession.findFirst.mockResolvedValueOnce({
        id: 'session-1',
        status: FocusSessionStatus.COMPLETED,
        startedAt: START_TIME,
      });
      await expect(
        service.completeSession(USER_ID, 'session-1', END_TIME),
      ).rejects.toThrow(ConflictException);

      prisma.__tx.focusSession.findFirst.mockResolvedValueOnce({
        id: 'session-1',
        status: FocusSessionStatus.INTERRUPTED,
        startedAt: START_TIME,
      });
      await expect(
        service.interruptSession(USER_ID, 'session-1', END_TIME),
      ).rejects.toThrow(ConflictException);
    });

    it('throws 409 on concurrent updateMany race (count === 0)', async () => {
      prisma.__tx.focusSession.findFirst.mockResolvedValueOnce({
        id: 'session-1',
        status: FocusSessionStatus.IN_PROGRESS,
        startedAt: START_TIME,
      });
      prisma.__tx.focusSession.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.completeSession(USER_ID, 'session-1', END_TIME),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('daily goal', () => {
    it('returns default 120m goal when none exists', async () => {
      prisma.focusDailyGoal.findUnique.mockResolvedValue(null);

      const res = await service.getGoal(USER_ID);
      expect(res.data).toEqual({
        id: null,
        targetMinutes: 120,
        enabled: true,
        createdAt: null,
        updatedAt: null,
      });
    });

    it('upserts goal scoped to userId and validates targetMinutes', async () => {
      prisma.focusDailyGoal.upsert.mockResolvedValue({
        id: 'goal-1',
        targetMinutes: 90,
        enabled: true,
        createdAt: START_TIME,
        updatedAt: START_TIME,
      });

      const res = await service.updateGoal(USER_ID, {
        targetMinutes: 90,
        enabled: true,
      });

      expect(prisma.focusDailyGoal.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: USER_ID },
        }),
      );
      expect(res.data.targetMinutes).toBe(90);

      await expect(
        service.updateGoal(USER_ID, { targetMinutes: 5 }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('statistics', () => {
    it('computes daily/weekly stats using actualDurationSeconds and Asia/Phnom_Penh boundaries', async () => {
      // 2026-12-31T18:00:00Z = 2027-01-01 01:00:00 Asia/Phnom_Penh
      const boundaryNow = new Date('2026-12-31T18:00:00.000Z');
      prisma.focusSession.findMany.mockResolvedValue([
        {
          status: FocusSessionStatus.COMPLETED,
          actualDurationSeconds: 1800, // 30m today
          startedAt: new Date('2026-12-31T17:30:00.000Z'), // 2027-01-01 00:30 local
          taskId: 't-1',
          task: { id: 't-1', title: 'Write docs' },
        },
        {
          status: FocusSessionStatus.INTERRUPTED,
          actualDurationSeconds: 600, // 10m previous day
          startedAt: new Date('2026-12-31T10:00:00.000Z'), // 2026-12-31 17:00 local
          taskId: 't-1',
          task: { id: 't-1', title: 'Write docs' },
        },
      ]);
      prisma.focusDailyGoal.findUnique.mockResolvedValue({
        targetMinutes: 60,
        enabled: true,
      });

      const res = await service.getStats(
        USER_ID,
        { range: 'weekly' },
        boundaryNow,
      );

      expect(res.data.date).toBe('2027-01-01');
      expect(res.data.completedFocusSessions).toBe(1);
      expect(res.data.interruptedFocusSessions).toBe(1);
      // Only COMPLETED FOCUS sessions count toward focus minutes (30m)
      expect(res.data.totalFocusMinutes).toBe(30);
      expect(res.data.todayFocusMinutes).toBe(30);
      expect(res.data.averageSessionSeconds).toBe(1800);
      expect(res.data.completionRate).toBe(50);
      expect(res.data.mostProductiveDay).toEqual({
        date: '2027-01-01',
        focusMinutes: 30,
      });
      expect(res.data.mostFocusedTask).toEqual({
        taskId: 't-1',
        title: 'Write docs',
        focusMinutes: 30,
        sessions: 1,
      });
      expect(res.data.dailyGoal).toEqual({
        targetMinutes: 60,
        enabled: true,
        completedMinutes: 30,
        remainingMinutes: 30,
        goalAchieved: false,
        progressPercentage: 50,
      });
      expect(res.data.byTask).toEqual([
        { taskId: 't-1', title: 'Write docs', focusMinutes: 30, sessions: 1 },
      ]);
    });

    it('returns per-task completed FOCUS stats and blocks foreign task access', async () => {
      prisma.task.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.getTaskStats(USER_ID, 'foreign-task'),
      ).rejects.toThrow(NotFoundException);

      prisma.task.findFirst.mockResolvedValueOnce({ id: 't-1' });
      prisma.focusSession.aggregate.mockResolvedValueOnce({
        _count: { _all: 2 },
        _sum: { actualDurationSeconds: 3000 },
        _max: { endedAt: END_TIME, startedAt: START_TIME },
      });
      prisma.focusSession.findMany.mockResolvedValueOnce([
        {
          id: 's-1',
          mode: FocusSessionMode.POMODORO,
          plannedDurationSeconds: 1500,
          actualDurationSeconds: 1500,
          startedAt: START_TIME,
          endedAt: END_TIME,
        },
      ]);

      const res = await service.getTaskStats(USER_ID, 't-1');
      expect(prisma.focusSession.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: USER_ID,
            taskId: 't-1',
            type: FocusSessionType.FOCUS,
            status: FocusSessionStatus.COMPLETED,
          },
        }),
      );
      expect(res.data).toEqual({
        taskId: 't-1',
        totalSessions: 2,
        totalFocusSeconds: 3000,
        totalFocusMinutes: 50,
        averageSessionSeconds: 1500,
        lastSessionAt: END_TIME,
        recentSessions: [
          {
            id: 's-1',
            mode: FocusSessionMode.POMODORO,
            plannedDurationSeconds: 1500,
            actualDurationSeconds: 1500,
            startedAt: START_TIME,
            endedAt: END_TIME,
          },
        ],
      });
    });

    it('returns zeros when a task has no completed focus sessions', async () => {
      prisma.task.findFirst.mockResolvedValueOnce({ id: 't-empty' });
      prisma.focusSession.aggregate.mockResolvedValueOnce({
        _count: { _all: 0 },
        _sum: { actualDurationSeconds: null },
        _max: { endedAt: null, startedAt: null },
      });
      prisma.focusSession.findMany.mockResolvedValueOnce([]);

      const res = await service.getTaskStats(USER_ID, 't-empty');
      expect(res.data).toEqual({
        taskId: 't-empty',
        totalSessions: 0,
        totalFocusSeconds: 0,
        totalFocusMinutes: 0,
        averageSessionSeconds: 0,
        lastSessionAt: null,
        recentSessions: [],
      });
    });
  });
});
