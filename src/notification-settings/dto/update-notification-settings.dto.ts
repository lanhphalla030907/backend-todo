import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { DAILY_REMINDER_TIME_REGEX } from '../../notifications/daily-reminder.service.js';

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

  @IsOptional()
  @IsBoolean({ message: 'dailyReminderEnabled must be a boolean' })
  dailyReminderEnabled?: boolean;

  @IsOptional()
  @IsString({ message: 'dailyReminderTime must be a string' })
  @Matches(DAILY_REMINDER_TIME_REGEX, {
    message: 'dailyReminderTime must be in HH:mm format (00:00 to 23:59)',
  })
  dailyReminderTime?: string;

  @IsOptional()
  @IsBoolean({ message: 'flashcardReminderEnabled must be a boolean' })
  flashcardReminderEnabled?: boolean;

  @IsOptional()
  @IsString({ message: 'flashcardReminderTime must be a string' })
  @Matches(DAILY_REMINDER_TIME_REGEX, {
    message: 'flashcardReminderTime must be in HH:mm format (00:00 to 23:59)',
  })
  flashcardReminderTime?: string;

  @IsOptional()
  @IsBoolean({ message: 'focusNotificationEnabled must be a boolean' })
  focusNotificationEnabled?: boolean;
}
