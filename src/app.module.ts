import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { TasksModule } from './tasks/tasks.module.js';
import { NotesModule } from './notes/notes.module.js';
import { FlashcardsModule } from './flashcards/flashcards.module.js';
import { HabitsModule } from './habits/habits.module.js';
import { FocusModule } from './focus/focus.module.js';
import { WeeklyReviewModule } from './weekly-review/weekly-review.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { CalendarModule } from './calendar/calendar.module.js';
import { NotificationSettingsModule } from './notification-settings/notification-settings.module.js';
import { TelegramModule } from './telegram/telegram.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ActivityModule } from './activity/activity.module.js';
import { AdminModule } from './admin/admin.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';

@Module({
  imports: [
    PrismaModule,
    AuthModule,
    TasksModule,
    NotesModule,
    FlashcardsModule,
    HabitsModule,
    FocusModule,
    WeeklyReviewModule,
    DashboardModule,
    CalendarModule,
    NotificationSettingsModule,
    TelegramModule,
    NotificationsModule,
    ActivityModule,
    AdminModule,
    RateLimitModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
