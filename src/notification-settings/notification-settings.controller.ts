import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { TrackActivity } from '../activity/activity.decorator.js';
import { NotificationSettingsService } from './notification-settings.service.js';
import { UpdateNotificationSettingsDto } from './dto/update-notification-settings.dto.js';

@Controller('notification-settings')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class NotificationSettingsController {
  constructor(
    private readonly notificationSettingsService: NotificationSettingsService,
  ) {}

  @Get()
  getSettings(@CurrentUser('userId') userId: string) {
    return this.notificationSettingsService.getSettings(userId);
  }

  @Patch()
  updateSettings(
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateNotificationSettingsDto,
  ) {
    return this.notificationSettingsService.updateSettings(userId, dto);
  }

  @Post('telegram/link')
  generateTelegramLinkToken(@CurrentUser('userId') userId: string) {
    return this.notificationSettingsService.generateTelegramLinkToken(userId);
  }

  @Delete('telegram')
  disconnectTelegram(@CurrentUser('userId') userId: string) {
    return this.notificationSettingsService.disconnectTelegram(userId);
  }
}
