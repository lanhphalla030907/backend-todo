import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import {
  FlashcardState,
  NoteCategory,
  ReviewRating,
} from '../generated/prisma/enums.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { CreateFlashcardDto } from './dto/create-flashcard.dto.js';
import { ReviewFlashcardDto } from './dto/review-flashcard.dto.js';
import { FlashcardsService } from './flashcards.service.js';

const USER_ID = 'user-1';
const OTHER_USER_ID = 'user-2';
// 2026-12-27 10:00:00 Asia/Phnom_Penh = 2026-12-27T03:00:00.000Z
const FIXED_NOW = new Date('2026-12-27T03:00:00.000Z');

function makeFlashcard(overrides: Record<string, unknown> = {}) {
  return {
    id: 'card-1',
    question: 'What is HTTP 409?',
    answer: 'Conflict status code',
    category: NoteCategory.PROGRAMMING,
    tags: ['http', 'backend'],
    state: FlashcardState.NEW,
    easeFactor: 2.5,
    intervalDays: 0,
    repetitions: 0,
    lapses: 0,
    learningStep: 0,
    dueAt: FIXED_NOW,
    lastReviewedAt: null,
    noteId: null,
    note: null,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    ...overrides,
  };
}

function createPrismaMock() {
  const tx = {
    flashcard: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    flashcardReviewLog: {
      create: vi.fn(),
    },
  };

  const prisma = {
    flashcard: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    flashcardReviewLog: {
      count: vi.fn(),
      findMany: vi.fn(),
    },
    note: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
    __tx: tx,
  };

  return prisma;
}

describe('FlashcardsService', () => {
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: FlashcardsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    service = new FlashcardsService(prisma as unknown as PrismaService);
  });

  describe('create', () => {
    it('creates a flashcard with normalized deduplicated tags and userId ownership', async () => {
      const created = makeFlashcard({ tags: ['react', 'hooks'] });
      prisma.flashcard.create.mockResolvedValue(created);

      const result = await service.create(USER_ID, {
        question: '  What is useEffect?  ',
        answer: '  A React hook for side effects  ',
        category: NoteCategory.PROGRAMMING,
        tags: [' React ', 'HOOKS', 'react', ''],
      });

      expect(prisma.flashcard.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: USER_ID,
            question: 'What is useEffect?',
            answer: 'A React hook for side effects',
            category: NoteCategory.PROGRAMMING,
            tags: ['react', 'hooks'],
            noteId: null,
          }),
        }),
      );
      expect(result.data).toEqual(created);
    });

    it('rejects empty question or answer', async () => {
      await expect(
        service.create(USER_ID, { question: '   ', answer: 'Valid' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.create(USER_ID, { question: 'Valid', answer: '   ' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('verifies linked note ownership and allows linking own note', async () => {
      prisma.note.findFirst.mockResolvedValue({ id: 'note-1' });
      prisma.flashcard.create.mockResolvedValue(
        makeFlashcard({ noteId: 'note-1' }),
      );

      await service.create(USER_ID, {
        question: 'Q',
        answer: 'A',
        noteId: 'note-1',
      });

      expect(prisma.note.findFirst).toHaveBeenCalledWith({
        where: { id: 'note-1', userId: USER_ID },
        select: { id: true },
      });
    });

    it('throws NotFoundException when linking a note belonging to another user', async () => {
      prisma.note.findFirst.mockResolvedValue(null);

      await expect(
        service.create(USER_ID, {
          question: 'Q',
          answer: 'A',
          noteId: 'other-users-note',
        }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.flashcard.create).not.toHaveBeenCalled();
    });

    it('rejects internal scheduling fields via ValidationPipe whitelist', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      await expect(
        pipe.transform(
          {
            question: 'Q',
            answer: 'A',
            easeFactor: 10,
            userId: OTHER_USER_ID,
          },
          { type: 'body', metatype: CreateFlashcardDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findAll', () => {
    it('applies userId, search, state, category, tags, noteId, dueOnly, sorting, and pagination', async () => {
      prisma.flashcard.findMany.mockResolvedValue([makeFlashcard()]);
      prisma.flashcard.count.mockResolvedValue(25);

      const result = await service.findAll(USER_ID, {
        search: 'HTTP',
        state: FlashcardState.REVIEW,
        category: NoteCategory.PROGRAMMING,
        tags: 'HTTP, backend, http',
        noteId: 'note-1',
        dueOnly: true,
        sortBy: 'updatedAt',
        page: 2,
        limit: 10,
      });

      expect(prisma.flashcard.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: USER_ID,
            state: FlashcardState.REVIEW,
            category: NoteCategory.PROGRAMMING,
            tags: { hasEvery: ['http', 'backend'] },
            noteId: 'note-1',
            OR: [
              { question: { contains: 'HTTP', mode: 'insensitive' } },
              { answer: { contains: 'HTTP', mode: 'insensitive' } },
            ],
            dueAt: { lte: expect.any(Date) },
          }),
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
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
  });

  describe('findDue', () => {
    it('returns authenticated user due cards ordered by dueAt asc', async () => {
      prisma.flashcard.findMany.mockResolvedValue([makeFlashcard()]);
      prisma.flashcard.count.mockResolvedValue(1);

      const result = await service.findDue(
        USER_ID,
        { page: 1, limit: 20 },
        FIXED_NOW,
      );

      expect(prisma.flashcard.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: USER_ID,
            dueAt: { lte: FIXED_NOW },
          },
          orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
          skip: 0,
          take: 20,
        }),
      );
      expect(result.data).toHaveLength(1);
    });
  });

  describe('review transaction', () => {
    it.each([
      [ReviewRating.AGAIN, FlashcardState.LEARNING, 0, 0],
      [ReviewRating.HARD, FlashcardState.LEARNING, 0, 0],
      [ReviewRating.GOOD, FlashcardState.LEARNING, 1, 0],
      [ReviewRating.EASY, FlashcardState.REVIEW, 0, 4],
    ])(
      'reviews NEW card with %s inside a transaction and writes FlashcardReviewLog',
      async (rating, expectedState, expectedStep, expectedInterval) => {
        const existing = makeFlashcard({ state: FlashcardState.NEW });
        const updatedCard = makeFlashcard({
          state: expectedState,
          learningStep: expectedStep,
          intervalDays: expectedInterval,
          lastReviewedAt: FIXED_NOW,
        });
        const createdLog = {
          id: 'log-1',
          flashcardId: existing.id,
          rating,
          previousState: FlashcardState.NEW,
          nextState: expectedState,
          previousEase: 2.5,
          nextEase: 2.5,
          previousInterval: 0,
          nextInterval: expectedInterval,
          reviewedAt: FIXED_NOW,
          localDate: '2026-12-27',
        };

        prisma.__tx.flashcard.findFirst
          .mockResolvedValueOnce(existing)
          .mockResolvedValueOnce(updatedCard);
        prisma.__tx.flashcard.updateMany.mockResolvedValue({ count: 1 });
        prisma.__tx.flashcardReviewLog.create.mockResolvedValue(createdLog);

        const result = await service.review(
          USER_ID,
          existing.id,
          { rating },
          FIXED_NOW,
        );

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.__tx.flashcard.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              id: existing.id,
              userId: USER_ID,
              state: FlashcardState.NEW,
              easeFactor: 2.5,
              intervalDays: 0,
              repetitions: 0,
              lapses: 0,
              learningStep: 0,
              lastReviewedAt: null,
            }),
          }),
        );
        expect(prisma.__tx.flashcardReviewLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              userId: USER_ID,
              flashcardId: existing.id,
              rating,
              previousState: FlashcardState.NEW,
              nextState: expectedState,
              previousEase: 2.5,
              nextEase: 2.5,
              previousInterval: 0,
              nextInterval: expectedInterval,
              reviewedAt: FIXED_NOW,
              localDate: '2026-12-27',
            }),
          }),
        );
        expect(result.data.reviewLog).toEqual(createdLog);
      },
    );

    it('throws NotFoundException when reviewing a card owned by another user', async () => {
      prisma.__tx.flashcard.findFirst.mockResolvedValue(null);

      await expect(
        service.review(
          USER_ID,
          'other-card',
          { rating: ReviewRating.GOOD },
          FIXED_NOW,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.__tx.flashcard.updateMany).not.toHaveBeenCalled();
      expect(prisma.__tx.flashcardReviewLog.create).not.toHaveBeenCalled();
    });

    it('throws ConflictException on concurrent review mismatch and does not write log', async () => {
      prisma.__tx.flashcard.findFirst.mockResolvedValue(makeFlashcard());
      prisma.__tx.flashcard.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.review(
          USER_ID,
          'card-1',
          { rating: ReviewRating.GOOD },
          FIXED_NOW,
        ),
      ).rejects.toThrow(ConflictException);

      expect(prisma.__tx.flashcardReviewLog.create).not.toHaveBeenCalled();
    });

    it('propagates failure when review log creation fails so transaction rolls back', async () => {
      prisma.__tx.flashcard.findFirst.mockResolvedValue(makeFlashcard());
      prisma.__tx.flashcard.updateMany.mockResolvedValue({ count: 1 });
      prisma.__tx.flashcardReviewLog.create.mockRejectedValue(
        new Error('DB write failure'),
      );

      await expect(
        service.review(
          USER_ID,
          'card-1',
          { rating: ReviewRating.GOOD },
          FIXED_NOW,
        ),
      ).rejects.toThrow('DB write failure');
    });

    it('rejects invalid rating via ValidationPipe', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      await expect(
        pipe.transform(
          { rating: 'PERFECT' },
          { type: 'body', metatype: ReviewFlashcardDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('stats and tags', () => {
    it('computes stats accurately using Asia/Phnom_Penh day boundaries', async () => {
      // 2026-12-31T18:30:00.000Z = 2027-01-01 01:30:00 in Asia/Phnom_Penh
      const boundaryNow = new Date('2026-12-31T18:30:00.000Z');

      prisma.flashcard.groupBy.mockResolvedValue([
        { state: FlashcardState.NEW, _count: { _all: 4 }, _sum: { lapses: 0 } },
        {
          state: FlashcardState.LEARNING,
          _count: { _all: 2 },
          _sum: { lapses: 3 },
        },
        {
          state: FlashcardState.REVIEW,
          _count: { _all: 6 },
          _sum: { lapses: 5 },
        },
      ]);
      prisma.flashcard.count
        .mockResolvedValueOnce(5) // dueCount
        .mockResolvedValueOnce(2); // overdueCount
      prisma.flashcardReviewLog.count.mockResolvedValue(7);

      const result = await service.getStats(USER_ID, boundaryNow);

      expect(prisma.flashcardReviewLog.count).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          reviewedAt: {
            gte: new Date('2026-12-31T17:00:00.000Z'), // 2027-01-01 00:00 local
            lt: new Date('2027-01-01T17:00:00.000Z'), // 2027-01-02 00:00 local
          },
        },
      });
      expect(result.data).toEqual({
        totalCards: 12,
        newCount: 4,
        learningCount: 2,
        reviewCount: 6,
        dueCount: 5,
        overdueCount: 2,
        reviewedToday: 7,
        totalLapses: 8,
        timezone: 'Asia/Phnom_Penh',
        localDate: '2027-01-01',
      });
    });

    it('returns distinct normalized sorted tags for authenticated user', async () => {
      prisma.flashcard.findMany.mockResolvedValue([
        { tags: ['TypeScript', 'nest'] },
        { tags: ['NEST', 'api', ' '] },
      ]);

      const result = await service.getTags(USER_ID);

      expect(prisma.flashcard.findMany).toHaveBeenCalledWith({
        where: { userId: USER_ID },
        select: { tags: true },
      });
      expect(result.data).toEqual(['api', 'nest', 'typescript']);
    });
  });

  describe('ownership isolation for findOne, update, remove', () => {
    it('throws NotFoundException when reading or deleting another user card', async () => {
      prisma.flashcard.findFirst.mockResolvedValue(null);
      prisma.flashcard.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.findOne(USER_ID, 'missing')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.remove(USER_ID, 'missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('verifies note ownership when updating noteId and allows unlinking with null', async () => {
      prisma.flashcard.findFirst.mockResolvedValue(makeFlashcard());
      prisma.note.findFirst.mockResolvedValue(null);

      await expect(
        service.update(USER_ID, 'card-1', { noteId: 'foreign-note' }),
      ).rejects.toThrow(NotFoundException);

      prisma.flashcard.update.mockResolvedValue(
        makeFlashcard({ noteId: null }),
      );
      const unlinked = await service.update(USER_ID, 'card-1', {
        noteId: null,
      });

      expect(prisma.flashcard.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'card-1', userId: USER_ID },
          data: { noteId: null },
        }),
      );
      expect(unlinked.data.noteId).toBeNull();
    });
  });

  describe('getHistory', () => {
    it('throws NotFoundException when requesting history for a nonexistent or foreign card', async () => {
      prisma.flashcard.findFirst.mockResolvedValue(null);

      await expect(
        service.getHistory(USER_ID, 'foreign-card', { page: 1, limit: 10 }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.flashcardReviewLog.findMany).not.toHaveBeenCalled();
    });

    it('returns paginated newest-first history scoped to userId without exposing userId', async () => {
      const log = {
        id: 'log-2',
        rating: ReviewRating.GOOD,
        previousState: FlashcardState.LEARNING,
        nextState: FlashcardState.REVIEW,
        previousEase: 2.5,
        nextEase: 2.5,
        previousInterval: 0,
        nextInterval: 1,
        reviewedAt: FIXED_NOW,
        localDate: '2026-12-27',
      };

      prisma.flashcard.findFirst.mockResolvedValue({ id: 'card-1' });
      prisma.flashcardReviewLog.findMany.mockResolvedValue([log]);
      prisma.flashcardReviewLog.count.mockResolvedValue(21);

      const result = await service.getHistory(USER_ID, 'card-1', {
        page: 2,
        limit: 10,
      });

      expect(prisma.flashcardReviewLog.findMany).toHaveBeenCalledWith({
        where: { userId: USER_ID, flashcardId: 'card-1' },
        select: {
          id: true,
          rating: true,
          previousState: true,
          nextState: true,
          previousEase: true,
          nextEase: true,
          previousInterval: true,
          nextInterval: true,
          reviewedAt: true,
          localDate: true,
        },
        orderBy: [{ reviewedAt: 'desc' }, { id: 'desc' }],
        skip: 10,
        take: 10,
      });
      expect(result).toEqual({
        data: [log],
        pagination: {
          page: 2,
          limit: 10,
          total: 21,
          totalPages: 3,
        },
      });
      expect(result.data[0]).not.toHaveProperty('userId');
    });

    it('returns empty list with totalPages 0 when card has no review history', async () => {
      prisma.flashcard.findFirst.mockResolvedValue({ id: 'card-1' });
      prisma.flashcardReviewLog.findMany.mockResolvedValue([]);
      prisma.flashcardReviewLog.count.mockResolvedValue(0);

      const result = await service.getHistory(USER_ID, 'card-1');

      expect(result).toEqual({
        data: [],
        pagination: {
          page: 1,
          limit: 20,
          total: 0,
          totalPages: 0,
        },
      });
    });
  });
});
