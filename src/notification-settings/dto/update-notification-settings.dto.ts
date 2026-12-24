import {
  IsBoolean,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

export class UpdateNotificationSettingsDto {
  @IsOptional()
  @IsBoolean({ message: 'telegramEnabled must be a boolean' })
  telegramEnabled?: boolean;

  @IsOptional()
  @IsBoolean({ message: 'pushEnabled must be a boolean' })
  pushEnabled?: boolean;

  @IsOptional()
  @IsInt({ message: 'reminderMinutesBefore must be an integer' })
  @Min(1, { message: 'reminderMinutesBefore must be at least 1' })
  @Max(1440, { message: 'reminderMinutesBefore must be at most 1440' })
  reminderMinutesBefore?: number;
}
