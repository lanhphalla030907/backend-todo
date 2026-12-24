import { Module } from '@nestjs/common';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { TasksModule } from './tasks/tasks.module.js';
import { NotesModule } from './notes/notes.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { CalendarModule } from './calendar/calendar.module.js';
import { NotificationSettingsModule } from './notification-settings/notification-settings.module.js';
import { TelegramModule } from './telegram/telegram.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ObserveModule.forRoot({
      appKey: 'YOUR_APP_KEY',
      appSecret: 'YOUR_APP_SECRET',
      serviceId: 'backend',
    }),
    PrismaModule,
    AuthModule,
    TasksModule,
    NotesModule,
    DashboardModule,
    CalendarModule,
    NotificationSettingsModule,
    TelegramModule,
    NotificationsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}