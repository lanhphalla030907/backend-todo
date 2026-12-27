import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HabitScheduleService } from '../habits/habit-schedule.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { MAX_REFLECTION_FIELD_LENGTH } from './dto/upsert-weekly-reflection.dto.js';
import { WeeklyReviewController } from './weekly-review.controller.js';
import { WeeklyReviewService } from './weekly-review.service.js';

const MONDAY = '2026-12-21';
const OTHER_MONDAY = '2026-12-28';
const TUESDAY = '2026-12-22';

interface StoredReflection {
  id: string;
  userId: string;
  weekStart: Date;
  wins: string;
  challenges: string;
  lessonsLearned: string;
  improvements: string;
  weeklyRating: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Simulates JwtAuthGuard populating request.user from a test header. */
class FakeJwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user'];
    if (typeof userId !== 'string' || !userId) {
      throw new UnauthorizedException('Authentication required');
    }
    req.user = { userId, role: 'USER' };
    return true;
  }
}

function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function publicData(record: StoredReflection) {
  return {
    id: record.id,
    weekStart: toDateKey(record.weekStart),
    wins: record.wins,
    challenges: record.challenges,
    lessonsLearned: record.lessonsLearned,
    improvements: record.improvements,
    weeklyRating: record.weeklyRating,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

describe('Weekly reflection endpoints (HTTP)', () => {
  let app: INestApplication;
  let records: Map<string, StoredReflection>;
  let upsertSpy: ReturnType<typeof vi.fn>;
  let findUniqueSpy: ReturnType<typeof vi.fn>;
  let deleteManySpy: ReturnType<typeof vi.fn>;

  const prisma = {
    weeklyReflection: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
  };

  beforeEach(async () => {
    records = new Map();
    const createdAt = new Date('2026-12-21T00:00:00.000Z');
    const updatedAt = new Date('2026-12-21T00:00:00.000Z');

    findUniqueSpy = prisma.weeklyReflection.findUnique.mockImplementation(
      async ({ where }: { where: { userId_weekStart: { userId: string; weekStart: Date } } }) => {
        const { userId, weekStart } = where.userId_weekStart;
        const record = records.get(`${userId}:${toDateKey(weekStart)}`);
        return record ? publicData(record) : null;
      },
    );

    upsertSpy = prisma.weeklyReflection.upsert.mockImplementation(
      async ({
        where,
        create,
        update,
      }: {
        where: { userId_weekStart: { userId: string; weekStart: Date } };
        create: Omit<StoredReflection, 'id' | 'createdAt' | 'updatedAt'>;
        update: Partial<StoredReflection>;
      }) => {
        const { userId, weekStart } = where.userId_weekStart;
        const key = `${userId}:${toDateKey(weekStart)}`;
        const existing = records.get(key);
        const record: StoredReflection = existing
          ? { ...existing, ...update, updatedAt }
          : {
              id: `reflection-${records.size + 1}`,
              ...create,
              createdAt,
              updatedAt,
            };
        records.set(key, record);
        return publicData(record);
      },
    );

    deleteManySpy = prisma.weeklyReflection.deleteMany.mockImplementation(
      async ({ where }: { where: { userId: string; weekStart: Date } }) => {
        const key = `${where.userId}:${toDateKey(where.weekStart)}`;
        return { count: records.delete(key) ? 1 : 0 };
      },
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [WeeklyReviewController],
      providers: [
        WeeklyReviewService,
        HabitScheduleService,
        { provide: PrismaService, useValue: prisma },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(FakeJwtAuthGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    vi.clearAllMocks();
  });

  const asUser = (userId: string) =>
    request.agent(app.getHttpServer()).set('x-test-user', userId);

  it('requires authentication on all reflection endpoints', async () => {
    await request(app.getHttpServer())
      .get(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(401);
    await request(app.getHttpServer())
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'Shipped feature' })
      .expect(401);
    await request(app.getHttpServer())
      .delete(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(401);
  });

  it('returns null data when no reflection exists for the week', async () => {
    const res = await asUser('user-a')
      .get(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(200);

    expect(res.body).toEqual({ data: null });
    expect(findUniqueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_weekStart: {
            userId: 'user-a',
            weekStart: new Date(`${MONDAY}T00:00:00.000Z`),
          },
        },
      }),
    );
  });

  it('creates, retrieves, updates, and deletes a reflection', async () => {
    const created = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({
        wins: '  Finished the weekly review feature  ',
        challenges: 'Testing took longer than expected',
        lessonsLearned: 'Write tests before wiring UI',
        improvements: 'Plan buffer time',
        weeklyRating: 4,
      })
      .expect(200);

    expect(created.body.message).toBe('Weekly reflection saved successfully');
    expect(created.body.data).toMatchObject({
      weekStart: MONDAY,
      wins: 'Finished the weekly review feature',
      challenges: 'Testing took longer than expected',
      lessonsLearned: 'Write tests before wiring UI',
      improvements: 'Plan buffer time',
      weeklyRating: 4,
    });
    expect(created.body.data.id).toBeTruthy();
    expect(created.body.data).not.toHaveProperty('userId');

    const fetched = await asUser('user-a')
      .get(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(200);
    expect(fetched.body.data).toEqual(created.body.data);

    const updated = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'New win', weeklyRating: 5 })
      .expect(200);
    expect(updated.body.data).toMatchObject({
      id: created.body.data.id,
      weekStart: MONDAY,
      wins: 'New win',
      challenges: 'Testing took longer than expected',
      lessonsLearned: 'Write tests before wiring UI',
      improvements: 'Plan buffer time',
      weeklyRating: 5,
    });
    expect(records.size).toBe(1);

    const deleted = await asUser('user-a')
      .delete(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(200);
    expect(deleted.body).toEqual({
      message: 'Weekly reflection deleted successfully',
    });
    expect(deleteManySpy).toHaveBeenCalledWith({
      where: {
        userId: 'user-a',
        weekStart: new Date(`${MONDAY}T00:00:00.000Z`),
      },
    });

    const afterDelete = await asUser('user-a')
      .get(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(200);
    expect(afterDelete.body).toEqual({ data: null });

    await asUser('user-a')
      .delete(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(404);
  });

  it('prevents duplicate reflections for the same user and week while allowing other weeks', async () => {
    const first = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'First save' })
      .expect(200);

    const second = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'Second save' })
      .expect(200);

    expect(second.body.data.id).toBe(first.body.data.id);
    expect(second.body.data.wins).toBe('Second save');
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_weekStart: {
            userId: 'user-a',
            weekStart: new Date(`${MONDAY}T00:00:00.000Z`),
          },
        },
      }),
    );

    const nextWeek = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${OTHER_MONDAY}`)
      .send({ wins: 'Next week' })
      .expect(200);
    expect(nextWeek.body.data.id).not.toBe(first.body.data.id);
    expect(records.size).toBe(2);
  });

  it('isolates reflections between users', async () => {
    await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'Private to A', weeklyRating: 5 })
      .expect(200);

    expect(
      (await asUser('user-b').get(`/weekly-review/reflection?weekStart=${MONDAY}`).expect(200))
        .body,
    ).toEqual({ data: null });

    await asUser('user-b')
      .delete(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(404);

    const bSaved = await asUser('user-b')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'Private to B', weeklyRating: 1 })
      .expect(200);
    expect(bSaved.body.data.wins).toBe('Private to B');

    const aFetched = await asUser('user-a')
      .get(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .expect(200);
    expect(aFetched.body.data.wins).toBe('Private to A');
    expect(aFetched.body.data.weeklyRating).toBe(5);
    expect(records.size).toBe(2);
  });

  it.each([
    ['21-12-2026', 'wrong format'],
    ['2026-02-30', 'invalid calendar date'],
    [TUESDAY, 'not a Monday'],
    ['', 'empty string'],
  ])('rejects invalid weekStart "%s" (%s)', async (weekStart) => {
    await asUser('user-a')
      .get(`/weekly-review/reflection?weekStart=${weekStart}`)
      .expect(400);
    await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${weekStart}`)
      .send({ wins: 'Hello' })
      .expect(400);
    await asUser('user-a')
      .delete(`/weekly-review/reflection?weekStart=${weekStart}`)
      .expect(400);
    expect(records.size).toBe(0);
  });

  it.each([0, 6, -1, 3.5, '4', 'high', true, {}])(
    'rejects invalid weeklyRating %j',
    async (weeklyRating) => {
      await asUser('user-a')
        .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
        .send({ wins: 'Hello', weeklyRating })
        .expect(400);
      expect(records.size).toBe(0);
    },
  );

  it('accepts null weeklyRating to clear a rating', async () => {
    await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'Hello', weeklyRating: 3 })
      .expect(200);

    const res = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ weeklyRating: null })
      .expect(200);
    expect(res.body.data.weeklyRating).toBeNull();
    expect(res.body.data.wins).toBe('Hello');
  });

  it.each([1, 2, 3, 4, 5])('accepts weeklyRating %i', async (weeklyRating) => {
    const res = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ weeklyRating })
      .expect(200);
    expect(res.body.data.weeklyRating).toBe(weeklyRating);
  });

  it('enforces text field length and type limits', async () => {
    const maxText = 'a'.repeat(MAX_REFLECTION_FIELD_LENGTH);
    const tooLong = 'a'.repeat(MAX_REFLECTION_FIELD_LENGTH + 1);

    const ok = await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({
        wins: maxText,
        challenges: maxText,
        lessonsLearned: maxText,
        improvements: maxText,
      })
      .expect(200);
    expect(ok.body.data.wins).toHaveLength(MAX_REFLECTION_FIELD_LENGTH);

    for (const field of ['wins', 'challenges', 'lessonsLearned', 'improvements']) {
      await asUser('user-b')
        .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
        .send({ [field]: tooLong })
        .expect(400);
      await asUser('user-b')
        .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
        .send({ [field]: 123 })
        .expect(400);
    }
    expect(records.size).toBe(1);
  });

  it('rejects unknown or ownership-spoofing body fields', async () => {
    await asUser('user-a')
      .put(`/weekly-review/reflection?weekStart=${MONDAY}`)
      .send({ wins: 'Hello', userId: 'user-b' })
      .expect(400);
    expect(records.size).toBe(0);
  });
});
