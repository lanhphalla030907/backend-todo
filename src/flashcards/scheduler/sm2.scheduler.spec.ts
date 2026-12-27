import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { FlashcardState, ReviewRating } from '../../generated/prisma/enums.js';
import {
  DEFAULT_EASE_FACTOR,
  MIN_EASE_FACTOR,
  SM2_QUALITY_MAP,
  calculateNextEaseFactor,
  scheduleFlashcardReview,
  type ScheduleReviewInput,
} from './sm2.scheduler.js';

// Fixed instant: 2026-12-27 10:00:00 Asia/Phnom_Penh (UTC+7) = 2026-12-27T03:00:00.000Z
const FIXED_NOW = new Date('2026-12-27T03:00:00.000Z');

function makeCard(
  overrides: Partial<ScheduleReviewInput> = {},
): ScheduleReviewInput {
  return {
    state: FlashcardState.NEW,
    easeFactor: DEFAULT_EASE_FACTOR,
    intervalDays: 0,
    repetitions: 0,
    lapses: 0,
    learningStep: 0,
    ...overrides,
  };
}

describe('SM-2 Flashcard Scheduler', () => {
  describe('NEW state transitions', () => {
    it('AGAIN moves to LEARNING step 0 due in +1 minute', () => {
      const result = scheduleFlashcardReview(
        makeCard(),
        ReviewRating.AGAIN,
        FIXED_NOW,
      );

      expect(result).toEqual({
        state: FlashcardState.LEARNING,
        easeFactor: 2.5,
        intervalDays: 0,
        repetitions: 0,
        lapses: 0,
        learningStep: 0,
        dueAt: new Date('2026-12-27T03:01:00.000Z'),
      });
    });

    it('HARD moves to LEARNING step 0 due in +10 minutes', () => {
      const result = scheduleFlashcardReview(
        makeCard(),
        ReviewRating.HARD,
        FIXED_NOW,
      );

      expect(result).toEqual({
        state: FlashcardState.LEARNING,
        easeFactor: 2.5,
        intervalDays: 0,
        repetitions: 0,
        lapses: 0,
        learningStep: 0,
        dueAt: new Date('2026-12-27T03:10:00.000Z'),
      });
    });

    it('GOOD moves to LEARNING step 1 due in +10 minutes', () => {
      const result = scheduleFlashcardReview(
        makeCard(),
        ReviewRating.GOOD,
        FIXED_NOW,
      );

      expect(result).toEqual({
        state: FlashcardState.LEARNING,
        easeFactor: 2.5,
        intervalDays: 0,
        repetitions: 0,
        lapses: 0,
        learningStep: 1,
        dueAt: new Date('2026-12-27T03:10:00.000Z'),
      });
    });

    it('EASY graduates directly to REVIEW due in +4 local calendar days', () => {
      const result = scheduleFlashcardReview(
        makeCard(),
        ReviewRating.EASY,
        FIXED_NOW,
      );

      // 2026-12-31 00:00:00 Asia/Phnom_Penh = 2026-12-30T17:00:00.000Z
      expect(result).toEqual({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 4,
        repetitions: 1,
        lapses: 0,
        learningStep: 0,
        dueAt: new Date('2026-12-30T17:00:00.000Z'),
      });
    });
  });

  describe('LEARNING step 0 transitions', () => {
    const learningStep0 = makeCard({
      state: FlashcardState.LEARNING,
      learningStep: 0,
    });

    it('AGAIN stays at step 0 due in +1 minute', () => {
      const result = scheduleFlashcardReview(
        learningStep0,
        ReviewRating.AGAIN,
        FIXED_NOW,
      );

      expect(result.state).toBe(FlashcardState.LEARNING);
      expect(result.learningStep).toBe(0);
      expect(result.dueAt).toEqual(new Date('2026-12-27T03:01:00.000Z'));
    });

    it('HARD stays at step 0 due in +10 minutes', () => {
      const result = scheduleFlashcardReview(
        learningStep0,
        ReviewRating.HARD,
        FIXED_NOW,
      );

      expect(result.state).toBe(FlashcardState.LEARNING);
      expect(result.learningStep).toBe(0);
      expect(result.dueAt).toEqual(new Date('2026-12-27T03:10:00.000Z'));
    });

    it('GOOD advances to step 1 due in +10 minutes', () => {
      const result = scheduleFlashcardReview(
        learningStep0,
        ReviewRating.GOOD,
        FIXED_NOW,
      );

      expect(result.state).toBe(FlashcardState.LEARNING);
      expect(result.learningStep).toBe(1);
      expect(result.dueAt).toEqual(new Date('2026-12-27T03:10:00.000Z'));
    });

    it('EASY graduates to REVIEW with interval 4 days and repetitions 1', () => {
      const result = scheduleFlashcardReview(
        learningStep0,
        ReviewRating.EASY,
        FIXED_NOW,
      );

      expect(result).toEqual({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 4,
        repetitions: 1,
        lapses: 0,
        learningStep: 0,
        dueAt: new Date('2026-12-30T17:00:00.000Z'),
      });
    });
  });

  describe('LEARNING step 1 transitions', () => {
    const learningStep1 = makeCard({
      state: FlashcardState.LEARNING,
      learningStep: 1,
    });

    it('AGAIN resets to step 0 due in +1 minute', () => {
      const result = scheduleFlashcardReview(
        learningStep1,
        ReviewRating.AGAIN,
        FIXED_NOW,
      );

      expect(result.state).toBe(FlashcardState.LEARNING);
      expect(result.learningStep).toBe(0);
      expect(result.dueAt).toEqual(new Date('2026-12-27T03:01:00.000Z'));
    });

    it('HARD stays at step 1 due in +10 minutes', () => {
      const result = scheduleFlashcardReview(
        learningStep1,
        ReviewRating.HARD,
        FIXED_NOW,
      );

      expect(result.state).toBe(FlashcardState.LEARNING);
      expect(result.learningStep).toBe(1);
      expect(result.dueAt).toEqual(new Date('2026-12-27T03:10:00.000Z'));
    });

    it('GOOD graduates to REVIEW with interval 1 day and repetitions 1', () => {
      const result = scheduleFlashcardReview(
        learningStep1,
        ReviewRating.GOOD,
        FIXED_NOW,
      );

      // 2026-12-28 00:00:00 Asia/Phnom_Penh = 2026-12-27T17:00:00.000Z
      expect(result).toEqual({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 1,
        repetitions: 1,
        lapses: 0,
        learningStep: 0,
        dueAt: new Date('2026-12-27T17:00:00.000Z'),
      });
    });

    it('EASY graduates to REVIEW with interval 4 days and repetitions 1', () => {
      const result = scheduleFlashcardReview(
        learningStep1,
        ReviewRating.EASY,
        FIXED_NOW,
      );

      expect(result).toEqual({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 4,
        repetitions: 1,
        lapses: 0,
        learningStep: 0,
        dueAt: new Date('2026-12-30T17:00:00.000Z'),
      });
    });
  });

  describe('REVIEW state (standard SM-2)', () => {
    it('uses standard SM-2 quality mapping', () => {
      expect(SM2_QUALITY_MAP).toEqual({
        [ReviewRating.AGAIN]: 0,
        [ReviewRating.HARD]: 3,
        [ReviewRating.GOOD]: 4,
        [ReviewRating.EASY]: 5,
      });
    });

    it('computes standard SM-2 ease factor updates correctly', () => {
      expect(calculateNextEaseFactor(2.5, 5)).toBeCloseTo(2.6, 10);
      expect(calculateNextEaseFactor(2.5, 4)).toBeCloseTo(2.5, 10);
      expect(calculateNextEaseFactor(2.5, 3)).toBeCloseTo(2.36, 10);
      expect(calculateNextEaseFactor(2.5, 0)).toBeCloseTo(1.7, 10);
    });

    it('never allows ease factor to drop below 1.3', () => {
      expect(calculateNextEaseFactor(1.3, 0)).toBe(MIN_EASE_FACTOR);
      expect(calculateNextEaseFactor(1.4, 0)).toBe(MIN_EASE_FACTOR);
      expect(calculateNextEaseFactor(1.35, 3)).toBe(MIN_EASE_FACTOR);
    });

    it('schedules first successful REVIEW at 1 day', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 0,
        repetitions: 0,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.GOOD, FIXED_NOW);

      expect(result.state).toBe(FlashcardState.REVIEW);
      expect(result.repetitions).toBe(1);
      expect(result.intervalDays).toBe(1);
      expect(result.easeFactor).toBeCloseTo(2.5, 10);
      expect(result.dueAt).toEqual(new Date('2026-12-27T17:00:00.000Z'));
    });

    it('schedules second successful REVIEW at 6 days', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 1,
        repetitions: 1,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.GOOD, FIXED_NOW);

      expect(result.state).toBe(FlashcardState.REVIEW);
      expect(result.repetitions).toBe(2);
      expect(result.intervalDays).toBe(6);
      expect(result.easeFactor).toBeCloseTo(2.5, 10);
      // 2027-01-02 00:00:00 Asia/Phnom_Penh = 2027-01-01T17:00:00.000Z
      expect(result.dueAt).toEqual(new Date('2027-01-01T17:00:00.000Z'));
    });

    it('schedules subsequent HARD review using round(interval * updatedEaseFactor)', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 6,
        repetitions: 2,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.HARD, FIXED_NOW);

      // updated EF = 2.36; round(6 * 2.36) = round(14.16) = 14
      expect(result.easeFactor).toBeCloseTo(2.36, 10);
      expect(result.repetitions).toBe(3);
      expect(result.intervalDays).toBe(14);
      expect(result.lapses).toBe(0);
    });

    it('schedules subsequent GOOD review using round(interval * updatedEaseFactor)', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 6,
        repetitions: 2,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.GOOD, FIXED_NOW);

      // updated EF = 2.5; round(6 * 2.5) = 15
      expect(result.easeFactor).toBeCloseTo(2.5, 10);
      expect(result.repetitions).toBe(3);
      expect(result.intervalDays).toBe(15);
    });

    it('schedules subsequent EASY review using round(interval * updatedEaseFactor)', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 6,
        repetitions: 2,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.EASY, FIXED_NOW);

      // updated EF = 2.6; round(6 * 2.6) = round(15.6) = 16
      expect(result.easeFactor).toBeCloseTo(2.6, 10);
      expect(result.repetitions).toBe(3);
      expect(result.intervalDays).toBe(16);
    });

    it('handles AGAIN lapse by resetting repetitions/interval/step and incrementing lapses', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 2.5,
        intervalDays: 15,
        repetitions: 4,
        lapses: 2,
        learningStep: 0,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.AGAIN, FIXED_NOW);

      expect(result.state).toBe(FlashcardState.LEARNING);
      expect(result.learningStep).toBe(0);
      expect(result.repetitions).toBe(0);
      expect(result.intervalDays).toBe(0);
      expect(result.lapses).toBe(3);
      expect(result.easeFactor).toBeCloseTo(1.7, 10);
      expect(result.dueAt).toEqual(new Date('2026-12-27T03:01:00.000Z'));
    });

    it('clamps ease factor at 1.3 during repeated AGAIN lapses', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 1.4,
        intervalDays: 10,
        repetitions: 3,
        lapses: 5,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.AGAIN, FIXED_NOW);

      expect(result.easeFactor).toBe(MIN_EASE_FACTOR);
      expect(result.lapses).toBe(6);
    });
  });

  describe('timezone, boundaries, immutability, and determinism', () => {
    it('uses Asia/Phnom_Penh local date near UTC midnight boundary', () => {
      // 2026-12-31T18:30:00.000Z is already 2027-01-01 01:30:00 in Asia/Phnom_Penh
      const newYearsMorningLocal = new Date('2026-12-31T18:30:00.000Z');
      const card = makeCard({
        state: FlashcardState.LEARNING,
        learningStep: 1,
      });

      const result = scheduleFlashcardReview(
        card,
        ReviewRating.GOOD,
        newYearsMorningLocal,
      );

      // +1 local calendar day = 2027-01-02 00:00:00 Asia/Phnom_Penh = 2027-01-01T17:00:00.000Z
      expect(result.dueAt).toEqual(new Date('2027-01-01T17:00:00.000Z'));
    });

    it('handles month and year boundaries correctly', () => {
      // 2026-12-30 15:00:00 Asia/Phnom_Penh
      const endOfYear = new Date('2026-12-30T08:00:00.000Z');
      const result = scheduleFlashcardReview(
        makeCard(),
        ReviewRating.EASY,
        endOfYear,
      );

      // +4 local calendar days = 2027-01-03 00:00:00 Asia/Phnom_Penh = 2027-01-02T17:00:00.000Z
      expect(result.dueAt).toEqual(new Date('2027-01-02T17:00:00.000Z'));
    });

    it('handles leap-year February boundary correctly', () => {
      // 2028 is a leap year: 2028-02-28 12:00:00 Asia/Phnom_Penh
      const feb28Leap = new Date('2028-02-28T05:00:00.000Z');
      const card = makeCard({
        state: FlashcardState.LEARNING,
        learningStep: 1,
      });

      const result = scheduleFlashcardReview(card, ReviewRating.GOOD, feb28Leap);

      // +1 local calendar day = 2028-02-29 00:00:00 Asia/Phnom_Penh = 2028-02-28T17:00:00.000Z
      expect(result.dueAt).toEqual(new Date('2028-02-28T17:00:00.000Z'));
    });

    it('does not mutate caller-supplied Date instance', () => {
      const now = new Date('2026-12-27T03:00:00.000Z');
      const originalTime = now.getTime();

      scheduleFlashcardReview(makeCard(), ReviewRating.AGAIN, now);
      scheduleFlashcardReview(makeCard(), ReviewRating.EASY, now);

      expect(now.getTime()).toBe(originalTime);
    });

    it('returns deterministic identical outputs for identical inputs', () => {
      const card = makeCard({
        state: FlashcardState.REVIEW,
        easeFactor: 2.36,
        intervalDays: 14,
        repetitions: 3,
      });

      const first = scheduleFlashcardReview(card, ReviewRating.GOOD, FIXED_NOW);
      const second = scheduleFlashcardReview(card, ReviewRating.GOOD, FIXED_NOW);

      expect(first).toEqual(second);
    });
  });

  describe('input validation', () => {
    it('throws BadRequestException for invalid rating', () => {
      expect(() =>
        scheduleFlashcardReview(
          makeCard(),
          'INVALID' as ReviewRating,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);
    });

    it('throws BadRequestException for invalid state', () => {
      expect(() =>
        scheduleFlashcardReview(
          makeCard({ state: 'ARCHIVED' as FlashcardState }),
          ReviewRating.GOOD,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);
    });

    it('throws BadRequestException for negative intervalDays', () => {
      expect(() =>
        scheduleFlashcardReview(
          makeCard({ intervalDays: -1 }),
          ReviewRating.GOOD,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);
    });

    it('throws BadRequestException for invalid repetitions', () => {
      expect(() =>
        scheduleFlashcardReview(
          makeCard({ repetitions: 1.5 }),
          ReviewRating.GOOD,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);
    });

    it('throws BadRequestException for invalid learningStep', () => {
      expect(() =>
        scheduleFlashcardReview(
          makeCard({ state: FlashcardState.LEARNING, learningStep: 2 }),
          ReviewRating.GOOD,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);

      expect(() =>
        scheduleFlashcardReview(
          makeCard({ learningStep: -1 }),
          ReviewRating.GOOD,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);
    });

    it('throws BadRequestException for invalid easeFactor', () => {
      expect(() =>
        scheduleFlashcardReview(
          makeCard({ easeFactor: 1.2 }),
          ReviewRating.GOOD,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);

      expect(() =>
        scheduleFlashcardReview(
          makeCard({ easeFactor: Number.NaN }),
          ReviewRating.GOOD,
          FIXED_NOW,
        ),
      ).toThrow(BadRequestException);
    });

    it('throws BadRequestException for invalid Date', () => {
      expect(() =>
        scheduleFlashcardReview(
          makeCard(),
          ReviewRating.GOOD,
          new Date('invalid'),
        ),
      ).toThrow(BadRequestException);
    });
  });
});
