import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export const DEFAULT_FOCUS_GOAL_MINUTES = 120;
export const MIN_FOCUS_GOAL_MINUTES = 10;
export const MAX_FOCUS_GOAL_MINUTES = 720; // 12 hours

export class UpdateFocusGoalDto {
  @IsOptional()
  @IsInt({ message: 'targetMinutes must be an integer' })
  @Min(MIN_FOCUS_GOAL_MINUTES, {
    message: `targetMinutes must be at least ${MIN_FOCUS_GOAL_MINUTES}`,
  })
  @Max(MAX_FOCUS_GOAL_MINUTES, {
    message: `targetMinutes must be at most ${MAX_FOCUS_GOAL_MINUTES}`,
  })
  targetMinutes?: number;

  @IsOptional()
  @IsBoolean({ message: 'enabled must be a boolean' })
  enabled?: boolean;
}
