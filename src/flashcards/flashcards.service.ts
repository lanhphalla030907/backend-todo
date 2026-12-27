import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  FlashcardState,
  NoteCategory,
} from '../generated/prisma/enums.js';
import {
  DAILY_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
} from '../notifications/daily-reminder.service.js';
import { normalizeTags } from '../notes/note-sanitizer.js';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import { CreateFlashcardDto } from './dto/create-flashcard.dto.js';
import { DueFlashcardsQueryDto } from './dto/due-flashcards-query.dto.js';
import { FlashcardHistoryQueryDto } from './dto/flashcard-history-query.dto.js';
import { QueryFlashcardDto } from './dto/query-flashcard.dto.js';
import { ReviewFlashcardDto } from './dto/review-flashcard.dto.js';
import { UpdateFlashcardDto } from './dto/update-flashcard.dto.js';
import { scheduleFlashcardReview } from './scheduler/sm2.scheduler.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const DEFAULT_DUE_LIMIT = 20;
const MAX_LIMIT = 100;

const FLASHCARD_SELECT = {
  id: true,
  question: true,
  answer: true,
  category: true,
  tags: true,
  state: true,
  easeFactor: true,
  intervalDays: true,
  repetitions: true,
  lapses: true,
  learningStep: true,
  dueAt: true,
  lastReviewedAt: true,
  noteId: true,
  note: {
    select: {
      id: true,
      title: true,
      category: true,
    },
  },
  createdAt: true,
  updatedAt: true,
} as const;

const REVIEW_LOG_SELECT = {
  id: true,
  flashcardId: true,
  rating: true,
  previousState: true,
  nextState: true,
  previousEase: true,
  nextEase: true,
  previousInterval: true,
  nextInterval: true,
  reviewedAt: true,
  localDate: true,
} as const;

const HISTORY_LOG_SELECT = {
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
} as const;

@Injectable()
export class FlashcardsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateFlashcardDto) {
    const question = this.validateNonEmptyText(dto.question, 'question');
    const answer = this.validateNonEmptyText(dto.answer, 'answer');
    const tags = normalizeTags(dto.tags);

    if (dto.noteId !== undefined) {
      await this.assertNoteOwnership(userId, dto.noteId);
    }

    const now = new Date();

    const data: Prisma.FlashcardUncheckedCreateInput = {
      question,
      answer,
      category: dto.category ?? NoteCategory.OTHER,
      tags,
      noteId: dto.noteId ?? null,
      userId,
      dueAt: now,
    };

    const flashcard = await this.prisma.flashcard.create({
      data,
      select: FLASHCARD_SELECT,
    });

    return {
      message: 'Flashcard created successfully',
      data: flashcard,
    };
  }

  async findAll(userId: string, query: QueryFlashcardDto = {}) {
    const { page, limit, skip } = this.normalizePagination(
      query.page,
      query.limit,
      DEFAULT_LIMIT,
    );

    const where: Prisma.FlashcardWhereInput = { userId };

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { question: { contains: search, mode: 'insensitive' } },
        { answer: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (query.state) {
      where.state = query.state;
    }

    if (query.category) {
      where.category = query.category;
    }

    const filterTags = this.parseFilterTags(query.tag, query.tags);
    if (filterTags.length === 1) {
      where.tags = { has: filterTags[0] };
    } else if (filterTags.length > 1) {
      where.tags = { hasEvery: filterTags };
    }

    if (query.noteId) {
      where.noteId = query.noteId;
    }

    if (query.dueOnly) {
      where.dueAt = { lte: new Date() };
    }

    const primaryOrder: Prisma.FlashcardOrderByWithRelationInput =
      query.sortBy === 'createdAt'
        ? { createdAt: 'desc' }
        : query.sortBy === 'updatedAt'
          ? { updatedAt: 'desc' }
          : { dueAt: 'asc' };

    const orderBy: Prisma.FlashcardOrderByWithRelationInput[] = [
      primaryOrder,
      { id: 'asc' },
    ];

    const [flashcards, total] = await Promise.all([
      this.prisma.flashcard.findMany({
        where,
        select: FLASHCARD_SELECT,
        orderBy,
        skip,
        take: limit,
      }),
      this.prisma.flashcard.count({ where }),
    ]);

    return {
      data: flashcards,
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async findDue(
    userId: string,
    query: DueFlashcardsQueryDto = {},
    now: Date = new Date(),
  ) {
    const { page, limit, skip } = this.normalizePagination(
      query.page,
      query.limit,
      DEFAULT_DUE_LIMIT,
    );

    const where: Prisma.FlashcardWhereInput = {
      userId,
      dueAt: { lte: now },
    };

    const [flashcards, total] = await Promise.all([
      this.prisma.flashcard.findMany({
        where,
        select: FLASHCARD_SELECT,
        orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.flashcard.count({ where }),
    ]);

    return {
      data: flashcards,
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getStats(userId: string, now: Date = new Date()) {
    const todayLocalDate = getPhnomPenhDateString(now);
    const { start: todayStart, end: todayEnd } = getUtcRangeForLocalDate(
      todayLocalDate,
      DAILY_REMINDER_TIMEZONE,
    );

    const [groupedByState, dueCount, overdueCount, reviewedToday] =
      await Promise.all([
        this.prisma.flashcard.groupBy({
          by: ['state'],
          where: { userId },
          _count: { _all: true },
          _sum: { lapses: true },
        }),
        this.prisma.flashcard.count({
          where: {
            userId,
            dueAt: { lte: now },
          },
        }),
        this.prisma.flashcard.count({
          where: {
            userId,
            dueAt: { lt: todayStart },
          },
        }),
        this.prisma.flashcardReviewLog.count({
          where: {
            userId,
            reviewedAt: {
              gte: todayStart,
              lt: todayEnd,
            },
          },
        }),
      ]);

    let newCount = 0;
    let learningCount = 0;
    let reviewCount = 0;
    let totalLapses = 0;

    for (const row of groupedByState) {
      const count = row._count._all;
      totalLapses += row._sum.lapses ?? 0;

      if (row.state === FlashcardState.NEW) {
        newCount = count;
      } else if (row.state === FlashcardState.LEARNING) {
        learningCount = count;
      } else if (row.state === FlashcardState.REVIEW) {
        reviewCount = count;
      }
    }

    return {
      data: {
        totalCards: newCount + learningCount + reviewCount,
        newCount,
        learningCount,
        reviewCount,
        dueCount,
        overdueCount,
        reviewedToday,
        totalLapses,
        timezone: DAILY_REMINDER_TIMEZONE,
        localDate: todayLocalDate,
      },
    };
  }

  async getTags(userId: string) {
    const rows = await this.prisma.flashcard.findMany({
      where: { userId },
      select: { tags: true },
    });

    const unique = new Set<string>();
    for (const row of rows) {
      if (!Array.isArray(row.tags)) continue;
      for (const tag of row.tags) {
        if (typeof tag === 'string' && tag.trim()) {
          unique.add(tag.trim().toLowerCase());
        }
      }
    }

    return {
      data: Array.from(unique).sort((a, b) => a.localeCompare(b)),
    };
  }

  async findOne(userId: string, id: string) {
    const flashcard = await this.prisma.flashcard.findFirst({
      where: { id, userId },
      select: FLASHCARD_SELECT,
    });

    if (!flashcard) {
      throw new NotFoundException('Flashcard not found');
    }

    return {
      data: flashcard,
    };
  }

  async getHistory(
    userId: string,
    id: string,
    query: FlashcardHistoryQueryDto = {},
  ) {
    const existing = await this.prisma.flashcard.findFirst({
      where: { id, userId },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Flashcard not found');
    }

    const { page, limit, skip } = this.normalizePagination(
      query.page,
      query.limit,
      DEFAULT_DUE_LIMIT,
    );

    const where: Prisma.FlashcardReviewLogWhereInput = {
      userId,
      flashcardId: existing.id,
    };

    const [logs, total] = await Promise.all([
      this.prisma.flashcardReviewLog.findMany({
        where,
        select: HISTORY_LOG_SELECT,
        orderBy: [{ reviewedAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.flashcardReviewLog.count({ where }),
    ]);

    return {
      data: logs,
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async update(userId: string, id: string, dto: UpdateFlashcardDto) {
    const existing = await this.prisma.flashcard.findFirst({
      where: { id, userId },
      select: FLASHCARD_SELECT,
    });

    if (!existing) {
      throw new NotFoundException('Flashcard not found');
    }

    const updateData: Prisma.FlashcardUncheckedUpdateInput = {};

    if (dto.question !== undefined) {
      updateData.question = this.validateNonEmptyText(dto.question, 'question');
    }

    if (dto.answer !== undefined) {
      updateData.answer = this.validateNonEmptyText(dto.answer, 'answer');
    }

    if (dto.category !== undefined) {
      updateData.category = dto.category;
    }

    if (dto.tags !== undefined) {
      updateData.tags = normalizeTags(dto.tags);
    }

    if (dto.noteId !== undefined) {
      if (dto.noteId === null) {
        updateData.noteId = null;
      } else {
        await this.assertNoteOwnership(userId, dto.noteId);
        updateData.noteId = dto.noteId;
      }
    }

    if (Object.keys(updateData).length === 0) {
      return {
        message: 'Flashcard updated successfully',
        data: existing,
      };
    }

    const updated = await this.prisma.flashcard.update({
      where: { id: existing.id, userId },
      data: updateData,
      select: FLASHCARD_SELECT,
    });

    return {
      message: 'Flashcard updated successfully',
      data: updated,
    };
  }

  async review(
    userId: string,
    id: string,
    dto: ReviewFlashcardDto,
    now: Date = new Date(),
  ) {
    const localDate = getPhnomPenhDateString(now);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.flashcard.findFirst({
        where: { id, userId },
        select: FLASHCARD_SELECT,
      });

      if (!existing) {
        throw new NotFoundException('Flashcard not found');
      }

      const previousState = {
        state: existing.state,
        easeFactor: existing.easeFactor,
        intervalDays: existing.intervalDays,
        repetitions: existing.repetitions,
        lapses: existing.lapses,
        learningStep: existing.learningStep,
      };

      const next = scheduleFlashcardReview(previousState, dto.rating, now);

      // Optimistic concurrency guard: only commit if no concurrent review
      // modified this card's scheduling snapshot since it was read.
      const updateResult = await tx.flashcard.updateMany({
        where: {
          id: existing.id,
          userId,
          state: existing.state,
          easeFactor: existing.easeFactor,
          intervalDays: existing.intervalDays,
          repetitions: existing.repetitions,
          lapses: existing.lapses,
          learningStep: existing.learningStep,
          lastReviewedAt: existing.lastReviewedAt,
        },
        data: {
          state: next.state,
          easeFactor: next.easeFactor,
          intervalDays: next.intervalDays,
          repetitions: next.repetitions,
          lapses: next.lapses,
          learningStep: next.learningStep,
          dueAt: next.dueAt,
          lastReviewedAt: now,
        },
      });

      if (updateResult.count !== 1) {
        throw new ConflictException(
          'Flashcard was reviewed concurrently; please refresh and try again',
        );
      }

      const reviewLog = await tx.flashcardReviewLog.create({
        data: {
          userId,
          flashcardId: existing.id,
          rating: dto.rating,
          previousState: existing.state,
          nextState: next.state,
          previousEase: existing.easeFactor,
          nextEase: next.easeFactor,
          previousInterval: existing.intervalDays,
          nextInterval: next.intervalDays,
          reviewedAt: now,
          localDate,
        },
        select: REVIEW_LOG_SELECT,
      });

      const updatedFlashcard = await tx.flashcard.findFirst({
        where: { id: existing.id, userId },
        select: FLASHCARD_SELECT,
      });

      return {
        message: 'Flashcard reviewed successfully',
        data: {
          flashcard: updatedFlashcard,
          reviewLog,
        },
      };
    });
  }

  async remove(userId: string, id: string) {
    const deleted = await this.prisma.flashcard.deleteMany({
      where: { id, userId },
    });

    if (deleted.count === 0) {
      throw new NotFoundException('Flashcard not found');
    }

    return {
      message: 'Flashcard deleted successfully',
    };
  }

  private async assertNoteOwnership(
    userId: string,
    noteId: string,
  ): Promise<void> {
    const note = await this.prisma.note.findFirst({
      where: { id: noteId, userId },
      select: { id: true },
    });

    if (!note) {
      throw new NotFoundException('Note not found');
    }
  }

  private validateNonEmptyText(value: unknown, fieldName: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new BadRequestException(`${fieldName} cannot be empty`);
    }

    return value.trim();
  }

  private normalizePagination(
    rawPage: number | undefined,
    rawLimit: number | undefined,
    defaultLimit: number,
  ): { page: number; limit: number; skip: number } {
    const page =
      rawPage && Number.isInteger(rawPage) && rawPage >= 1
        ? rawPage
        : DEFAULT_PAGE;
    const limit =
      rawLimit && Number.isInteger(rawLimit) && rawLimit >= 1
        ? Math.min(rawLimit, MAX_LIMIT)
        : defaultLimit;

    return { page, limit, skip: (page - 1) * limit };
  }

  private parseFilterTags(singleTag?: string, multiTags?: string): string[] {
    const parts: string[] = [];
    if (singleTag) parts.push(singleTag);
    if (multiTags) parts.push(...multiTags.split(','));
    return normalizeTags(parts);
  }
}
