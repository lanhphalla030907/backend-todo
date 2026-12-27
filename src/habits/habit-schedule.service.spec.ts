import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { HabitFrequency } from '../generated/prisma/enums.js';
import {
  HabitScheduleService,
  getDayOfWeekFromLocalDate,
  getTodayLocalDate,
} from './habit-schedule.service.js';

describe('HabitScheduleService', () => {
  const service = new HabitScheduleService();

  it('validates DAILY schedule requires empty scheduledDays', () => {
    expect(
      service.validateAndNormalizeSchedule(HabitFrequency.DAILY, []),
    ).toEqual([]);
    expect(() =>
      service.validateAndNormalizeSchedule(HabitFrequency.DAILY, [1]),
    ).toThrow(BadRequestException);
  });

  it('validates and sorts SELECTED_DAYS schedule and rejects duplicates/out-of-range', () => {
    expect(
      service.validateAndNormalizeSchedule(
        HabitFrequency.SELECTED_DAYS,
        [5, 1, 3],
      ),
    ).toEqual([1, 3, 5]);

    expect(() =>
      service.validateAndNormalizeSchedule(HabitFrequency.SELECTED_DAYS, []),
    ).toThrow(BadRequestException);

    expect(() =>
      service.validateAndNormalizeSchedule(
        HabitFrequency.SELECTED_DAYS,
        [1, 1],
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      service.validateAndNormalizeSchedule(HabitFrequency.SELECTED_DAYS, [7]),
    ).toThrow(BadRequestException);

    expect(() =>
      service.validateAndNormalizeSchedule(HabitFrequency.SELECTED_DAYS, [-1]),
    ).toThrow(BadRequestException);
  });

  it('handles Sunday/Monday weekday boundaries accurately (0=Sun, 1=Mon)', () => {
    // 2026-12-27 is Sunday, 2026-12-28 is Monday
    expect(getDayOfWeekFromLocalDate('2026-12-27')).toBe(0);
    expect(getDayOfWeekFromLocalDate('2026-12-28')).toBe(1);

    const sundayMonday = {
      frequency: HabitFrequency.SELECTED_DAYS,
      scheduledDays: [0, 1],
      startDate: '2026-12-01',
    };
    expect(service.isScheduledOnDate(sundayMonday, '2026-12-27')).toBe(true);
    expect(service.isScheduledOnDate(sundayMonday, '2026-12-28')).toBe(true);
    expect(service.isScheduledOnDate(sundayMonday, '2026-12-29')).toBe(false);
  });

  it('respects startDate, archived status, and Asia/Phnom_Penh timezone boundary', () => {
    // 2026-12-31T17:00:00Z = 2027-01-01 00:00:00 Asia/Phnom_Penh
    const localNewYear = new Date('2026-12-31T17:00:00.000Z');
    expect(getTodayLocalDate(localNewYear)).toBe('2027-01-01');

    const habit = {
      frequency: HabitFrequency.DAILY,
      scheduledDays: [],
      startDate: '2026-12-28',
      archivedAt: null,
    };

    expect(service.isScheduledOnDate(habit, '2026-12-27')).toBe(false);
    expect(service.shouldAppearInTodayList(habit, '2026-12-28')).toBe(true);
    expect(
      service.shouldAppearInTodayList(
        { ...habit, archivedAt: new Date('2026-12-29T00:00:00.000Z') },
        '2026-12-30',
      ),
    ).toBe(false);
  });

  it('validates completion dates against archived, future, startDate, and schedule rules', () => {
    const now = new Date('2026-12-27T03:00:00.000Z'); // 2026-12-27 10:00 local
    const habit = {
      frequency: HabitFrequency.SELECTED_DAYS,
      scheduledDays: [0, 3], // Sun, Wed
      startDate: '2026-12-20',
      archivedAt: null,
    };

    expect(service.validateCompletionDate(habit, '2026-12-27', now)).toBe(
      '2026-12-27',
    );
    expect(() =>
      service.validateCompletionDate(habit, '2026-12-28', now),
    ).toThrow(BadRequestException); // future
    expect(() =>
      service.validateCompletionDate(habit, '2026-12-19', now),
    ).toThrow(BadRequestException); // before startDate
    expect(() =>
      service.validateCompletionDate(habit, '2026-12-26', now),
    ).toThrow(BadRequestException); // Saturday (unscheduled)
    expect(() =>
      service.validateCompletionDate(
        { ...habit, archivedAt: now },
        '2026-12-27',
        now,
      ),
    ).toThrow(BadRequestException); // archived
  });

  it('validates reminderTime format and invalid calendar dates', () => {
    expect(service.validateReminderTime('07:30')).toBe('07:30');
    expect(service.validateReminderTime(null)).toBeNull();
    expect(() => service.validateReminderTime('24:00')).toThrow(
      BadRequestException,
    );
    expect(() => service.validateReminderTime('7:30')).toThrow(
      BadRequestException,
    );
    expect(() => service.validateLocalDate('2026-02-30')).toThrow(
      BadRequestException,
    );
  });
});
