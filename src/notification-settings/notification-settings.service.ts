import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  DAILY_REMINDER_TIME_REGEX,
  DEFAULT_DAILY_REMINDER_TIME,
} from '../notifications/daily-reminder.service.js';
import { DEFAULT_FLASHCARD_REMINDER_TIME } from '../notifications/flashcard-reminder.service.js';
import { UpdateNotificationSettingsDto } from './dto/update-notification-settings.dto.js';

const TELEGRAM_LINK_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MIN_REMINDER_MINUTES = 1;
const MAX_REMINDER_MINUTES = 1440;

const NOTIFICATION_SETTING_SELECT = {
  id: true,
  telegramChatId: true,
  telegramEnabled: true,
  pushEnabled: true,
  reminderMinutesBefore: true,
  dailyReminderEnabled: true,
  dailyReminderTime: true,
  flashcardReminderEnabled: true,
  flashcardReminderTime: true,
  focusNotificationEnabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface NotificationSettingsResponse {
  id: string;
  telegramLinked: boolean;
  telegramEnabled: boolean;
  pushEnabled: boolean;
  reminderMinutesBefore: number;
  dailyReminderEnabled: boolean;
  dailyReminderTime: string;
  flashcardReminderEnabled: boolean;
  flashcardReminderTime: string;
  focusNotificationEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function hashTelegramLinkToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class NotificationSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async getSettings(userId: string) {
    const setting = await this.getOrCreateSetting(userId);

    return {
      data: this.toPublicResponse(setting),
    };
  }

  async updateSettings(userId: string, dto: UpdateNotificationSettingsDto) {
    const existing = await this.getOrCreateSetting(userId);

    const updateData: Prisma.NotificationSettingUncheckedUpdateInput = {};

    if (dto.telegramEnabled !== undefined) {
      updateData.telegramEnabled = dto.telegramEnabled;
    }

    if (dto.pushEnabled !== undefined) {
      updateData.pushEnabled = dto.pushEnabled;
    }

    if (dto.reminderMinutesBefore !== undefined) {
      if (
        !Number.isInteger(dto.reminderMinutesBefore) ||
        dto.reminderMinutesBefore < MIN_REMINDER_MINUTES ||
        dto.reminderMinutesBefore > MAX_REMINDER_MINUTES
      ) {
        throw new BadRequestException(
          `reminderMinutesBefore must be an integer between ${MIN_REMINDER_MINUTES} and ${MAX_REMINDER_MINUTES}`,
        );
      }
      updateData.reminderMinutesBefore = dto.reminderMinutesBefore;
    }

    if (dto.dailyReminderEnabled !== undefined) {
      updateData.dailyReminderEnabled = dto.dailyReminderEnabled;
    }

    if (dto.dailyReminderTime !== undefined) {
      if (!DAILY_REMINDER_TIME_REGEX.test(dto.dailyReminderTime)) {
        throw new BadRequestException(
          'dailyReminderTime must be in HH:mm format (00:00 to 23:59)',
        );
      }
      updateData.dailyReminderTime = dto.dailyReminderTime;
    }

    if (dto.flashcardReminderEnabled !== undefined) {
      updateData.flashcardReminderEnabled = dto.flashcardReminderEnabled;
    }

    if (dto.flashcardReminderTime !== undefined) {
      if (!DAILY_REMINDER_TIME_REGEX.test(dto.flashcardReminderTime)) {
        throw new BadRequestException(
          'flashcardReminderTime must be in HH:mm format (00:00 to 23:59)',
        );
      }
      updateData.flashcardReminderTime = dto.flashcardReminderTime;
    }

    if (dto.focusNotificationEnabled !== undefined) {
      updateData.focusNotificationEnabled = dto.focusNotificationEnabled;
    }

    if (Object.keys(updateData).length === 0) {
      return {
        message: 'Notification settings updated successfully',
        data: this.toPublicResponse(existing),
      };
    }

    const updated = await this.prisma.notificationSetting.update({
      where: { userId },
      data: updateData,
      select: NOTIFICATION_SETTING_SELECT,
    });

    if (
      dto.reminderMinutesBefore !== undefined &&
      dto.reminderMinutesBefore !== existing.reminderMinutesBefore
    ) {
      await this.reschedulePendingReminders(
        userId,
        dto.reminderMinutesBefore,
      );
    }

    return {
      message: 'Notification settings updated successfully',
      data: this.toPublicResponse(updated),
    };
  }

  private async reschedulePendingReminders(
    userId: string,
    reminderMinutesBefore: number,
  ): Promise<void> {
    const pendingTasks = await this.prisma.task.findMany({
      where: {
        userId,
        isDone: false,
        alertAt: null,
        scheduledAt: { gt: new Date() },
      },
      select: {
        id: true,
        scheduledAt: true,
        alertAt: true,
        isDone: true,
      },
    });

    for (const task of pendingTasks) {
      await this.notificationsService.rescheduleTaskReminder(
        userId,
        task,
        reminderMinutesBefore,
      );
    }
  }

  async generateTelegramLinkToken(userId: string) {
    await this.getOrCreateSetting(userId);

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashTelegramLinkToken(rawToken);
    const expiresAt = new Date(Date.now() + TELEGRAM_LINK_TOKEN_TTL_MS);

    await this.prisma.notificationSetting.update({
      where: { userId },
      data: {
        telegramLinkTokenHash: tokenHash,
        telegramLinkTokenExpiresAt: expiresAt,
        telegramLinkTokenUsedAt: null,
      },
      select: {
        id: true,
      },
    });

    return {
      message: 'Telegram linking token generated successfully',
      data: {
        token: rawToken,
        expiresAt,
      },
    };
  }

  async disconnectTelegram(userId: string) {
    await this.getOrCreateSetting(userId);

    const updated = await this.prisma.notificationSetting.update({
      where: { userId },
      data: {
        telegramChatId: null,
        telegramEnabled: false,
        telegramLinkTokenHash: null,
        telegramLinkTokenExpiresAt: null,
        telegramLinkTokenUsedAt: null,
      },
      select: NOTIFICATION_SETTING_SELECT,
    });

    return {
      message: 'Telegram disconnected successfully',
      data: this.toPublicResponse(updated),
    };
  }

  /**
   * Validates a single-use Telegram link token against stored hash, expiry, and usage state.
   */
  verifyTelegramLinkToken(
    record: {
      telegramLinkTokenHash: string | null;
      telegramLinkTokenExpiresAt: Date | null;
      telegramLinkTokenUsedAt: Date | null;
    },
    rawToken: string,
    now: Date = new Date(),
  ): boolean {
    if (
      !record.telegramLinkTokenHash ||
      !record.telegramLinkTokenExpiresAt ||
      record.telegramLinkTokenUsedAt
    ) {
      return false;
    }

    if (record.telegramLinkTokenExpiresAt.getTime() <= now.getTime()) {
      return false;
    }

    const candidateHash = Buffer.from(hashTelegramLinkToken(rawToken), 'hex');
    const storedHash = Buffer.from(record.telegramLinkTokenHash, 'hex');

    if (candidateHash.length !== storedHash.length) {
      return false;
    }

    return timingSafeEqual(candidateHash, storedHash);
  }

  private async getOrCreateSetting(userId: string) {
    const existing = await this.prisma.notificationSetting.findUnique({
      where: { userId },
      select: NOTIFICATION_SETTING_SELECT,
    });

    if (existing) {
      return existing;
    }

    return this.prisma.notificationSetting.create({
      data: {
        userId,
        telegramEnabled: false,
        pushEnabled: false,
        reminderMinutesBefore: 30,
        dailyReminderEnabled: true,
        dailyReminderTime: DEFAULT_DAILY_REMINDER_TIME,
        flashcardReminderEnabled: true,
        flashcardReminderTime: DEFAULT_FLASHCARD_REMINDER_TIME,
        focusNotificationEnabled: true,
      },
      select: NOTIFICATION_SETTING_SELECT,
    });
  }

  private toPublicResponse(setting: {
    id: string;
    telegramChatId: string | null;
    telegramEnabled: boolean;
    pushEnabled: boolean;
    reminderMinutesBefore: number;
    dailyReminderEnabled: boolean;
    dailyReminderTime: string;
    flashcardReminderEnabled: boolean;
    flashcardReminderTime: string;
    focusNotificationEnabled: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): NotificationSettingsResponse {
    return {
      id: setting.id,
      telegramLinked: Boolean(setting.telegramChatId),
      telegramEnabled: setting.telegramEnabled,
      pushEnabled: setting.pushEnabled,
      reminderMinutesBefore: setting.reminderMinutesBefore,
      dailyReminderEnabled: setting.dailyReminderEnabled,
      dailyReminderTime: setting.dailyReminderTime,
      flashcardReminderEnabled: setting.flashcardReminderEnabled,
      flashcardReminderTime: setting.flashcardReminderTime,
      focusNotificationEnabled: setting.focusNotificationEnabled,
      createdAt: setting.createdAt,
      updatedAt: setting.updatedAt,
    };
  }
}
