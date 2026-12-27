import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  NotificationSettingsService,
  hashTelegramLinkToken,
} from './notification-settings.service.js';

const mockUserId = 'user-1';
const fixedNow = new Date('2026-12-24T15:00:00.000Z');

const baseSetting = {
  id: 'setting-1',
  telegramChatId: null,
  telegramEnabled: false,
  pushEnabled: false,
  reminderMinutesBefore: 30,
  dailyReminderEnabled: true,
  dailyReminderTime: '20:00',
  flashcardReminderEnabled: true,
  flashcardReminderTime: '09:00',
  focusNotificationEnabled: true,
  createdAt: fixedNow,
  updatedAt: fixedNow,
};

describe('NotificationSettingsService', () => {
  let service: NotificationSettingsService;
  let prisma: {
    notificationSetting: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    task: {
      findMany: ReturnType<typeof vi.fn>;
    };
  };
  let notificationsService: {
    rescheduleTaskReminder: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    prisma = {
      notificationSetting: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      task: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };

    notificationsService = {
      rescheduleTaskReminder: vi.fn().mockResolvedValue({ jobId: 'job-1' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationSettingsService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
        {
          provide: NotificationsService,
          useValue: notificationsService,
        },
      ],
    }).compile();

    service = module.get<NotificationSettingsService>(
      NotificationSettingsService,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('getSettings', () => {
    it('should create default settings if none exist', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(null);
      prisma.notificationSetting.create.mockResolvedValue(baseSetting);

      const result = await service.getSettings(mockUserId);

      expect(prisma.notificationSetting.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            userId: mockUserId,
            telegramEnabled: false,
            pushEnabled: false,
            reminderMinutesBefore: 30,
            dailyReminderEnabled: true,
            dailyReminderTime: '20:00',
            flashcardReminderEnabled: true,
            flashcardReminderTime: '09:00',
            focusNotificationEnabled: true,
          },
        }),
      );
      expect(result).toEqual({
        data: {
          id: 'setting-1',
          telegramLinked: false,
          telegramEnabled: false,
          pushEnabled: false,
          reminderMinutesBefore: 30,
          dailyReminderEnabled: true,
          dailyReminderTime: '20:00',
          flashcardReminderEnabled: true,
          flashcardReminderTime: '09:00',
          focusNotificationEnabled: true,
          createdAt: fixedNow,
          updatedAt: fixedNow,
        },
      });
      expect(result.data).not.toHaveProperty('telegramChatId');
    });

    it('should return existing settings without exposing telegramChatId', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        ...baseSetting,
        telegramChatId: '123456789',
        telegramEnabled: true,
        pushEnabled: true,
        reminderMinutesBefore: 15,
      });

      const result = await service.getSettings(mockUserId);

      expect(prisma.notificationSetting.create).not.toHaveBeenCalled();
      expect(result.data.telegramLinked).toBe(true);
      expect(result.data.telegramEnabled).toBe(true);
      expect(result.data.pushEnabled).toBe(true);
      expect(result.data.reminderMinutesBefore).toBe(15);
      expect(result.data).not.toHaveProperty('telegramChatId');
    });
  });

  describe('updateSettings', () => {
    it('should update provided notification preferences only', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(baseSetting);
      prisma.notificationSetting.update.mockResolvedValue({
        ...baseSetting,
        pushEnabled: true,
        reminderMinutesBefore: 60,
      });

      const result = await service.updateSettings(mockUserId, {
        pushEnabled: true,
        reminderMinutesBefore: 60,
      });

      expect(prisma.notificationSetting.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUserId },
          data: {
            pushEnabled: true,
            reminderMinutesBefore: 60,
          },
        }),
      );
      expect(result.message).toBe('Notification settings updated successfully');
      expect(result.data.pushEnabled).toBe(true);
      expect(result.data.reminderMinutesBefore).toBe(60);
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: mockUserId,
            isDone: false,
            alertAt: null,
          }),
        }),
      );
    });

    it('should reject invalid reminderMinutesBefore values', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(baseSetting);

      await expect(
        service.updateSettings(mockUserId, { reminderMinutesBefore: 0 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateSettings(mockUserId, { reminderMinutesBefore: 1441 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateSettings(mockUserId, { reminderMinutesBefore: 10.5 }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.notificationSetting.update).not.toHaveBeenCalled();
    });

    it('should update dailyReminderEnabled and dailyReminderTime and reject invalid HH:mm values', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(baseSetting);
      prisma.notificationSetting.update.mockResolvedValue({
        ...baseSetting,
        dailyReminderEnabled: false,
        dailyReminderTime: '21:30',
      });

      const updated = await service.updateSettings(mockUserId, {
        dailyReminderEnabled: false,
        dailyReminderTime: '21:30',
      });

      expect(updated.data.dailyReminderEnabled).toBe(false);
      expect(updated.data.dailyReminderTime).toBe('21:30');

      await expect(
        service.updateSettings(mockUserId, { dailyReminderTime: '24:00' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateSettings(mockUserId, { dailyReminderTime: '8:00' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateSettings(mockUserId, { dailyReminderTime: '20:60' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should update flashcardReminderEnabled and flashcardReminderTime independently and reject invalid HH:mm values', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(baseSetting);
      prisma.notificationSetting.update.mockResolvedValue({
        ...baseSetting,
        flashcardReminderEnabled: false,
        flashcardReminderTime: '07:45',
      });

      const updated = await service.updateSettings(mockUserId, {
        flashcardReminderEnabled: false,
        flashcardReminderTime: '07:45',
      });

      const updateArg = prisma.notificationSetting.update.mock.calls[0][0];
      expect(updateArg.where).toEqual({ userId: mockUserId });
      expect(updateArg.data).toEqual({
        flashcardReminderEnabled: false,
        flashcardReminderTime: '07:45',
      });
      expect(updateArg.data).not.toHaveProperty('dailyReminderEnabled');
      expect(updateArg.data).not.toHaveProperty('dailyReminderTime');
      expect(updated.data.flashcardReminderEnabled).toBe(false);
      expect(updated.data.flashcardReminderTime).toBe('07:45');
      expect(updated.data.dailyReminderEnabled).toBe(true);
      expect(updated.data.dailyReminderTime).toBe('20:00');

      await expect(
        service.updateSettings(mockUserId, { flashcardReminderTime: '24:00' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateSettings(mockUserId, { flashcardReminderTime: '9:00' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateSettings(mockUserId, { flashcardReminderTime: '09:60' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should never allow setting telegramChatId directly', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(baseSetting);
      prisma.notificationSetting.update.mockResolvedValue({
        ...baseSetting,
        telegramEnabled: true,
      });

      await service.updateSettings(mockUserId, {
        telegramEnabled: true,
        ...({ telegramChatId: 'spoofed-chat-id' } as object),
      });

      const updateArg = prisma.notificationSetting.update.mock.calls[0][0];
      expect(updateArg.data).not.toHaveProperty('telegramChatId');
      expect(updateArg.data).toEqual({ telegramEnabled: true });
    });
  });

  describe('generateTelegramLinkToken', () => {
    it('should generate a cryptographically secure token, store only its hash, and expire in 10 minutes', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(baseSetting);
      prisma.notificationSetting.update.mockResolvedValue({ id: 'setting-1' });

      const result = await service.generateTelegramLinkToken(mockUserId);

      const expectedExpiry = new Date(fixedNow.getTime() + 10 * 60 * 1000);
      expect(result.data.token).toBeTypeOf('string');
      expect(result.data.token.length).toBeGreaterThanOrEqual(32);
      expect(result.data.expiresAt).toEqual(expectedExpiry);
      expect(result.data).not.toHaveProperty('telegramChatId');
      expect(result.data).not.toHaveProperty('telegramLinkTokenHash');

      const updateCall = prisma.notificationSetting.update.mock.calls[0][0];
      expect(updateCall.where).toEqual({ userId: mockUserId });
      expect(updateCall.data.telegramLinkTokenHash).toBe(
        hashTelegramLinkToken(result.data.token),
      );
      expect(updateCall.data.telegramLinkTokenHash).not.toBe(result.data.token);
      expect(updateCall.data.telegramLinkTokenExpiresAt).toEqual(expectedExpiry);
      expect(updateCall.data.telegramLinkTokenUsedAt).toBeNull();
    });

    it('should validate active token and reject expired or used tokens', () => {
      const rawToken = 'valid-secret-token';
      const tokenHash = hashTelegramLinkToken(rawToken);
      const validExpiry = new Date(fixedNow.getTime() + 10 * 60 * 1000);

      expect(
        service.verifyTelegramLinkToken(
          {
            telegramLinkTokenHash: tokenHash,
            telegramLinkTokenExpiresAt: validExpiry,
            telegramLinkTokenUsedAt: null,
          },
          rawToken,
          fixedNow,
        ),
      ).toBe(true);

      // Expired token
      expect(
        service.verifyTelegramLinkToken(
          {
            telegramLinkTokenHash: tokenHash,
            telegramLinkTokenExpiresAt: validExpiry,
            telegramLinkTokenUsedAt: null,
          },
          rawToken,
          new Date(fixedNow.getTime() + 10 * 60 * 1000 + 1),
        ),
      ).toBe(false);

      // Already consumed token
      expect(
        service.verifyTelegramLinkToken(
          {
            telegramLinkTokenHash: tokenHash,
            telegramLinkTokenExpiresAt: validExpiry,
            telegramLinkTokenUsedAt: fixedNow,
          },
          rawToken,
          fixedNow,
        ),
      ).toBe(false);

      // Wrong token
      expect(
        service.verifyTelegramLinkToken(
          {
            telegramLinkTokenHash: tokenHash,
            telegramLinkTokenExpiresAt: validExpiry,
            telegramLinkTokenUsedAt: null,
          },
          'wrong-token',
          fixedNow,
        ),
      ).toBe(false);
    });
  });

  describe('disconnectTelegram', () => {
    it('should clear Telegram chat info and token fields, disable telegram, and preserve pushEnabled and reminderMinutesBefore', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        ...baseSetting,
        telegramChatId: '123456789',
        telegramEnabled: true,
        pushEnabled: true,
        reminderMinutesBefore: 15,
      });
      prisma.notificationSetting.update.mockResolvedValue({
        ...baseSetting,
        telegramChatId: null,
        telegramEnabled: false,
        pushEnabled: true,
        reminderMinutesBefore: 15,
      });

      const result = await service.disconnectTelegram(mockUserId);

      const updateCall = prisma.notificationSetting.update.mock.calls[0][0];
      expect(updateCall.where).toEqual({ userId: mockUserId });
      expect(updateCall.data).toEqual({
        telegramChatId: null,
        telegramEnabled: false,
        telegramLinkTokenHash: null,
        telegramLinkTokenExpiresAt: null,
        telegramLinkTokenUsedAt: null,
      });
      expect(updateCall.data).not.toHaveProperty('pushEnabled');
      expect(updateCall.data).not.toHaveProperty('reminderMinutesBefore');

      expect(result.message).toBe('Telegram disconnected successfully');
      expect(result.data.telegramLinked).toBe(false);
      expect(result.data.telegramEnabled).toBe(false);
      expect(result.data.pushEnabled).toBe(true);
      expect(result.data.reminderMinutesBefore).toBe(15);
      expect(result.data).not.toHaveProperty('telegramChatId');
    });
  });

  describe('user data isolation', () => {
    it('should scope all database queries to the authenticated userId', async () => {
      const targetUserId = 'isolated-user-99';
      prisma.notificationSetting.findUnique.mockResolvedValue(baseSetting);
      prisma.notificationSetting.update.mockResolvedValue(baseSetting);

      await service.getSettings(targetUserId);
      await service.updateSettings(targetUserId, { pushEnabled: true });
      await service.generateTelegramLinkToken(targetUserId);
      await service.disconnectTelegram(targetUserId);

      for (const call of prisma.notificationSetting.findUnique.mock.calls) {
        expect(call[0].where.userId).toBe(targetUserId);
      }
      for (const call of prisma.notificationSetting.update.mock.calls) {
        expect(call[0].where.userId).toBe(targetUserId);
      }
    });
  });
});
