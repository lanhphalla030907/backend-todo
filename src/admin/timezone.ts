import { BadRequestException } from '@nestjs/common';
import { getUtcRangeForLocalDate } from '../tasks/tasks.service.js';
import type { AnalyticsRange } from './dto/admin-range-query.dto.js';

export const ADMIN_TIMEZONE = 'Asia/Phnom_Penh';

const RANGE_DAYS: Record<AnalyticsRange, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export interface RangeBounds {
  range: AnalyticsRange;
  totalDays: number;
  startDateStr: string;
  endDateStr: string;
  startUtc: Date;
  endUtc: Date;
}

export function getLocalDateString(date: Date, timeZone = ADMIN_TIMEZONE): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function shiftDateString(dateStr: string, deltaDays: number): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Inclusive local-day range ending today in Asia/Phnom_Penh, converted to
 * half-open UTC bounds [startUtc, endUtc).
 */
export function getRangeBounds(range: AnalyticsRange, now = new Date()): RangeBounds {
  if (!(range in RANGE_DAYS)) {
    throw new BadRequestException('range must be one of 7d, 30d, 90d');
  }
  const totalDays = RANGE_DAYS[range];
  const endDateStr = getLocalDateString(now, ADMIN_TIMEZONE);
  const startDateStr = shiftDateString(endDateStr, -(totalDays - 1));

  return {
    range,
    totalDays,
    startDateStr,
    endDateStr,
    startUtc: getUtcRangeForLocalDate(startDateStr, ADMIN_TIMEZONE).start,
    endUtc: getUtcRangeForLocalDate(endDateStr, ADMIN_TIMEZONE).end,
  };
}

/** Returns every local date in the inclusive range [startDateStr, endDateStr]. */
export function enumerateDates(startDateStr: string, endDateStr: string): string[] {
  const dates: string[] = [];
  let cursor = startDateStr;
  while (cursor <= endDateStr) {
    dates.push(cursor);
    cursor = shiftDateString(cursor, 1);
  }
  return dates;
}

/** Monday (YYYY-MM-DD) of the local week containing dateStr. */
export function getWeekStart(dateStr: string): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return shiftDateString(dateStr, -((weekday + 6) % 7));
}

export function getMonthKey(dateStr: string): string {
  return dateStr.slice(0, 7);
}

/** Zero-fills a continuous daily series from a map of local date -> count. */
export function buildDailySeries<K extends string>(
  startDateStr: string,
  endDateStr: string,
  counts: Map<string, number>,
  valueKey: K,
): Array<{ date: string } & Record<K, number>> {
  return enumerateDates(startDateStr, endDateStr).map((date) => ({
    date,
    [valueKey]: counts.get(date) ?? 0,
  })) as Array<{ date: string } & Record<K, number>>;
}

/** Zero-fills Monday-aligned weekly buckets overlapping the local date range. */
export function buildWeeklySeries<K extends string>(
  startDateStr: string,
  endDateStr: string,
  counts: Map<string, number>,
  valueKey: K,
): Array<{ weekStart: string } & Record<K, number>> {
  const keys = new Set<string>();
  for (const date of enumerateDates(startDateStr, endDateStr)) {
    keys.add(getWeekStart(date));
  }
  return Array.from(keys).sort().map((weekStart) => ({
    weekStart,
    [valueKey]: counts.get(weekStart) ?? 0,
  })) as Array<{ weekStart: string } & Record<K, number>>;
}

/** Zero-fills calendar-month buckets overlapping the local date range. */
export function buildMonthlySeries<K extends string>(
  startDateStr: string,
  endDateStr: string,
  counts: Map<string, number>,
  valueKey: K,
): Array<{ month: string } & Record<K, number>> {
  const keys = new Set<string>();
  for (const date of enumerateDates(startDateStr, endDateStr)) {
    keys.add(getMonthKey(date));
  }
  return Array.from(keys).sort().map((month) => ({
    month,
    [valueKey]: counts.get(month) ?? 0,
  })) as Array<{ month: string } & Record<K, number>>;
}

/** Converts raw SQL aggregate rows into a map of bucket -> integer count. */
export function countsFromRows(
  rows: Array<Record<string, unknown>>,
  bucketKey: string,
  countKey = 'count',
): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    const bucket = row[bucketKey];
    const value = row[countKey];
    if (typeof bucket === 'string') {
      map.set(bucket, Number(value) || 0);
    }
  }
  return map;
}
