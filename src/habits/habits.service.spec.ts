import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HabitCategory,
  HabitFrequency,
} from '../generated/prisma/enums.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { CreateHabitDto } from './dto/create-habit.dto.js';
import { HabitScheduleService } from './habit-schedule.service.js';
import { HabitStreakService } from './habit-streak.service.js';
import { HabitsService } from './habits.service.js';

const USER_ID = 'user-1';
const FIXED_NOW = new Date('2026-12-27T03:00:00.000Z'); // 2026-12-27 10:00 Asia/Phnom_Penh (Sunday)

function makeHabit(overrides: Record<string, unknown> = {}) {
  return {
    id: 'habit-1',
    title: 'Morning Walk',
    description: 'Walk 30 minutes',
    category: HabitCategory.HEALTH,
    icon: null,
    color: null,
    frequency: HabitFrequency.DAILY,
    scheduledDays: [],
    reminderEnabled: false,
    reminderTime: null,
    startDate: new Date('2026-12-20T00:00:00.000Z'),
    archivedAt: null,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    ...overrides,
  };
}

function createPrismaMock() {
  const tx = {
    habit: {
      findFirst: vi.fn(),
    },
    habitCompletion: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
  };

  return {
    habit: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    habitCompletion: {
      findMany: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
    __tx: tx,
  };
}

describe('HabitsService', () => {
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: HabitsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    const scheduleService = new HabitScheduleService();
    const streakService = new HabitStreakService(scheduleService);
    service = new HabitsService(
      prisma as unknown as PrismaService,
      scheduleService,
      streakService,
    );
  });

  it('creates a habit scoped to authenticated userId and validates schedule', async () => {
    prisma.habit.create.mockResolvedValue(makeHabit());

    const res = await service.create(
      USER_ID,
      {
        title: '  Morning Walk  ',
        category: HabitCategory.HEALTH,
        frequency: HabitFrequency.DAILY,
        scheduledDays: [],
        startDate: '2026-12-20',
      },
      FIXED_NOW,
    );

    expect(prisma.habit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: USER_ID,
          title: 'Morning Walk',
          frequency: HabitFrequency.DAILY,
          scheduledDays: [],
        }),
      }),
    );
    expect(res.data.startDate).toBe('2026-12-20');

    await expect(
      service.create(USER_ID, {
        title: 'Bad Habit',
        frequency: HabitFrequency.DAILY,
        scheduledDays: [1],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects unknown userId field in CreateHabitDto via ValidationPipe', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    await expect(
      pipe.transform(
        { title: 'Walk', userId: 'spoofed' },
        { type: 'body', metatype: CreateHabitDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('checks in atomically inside a transaction and returns updated streaks', async () => {
    const habit = makeHabit();
    prisma.__tx.habit.findFirst.mockResolvedValue(habit);
    prisma.__tx.habitCompletion.create.mockResolvedValue({
      id: 'comp-1',
      habitId: habit.id,
      completedDate: new Date('2026-12-27T00:00:00.000Z'),
      note: 'Great walk',
      createdAt: FIXED_NOW,
    });
    prisma.__tx.habitCompletion.findMany.mockResolvedValue([
      { completedDate: new Date('2026-12-26T00:00:00.000Z') },
      { completedDate: new Date('2026-12-27T00:00:00.000Z') },
    ]);

    const res = await service.checkIn(
      USER_ID,
      habit.id,
      { date: '2026-12-27', note: 'Great walk' },
      FIXED_NOW,
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(res.data.completed).toBe(true);
    expect(res.data.currentStreak).toBe(2);
    expect(res.data.longestStreak).toBe(2);
    expect(res.data.completion.completedDate).toBe('2026-12-27');
  });

  it('returns 409 ConflictException on duplicate or concurrent check-in (P2002)', async () => {
    prisma.__tx.habit.findFirst.mockResolvedValue(makeHabit());
    prisma.__tx.habitCompletion.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint'), { code: 'P2002' }),
    );

    await expect(
      service.checkIn(USER_ID, 'habit-1', { date: '2026-12-27' }, FIXED_NOW),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects check-in on archived habit, future date, or foreign habit', async () => {
    prisma.__tx.habit.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.checkIn(USER_ID, 'foreign', { date: '2026-12-27' }, FIXED_NOW),
    ).rejects.toThrow(NotFoundException);

    prisma.__tx.habit.findFirst.mockResolvedValueOnce(
      makeHabit({ archivedAt: FIXED_NOW }),
    );
    await expect(
      service.checkIn(USER_ID, 'habit-1', { date: '2026-12-27' }, FIXED_NOW),
    ).rejects.toThrow(BadRequestException);

    prisma.__tx.habit.findFirst.mockResolvedValueOnce(makeHabit());
    await expect(
      service.checkIn(USER_ID, 'habit-1', { date: '2026-12-28' }, FIXED_NOW),
    ).rejects.toThrow(BadRequestException);
  });

  it('soft-deletes (archives) a habit on remove without destroying history', async () => {
    prisma.habit.findFirst.mockResolvedValue({
      id: 'habit-1',
      archivedAt: null,
    });
    prisma.habit.update.mockResolvedValue(makeHabit({ archivedAt: FIXED_NOW }));

    const res = await service.remove(USER_ID, 'habit-1', FIXED_NOW);

    expect(prisma.habit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'habit-1', userId: USER_ID },
        data: { archivedAt: FIXED_NOW },
      }),
    );
    expect(res.message).toBe('Habit archived successfully');
  });

  it('batches completions in getToday to avoid N+1 queries', async () => {
    prisma.habit.findMany.mockResolvedValue([
      makeHabit({ id: 'h-1', frequency: HabitFrequency.DAILY }),
      makeHabit({
        id: 'h-2',
        frequency: HabitFrequency.SELECTED_DAYS,
        scheduledDays: [1], // Monday only, excluded on Sunday 2026-12-27
      }),
    ]);
    prisma.habitCompletion.findMany.mockResolvedValue([
      {
        habitId: 'h-1',
        completedDate: new Date('2026-12-27T00:00:00.000Z'),
      },
    ]);

    const res = await service.getToday(
      USER_ID,
      { date: '2026-12-27' },
      FIXED_NOW,
    );

    expect(prisma.habitCompletion.findMany).toHaveBeenCalledTimes(1);
    expect(res.data.summary).toEqual({
      scheduled: 1,
      completed: 1,
      remaining: 0,
    });
    expect(res.data.habits[0]?.completed).toBe(true);
  });
});
