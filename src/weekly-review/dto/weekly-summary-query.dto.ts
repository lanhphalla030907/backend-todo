import { IsOptional, IsString, Matches } from 'class-validator';
import { LOCAL_DATE_REGEX } from '../../habits/habit-schedule.service.js';

export class WeeklySummaryQueryDto {
  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_REGEX, {
    message: 'weekStart must be in YYYY-MM-DD format',
  })
  weekStart?: string;
}
