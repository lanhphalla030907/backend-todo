import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { FocusController } from './focus.controller.js';
import { FocusService } from './focus.service.js';

@Module({
  imports: [NotificationsModule],
  controllers: [FocusController],
  providers: [FocusService],
  exports: [FocusService],
})
export class FocusModule {}
