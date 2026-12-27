import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  HabitCategory,
  HabitFrequency,
} from '../../generated/prisma/enums.js';
import { DAILY_REMINDER_TIME_REGEX } from '../../notifications/daily-reminder.service.js';
import { LOCAL_DATE_REGEX } from '../habit-schedule.service.js';

export const MAX_HABIT_TITLE_LENGTH = 150;
export const MAX_HABIT_DESCRIPTION_LENGTH = 1000;
export const MAX_HABIT_NOTE_LENGTH = 500;

export class CreateHabitDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'title cannot be empty' })
  @MaxLength(MAX_HABIT_TITLE_LENGTH)
  title: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(MAX_HABIT_DESCRIPTION_LENGTH)
  description?: string;

  @IsOptional()
  @IsEnum(HabitCategory)
  category?: HabitCategory;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(50)
  icon?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(30)
  color?: string;

  @IsOptional()
  @IsEnum(HabitFrequency)
  frequency?: HabitFrequency = HabitFrequency.DAILY;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  scheduledDays?: number[] = [];

  @IsOptional()
  @IsBoolean()
  reminderEnabled?: boolean = false;

  @IsOptional()
  @IsString()
  @Matches(DAILY_REMINDER_TIME_REGEX, {
    message: 'reminderTime must be in HH:mm format (00:00 to 23:59)',
  })
  reminderTime?: string;

  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_REGEX, {
    message: 'startDate must be in YYYY-MM-DD format',
  })
  startDate?: string;
}
