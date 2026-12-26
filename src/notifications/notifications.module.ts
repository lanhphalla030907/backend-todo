import { Module } from '@nestjs/common';
import { TelegramModule } from '../telegram/telegram.module.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';
import { DailyReminderProcessor } from './daily-reminder.processor.js';
import { DailyReminderService } from './daily-reminder.service.js';

@Module({
  imports: [TelegramModule],
  providers: [
    NotificationsService,
    NotificationsProcessor,
    DailyReminderService,
    DailyReminderProcessor,
  ],
  exports: [NotificationsService, DailyReminderService],
})
export class NotificationsModule {}
