import { BadRequestException } from '@nestjs/common';
import { FlashcardState, ReviewRating } from '../../generated/prisma/enums.js';
import {
  DAILY_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
} from '../../notifications/daily-reminder.service.js';
import { getUtcRangeForLocalDate } from '../../tasks/tasks.service.js';

export const DEFAULT_EASE_FACTOR = 2.5;
export const MIN_EASE_FACTOR = 1.3;
export const LEARNING_STEPS_MINUTES = [1, 10] as const;
export const EASY_GRADUATION_INTERVAL_DAYS = 4;
export const GOOD_GRADUATION_INTERVAL_DAYS = 1;
export const FIRST_REVIEW_INTERVAL_DAYS = 1;
export const SECOND_REVIEW_INTERVAL_DAYS = 6;
export const SCHEDULER_TIMEZONE = DAILY_REMINDER_TIMEZONE;

const MINUTE_MS = 60_000;

/** Standard SM-2 quality grade mapping (0-5 scale). */
export const SM2_QUALITY_MAP: Readonly<Record<ReviewRating, number>> = {
  [ReviewRating.AGAIN]: 0,
  [ReviewRating.HARD]: 3,
  [ReviewRating.GOOD]: 4,
  [ReviewRating.EASY]: 5,
};

const VALID_STATES = new Set<string>(Object.values(FlashcardState));
const VALID_RATINGS = new Set<string>(Object.values(ReviewRating));

export interface FlashcardSchedulingState {
  state: FlashcardState;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  learningStep: number;
  dueAt: Date;
}

export interface ScheduleReviewInput {
  state: FlashcardState;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  learningStep: number;
}

/**
 * Adds `days` to a `YYYY-MM-DD` calendar date using UTC calendar arithmetic
 * so month, year, and leap-year boundaries never depend on server timezone.
 */
function shiftLocalDateString(dateStr: string, deltaDays: number): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the UTC timestamp corresponding to 00:00:00 on `(today + offsetDays)`
 * in `Asia/Phnom_Penh` (reusing the project's timezone range utility).
 */
function addLocalCalendarDays(
  now: Date,
  offsetDays: number,
  timeZone: string = SCHEDULER_TIMEZONE,
): Date {
  const todayLocal = getPhnomPenhDateString(now);
  const targetLocal = shiftLocalDateString(todayLocal, offsetDays);
  return getUtcRangeForLocalDate(targetLocal, timeZone).start;
}

/** Returns a new Date offset by exact elapsed minutes without mutating `now`. */
function addMinutes(now: Date, minutes: number): Date {
  return new Date(now.getTime() + minutes * MINUTE_MS);
}

/**
 * Updates the SM-2 ease factor using:
 *   EF' = EF + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))
 * Never returns a value below `MIN_EASE_FACTOR` (1.3).
 */
export function calculateNextEaseFactor(
  currentEase: number,
  quality: number,
): number {
  const deficit = 5 - quality;
  const delta = 0.1 - deficit * (0.08 + deficit * 0.02);
  return Math.max(MIN_EASE_FACTOR, currentEase + delta);
}

function validateCardInput(card: ScheduleReviewInput): void {
  if (!card || typeof card !== 'object') {
    throw new BadRequestException('card scheduling state is required');
  }

  if (!VALID_STATES.has(card.state)) {
    throw new BadRequestException(
      `Invalid flashcard state: "${String(card.state)}"`,
    );
  }

  if (
    typeof card.easeFactor !== 'number' ||
    !Number.isFinite(card.easeFactor) ||
    card.easeFactor < MIN_EASE_FACTOR
  ) {
    throw new BadRequestException(
      `easeFactor must be a finite number >= ${MIN_EASE_FACTOR}`,
    );
  }

  if (
    typeof card.intervalDays !== 'number' ||
    !Number.isInteger(card.intervalDays) ||
    card.intervalDays < 0
  ) {
    throw new BadRequestException('intervalDays must be a non-negative integer');
  }

  if (
    typeof card.repetitions !== 'number' ||
    !Number.isInteger(card.repetitions) ||
    card.repetitions < 0
  ) {
    throw new BadRequestException('repetitions must be a non-negative integer');
  }

  if (
    typeof card.lapses !== 'number' ||
    !Number.isInteger(card.lapses) ||
    card.lapses < 0
  ) {
    throw new BadRequestException('lapses must be a non-negative integer');
  }

  if (
    typeof card.learningStep !== 'number' ||
    !Number.isInteger(card.learningStep) ||
    card.learningStep < 0
  ) {
    throw new BadRequestException('learningStep must be a non-negative integer');
  }

  if (
    card.state === FlashcardState.LEARNING &&
    card.learningStep >= LEARNING_STEPS_MINUTES.length
  ) {
    throw new BadRequestException(
      `learningStep must be between 0 and ${LEARNING_STEPS_MINUTES.length - 1} for LEARNING cards`,
    );
  }
}

function validateRating(rating: ReviewRating): void {
  if (!VALID_RATINGS.has(rating)) {
    throw new BadRequestException(
      `Invalid review rating: "${String(rating)}"`,
    );
  }
}

function validateNow(now: Date): void {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new BadRequestException('now must be a valid Date instance');
  }
}

/**
 * Pure, deterministic SM-2 spaced repetition scheduler.
 *
 * Graduation convention:
 * - Graduating from `NEW` or `LEARNING` into `REVIEW` sets `repetitions = 1`,
 *   `learningStep = 0`, `easeFactor` unchanged, and `intervalDays = 1` (GOOD
 *   from step 1) or `4` (EASY from any learning state).
 * - On the next successful `REVIEW` rating, `repetitions` becomes `2` (6 days),
 *   and subsequent successful reviews compute `round(intervalDays * updatedEaseFactor)`.
 *
 * Date rules:
 * - Minute-based learning steps add exact elapsed milliseconds to `now`.
 * - Day-based intervals anchor to 00:00:00 in `Asia/Phnom_Penh` local calendar time.
 * - Never mutates caller-supplied `Date` instances or depends on server timezone.
 */
export function scheduleFlashcardReview(
  card: ScheduleReviewInput,
  rating: ReviewRating,
  now: Date,
): FlashcardSchedulingState {
  validateCardInput(card);
  validateRating(rating);
  validateNow(now);

  const nowSnapshot = new Date(now.getTime());

  if (
    card.state === FlashcardState.NEW ||
    (card.state === FlashcardState.LEARNING && card.learningStep === 0)
  ) {
    return scheduleStepZero(card, rating, nowSnapshot);
  }

  if (card.state === FlashcardState.LEARNING && card.learningStep === 1) {
    return scheduleStepOne(card, rating, nowSnapshot);
  }

  return scheduleReviewState(card, rating, nowSnapshot);
}

function scheduleStepZero(
  card: ScheduleReviewInput,
  rating: ReviewRating,
  now: Date,
): FlashcardSchedulingState {
  switch (rating) {
    case ReviewRating.AGAIN:
      return {
        state: FlashcardState.LEARNING,
        easeFactor: card.easeFactor,
        intervalDays: card.intervalDays,
        repetitions: card.repetitions,
        lapses: card.lapses,
        learningStep: 0,
        dueAt: addMinutes(now, LEARNING_STEPS_MINUTES[0]),
      };

    case ReviewRating.HARD:
      return {
        state: FlashcardState.LEARNING,
        easeFactor: card.easeFactor,
        intervalDays: card.intervalDays,
        repetitions: card.repetitions,
        lapses: card.lapses,
        learningStep: 0,
        dueAt: addMinutes(now, LEARNING_STEPS_MINUTES[1]),
      };

    case ReviewRating.GOOD:
      return {
        state: FlashcardState.LEARNING,
        easeFactor: card.easeFactor,
        intervalDays: card.intervalDays,
        repetitions: card.repetitions,
        lapses: card.lapses,
        learningStep: 1,
        dueAt: addMinutes(now, LEARNING_STEPS_MINUTES[1]),
      };

    case ReviewRating.EASY:
      return {
        state: FlashcardState.REVIEW,
        easeFactor: card.easeFactor,
        intervalDays: EASY_GRADUATION_INTERVAL_DAYS,
        repetitions: 1,
        lapses: card.lapses,
        learningStep: 0,
        dueAt: addLocalCalendarDays(now, EASY_GRADUATION_INTERVAL_DAYS),
      };
  }
}

function scheduleStepOne(
  card: ScheduleReviewInput,
  rating: ReviewRating,
  now: Date,
): FlashcardSchedulingState {
  switch (rating) {
    case ReviewRating.AGAIN:
      return {
        state: FlashcardState.LEARNING,
        easeFactor: card.easeFactor,
        intervalDays: card.intervalDays,
        repetitions: card.repetitions,
        lapses: card.lapses,
        learningStep: 0,
        dueAt: addMinutes(now, LEARNING_STEPS_MINUTES[0]),
      };

    case ReviewRating.HARD:
      return {
        state: FlashcardState.LEARNING,
        easeFactor: card.easeFactor,
        intervalDays: card.intervalDays,
        repetitions: card.repetitions,
        lapses: card.lapses,
        learningStep: 1,
        dueAt: addMinutes(now, LEARNING_STEPS_MINUTES[1]),
      };

    case ReviewRating.GOOD:
      return {
        state: FlashcardState.REVIEW,
        easeFactor: card.easeFactor,
        intervalDays: GOOD_GRADUATION_INTERVAL_DAYS,
        repetitions: 1,
        lapses: card.lapses,
        learningStep: 0,
        dueAt: addLocalCalendarDays(now, GOOD_GRADUATION_INTERVAL_DAYS),
      };

    case ReviewRating.EASY:
      return {
        state: FlashcardState.REVIEW,
        easeFactor: card.easeFactor,
        intervalDays: EASY_GRADUATION_INTERVAL_DAYS,
        repetitions: 1,
        lapses: card.lapses,
        learningStep: 0,
        dueAt: addLocalCalendarDays(now, EASY_GRADUATION_INTERVAL_DAYS),
      };
  }
}

function scheduleReviewState(
  card: ScheduleReviewInput,
  rating: ReviewRating,
  now: Date,
): FlashcardSchedulingState {
  const quality = SM2_QUALITY_MAP[rating];
  const nextEaseFactor = calculateNextEaseFactor(card.easeFactor, quality);

  if (rating === ReviewRating.AGAIN) {
    return {
      state: FlashcardState.LEARNING,
      easeFactor: nextEaseFactor,
      intervalDays: 0,
      repetitions: 0,
      lapses: card.lapses + 1,
      learningStep: 0,
      dueAt: addMinutes(now, LEARNING_STEPS_MINUTES[0]),
    };
  }

  const nextRepetitions = card.repetitions + 1;
  let nextIntervalDays: number;

  if (nextRepetitions === 1) {
    nextIntervalDays = FIRST_REVIEW_INTERVAL_DAYS;
  } else if (nextRepetitions === 2) {
    nextIntervalDays = SECOND_REVIEW_INTERVAL_DAYS;
  } else {
    nextIntervalDays = Math.max(1, Math.round(card.intervalDays * nextEaseFactor));
  }

  return {
    state: FlashcardState.REVIEW,
    easeFactor: nextEaseFactor,
    intervalDays: nextIntervalDays,
    repetitions: nextRepetitions,
    lapses: card.lapses,
    learningStep: 0,
    dueAt: addLocalCalendarDays(now, nextIntervalDays),
  };
}
