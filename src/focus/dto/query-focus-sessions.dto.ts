import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  FocusSessionMode,
  FocusSessionStatus,
  FocusSessionType,
} from '../../generated/prisma/enums.js';
import { LOCAL_DATE_REGEX } from '../../habits/habit-schedule.service.js';

export class QueryFocusSessionsDto {
  @IsOptional()
  @IsEnum(FocusSessionType)
  type?: FocusSessionType;

  @IsOptional()
  @IsEnum(FocusSessionStatus)
  status?: FocusSessionStatus;

  @IsOptional()
  @IsEnum(FocusSessionMode)
  mode?: FocusSessionMode;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  taskId?: string;

  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_REGEX, {
    message: 'startDate must be in YYYY-MM-DD format',
  })
  startDate?: string;

  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_REGEX, {
    message: 'endDate must be in YYYY-MM-DD format',
  })
  endDate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
