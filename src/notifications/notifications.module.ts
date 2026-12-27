import { Module } from '@nestjs/common';
import { TelegramModule } from '../telegram/telegram.module.js';
import { HabitsModule } from '../habits/habits.module.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';
import { DailyReminderProcessor } from './daily-reminder.processor.js';
import { DailyReminderService } from './daily-reminder.service.js';
import { FlashcardReminderProcessor } from './flashcard-reminder.processor.js';
import { FlashcardReminderService } from './flashcard-reminder.service.js';
import { HabitReminderProcessor } from './habit-reminder.processor.js';
import { HabitReminderService } from './habit-reminder.service.js';
import { FocusNotificationProcessor } from './focus-notification.processor.js';
import { FocusNotificationService } from './focus-notification.service.js';

@Module({
  imports: [TelegramModule, HabitsModule],
  providers: [
    NotificationsService,
    NotificationsProcessor,
    DailyReminderService,
    DailyReminderProcessor,
    FlashcardReminderService,
    FlashcardReminderProcessor,
    HabitReminderService,
    HabitReminderProcessor,
    FocusNotificationService,
    FocusNotificationProcessor,
  ],
  exports: [
    NotificationsService,
    DailyReminderService,
    FlashcardReminderService,
    HabitReminderService,
    FocusNotificationService,
  ],
})
export class NotificationsModule {}
