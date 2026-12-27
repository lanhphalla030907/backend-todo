import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { LOCAL_DATE_REGEX } from '../../habits/habit-schedule.service.js';

export const FOCUS_STATS_RANGES = ['daily', 'weekly', 'monthly'] as const;
export type FocusStatsRange = (typeof FOCUS_STATS_RANGES)[number];

export class FocusStatsQueryDto {
  @IsOptional()
  @IsIn(FOCUS_STATS_RANGES)
  range?: FocusStatsRange = 'weekly';

  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_REGEX, {
    message: 'date must be in YYYY-MM-DD format',
  })
  date?: string;
}
