import { BadRequestException, Injectable } from '@nestjs/common';
import { HabitFrequency } from '../generated/prisma/enums.js';
import {
  DAILY_REMINDER_TIME_REGEX,
  DAILY_REMINDER_TIMEZONE,
  getPhnomPenhDateString,
} from '../notifications/daily-reminder.service.js';

export const HABIT_TIMEZONE = DAILY_REMINDER_TIMEZONE;
export const LOCAL_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface HabitScheduleLike {
  frequency: HabitFrequency;
  scheduledDays: number[];
  startDate: Date | string;
  archivedAt?: Date | null;
}

/**
 * Validates that `dateStr` is a real calendar date in `YYYY-MM-DD` format.
 */
export function validateLocalDateString(
  dateStr: string,
  fieldName = 'date',
): string {
  if (typeof dateStr !== 'string' || !LOCAL_DATE_REGEX.test(dateStr)) {
    throw new BadRequestException(`${fieldName} must be in YYYY-MM-DD format`);
  }

  const [year, month, day] = dateStr.split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));

  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new BadRequestException(
      `${fieldName} must be a valid calendar date`,
    );
  }

  return dateStr;
}

/**
 * Converts a PostgreSQL `DATE` (`Date` object at UTC midnight) or `YYYY-MM-DD`
 * string into a validated `YYYY-MM-DD` local date string.
 */
export function toLocalDateString(value: Date | string): string {
  if (typeof value === 'string') {
    return validateLocalDateString(value);
  }

  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new BadRequestException('Invalid date value');
  }

  return value.toISOString().slice(0, 10);
}

/**
 * Converts a validated `YYYY-MM-DD` local calendar date into a UTC midnight `Date`
 * suitable for storing in PostgreSQL `@db.Date` columns.
 */
export function localDateToUtcMidnight(dateStr: string): Date {
  validateLocalDateString(dateStr);
  return new Date(`${dateStr}T00:00:00.000Z`);
}

/**
 * Returns today's calendar date (`YYYY-MM-DD`) in `Asia/Phnom_Penh`.
 */
export function getTodayLocalDate(now: Date = new Date()): string {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new BadRequestException('Invalid reference date');
  }
  return getPhnomPenhDateString(now);
}

/**
 * Returns weekday number for a `YYYY-MM-DD` calendar date:
 * Sunday = 0, Monday = 1, ..., Saturday = 6.
 */
export function getDayOfWeekFromLocalDate(dateStr: string): number {
  validateLocalDateString(dateStr);
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * Shifts a `YYYY-MM-DD` calendar date by `deltaDays` using pure UTC arithmetic.
 */
export function shiftLocalDate(dateStr: string, deltaDays: number): string {
  validateLocalDateString(dateStr);
  const [year, month, day] = dateStr.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

@Injectable()
export class HabitScheduleService {
  /**
   * Validates `frequency` + `scheduledDays` invariants:
   * - `DAILY` must use an empty `scheduledDays` array.
   * - `SELECTED_DAYS` must contain at least one unique integer in `0..6`.
   */
  validateAndNormalizeSchedule(
    frequency: HabitFrequency,
    scheduledDays: number[] = [],
  ): number[] {
    if (!Array.isArray(scheduledDays)) {
      throw new BadRequestException('scheduledDays must be an array');
    }

    if (frequency === HabitFrequency.DAILY) {
      if (scheduledDays.length > 0) {
        throw new BadRequestException(
          'DAILY habits must have an empty scheduledDays array',
        );
      }
      return [];
    }

    if (frequency !== HabitFrequency.SELECTED_DAYS) {
      throw new BadRequestException(
        `Invalid habit frequency: "${String(frequency)}"`,
      );
    }

    if (scheduledDays.length === 0) {
      throw new BadRequestException(
        'SELECTED_DAYS habits must include at least one weekday (0-6)',
      );
    }

    const seen = new Set<number>();
    for (const day of scheduledDays) {
      if (
        typeof day !== 'number' ||
        !Number.isInteger(day) ||
        day < 0 ||
        day > 6
      ) {
        throw new BadRequestException(
          'scheduledDays must contain integers between 0 (Sunday) and 6 (Saturday)',
        );
      }
      if (seen.has(day)) {
        throw new BadRequestException(
          `scheduledDays must not contain duplicate weekday: ${day}`,
        );
      }
      seen.add(day);
    }

    return Array.from(seen).sort((a, b) => a - b);
  }

  validateReminderTime(reminderTime?: string | null): string | null {
    if (reminderTime === undefined || reminderTime === null) {
      return null;
    }

    if (
      typeof reminderTime !== 'string' ||
      !DAILY_REMINDER_TIME_REGEX.test(reminderTime)
    ) {
      throw new BadRequestException(
        'reminderTime must be in HH:mm format (00:00 to 23:59)',
      );
    }

    return reminderTime;
  }

  validateLocalDate(dateStr: string, fieldName = 'date'): string {
    return validateLocalDateString(dateStr, fieldName);
  }

  getTodayDate(now: Date = new Date()): string {
    return getTodayLocalDate(now);
  }

  /**
   * Returns whether `habit` is scheduled on `dateStr` (`YYYY-MM-DD`).
   * Dates before `startDate` are never scheduled.
   */
  isScheduledOnDate(habit: HabitScheduleLike, dateStr: string): boolean {
    const target = validateLocalDateString(dateStr);
    const start = toLocalDateString(habit.startDate);

    if (target < start) {
      return false;
    }

    if (habit.frequency === HabitFrequency.DAILY) {
      return true;
    }

    const weekday = getDayOfWeekFromLocalDate(target);
    return habit.scheduledDays.includes(weekday);
  }

  /**
   * Returns whether `habit` should appear in the daily list for `dateStr`.
   */
  shouldAppearInTodayList(habit: HabitScheduleLike, dateStr: string): boolean {
    if (habit.archivedAt) {
      return false;
    }

    return this.isScheduledOnDate(habit, dateStr);
  }

  /**
   * Validates that a check-in is permitted for `habit` on `dateStr` relative to `now`.
   */
  validateCompletionDate(
    habit: HabitScheduleLike,
    dateStr: string,
    now: Date = new Date(),
  ): string {
    const target = validateLocalDateString(dateStr);
    const today = getTodayLocalDate(now);
    const start = toLocalDateString(habit.startDate);

    if (habit.archivedAt) {
      throw new BadRequestException(
        'Archived habits cannot receive new check-ins',
      );
    }

    if (target > today) {
      throw new BadRequestException(
        'Cannot check in for a future date',
      );
    }

    if (target < start) {
      throw new BadRequestException(
        'Cannot check in before the habit startDate',
      );
    }

    if (!this.isScheduledOnDate(habit, target)) {
      throw new BadRequestException(
        'Habit is not scheduled on the requested date',
      );
    }

    return target;
  }
}
