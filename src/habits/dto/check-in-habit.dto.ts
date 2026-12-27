import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { LOCAL_DATE_REGEX } from '../habit-schedule.service.js';
import { MAX_HABIT_NOTE_LENGTH } from './create-habit.dto.js';

export class CheckInHabitDto {
  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_REGEX, {
    message: 'date must be in YYYY-MM-DD format',
  })
  date?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(MAX_HABIT_NOTE_LENGTH)
  note?: string;
}

export class HabitDateQueryDto {
  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_REGEX, {
    message: 'date must be in YYYY-MM-DD format',
  })
  date?: string;
}
