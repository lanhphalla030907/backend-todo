import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  FocusSessionMode,
  FocusSessionType,
} from '../../generated/prisma/enums.js';

export const MIN_SESSION_DURATION_SECONDS = 60; // 1 minute
export const MAX_SESSION_DURATION_SECONDS = 14400; // 4 hours

export class StartFocusSessionDto {
  @IsOptional()
  @IsEnum(FocusSessionType)
  type?: FocusSessionType = FocusSessionType.FOCUS;

  @IsOptional()
  @IsEnum(FocusSessionMode)
  mode?: FocusSessionMode = FocusSessionMode.POMODORO;

  @IsInt({ message: 'plannedDurationSeconds must be an integer' })
  @Min(MIN_SESSION_DURATION_SECONDS, {
    message: `plannedDurationSeconds must be at least ${MIN_SESSION_DURATION_SECONDS}`,
  })
  @Max(MAX_SESSION_DURATION_SECONDS, {
    message: `plannedDurationSeconds must be at most ${MAX_SESSION_DURATION_SECONDS}`,
  })
  plannedDurationSeconds: number;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'taskId cannot be empty' })
  @MaxLength(100)
  taskId?: string;
}
