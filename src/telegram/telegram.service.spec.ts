import { UnauthorizedException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelegramService } from './telegram.service.js';

const fixedNow = new Date('2026-12-24T15:00:00.000Z');
const rawToken = 'secure-random-link-token-12345';
const tokenHash = createHash('sha256').update(rawToken).digest('hex');

describe('TelegramService', () => {
  let service: TelegramService;
  let prisma: {
    notificationSetting: {
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };
  let fetchMock: ReturnType<typeof vi.fn>;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
    process.env.TELEGRAM_BOT_USERNAME = 'tomorrow_test_bot';
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-webhook-secret';

    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
    });
    vi.stubGlobal('fetch', fetchMock);

    prisma = {
      notificationSetting: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        updateMany: vi.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TelegramService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<TelegramService>(TelegramService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.env = { ...originalEnv };
  });

  describe('verifyWebhookSecret', () => {
    it('should accept the matching secret token header', () => {
      expect(() =>
        service.verifyWebhookSecret('test-webhook-secret'),
      ).not.toThrow();
    });

    it('should reject missing or invalid webhook secrets', () => {
      expect(() => service.verifyWebhookSecret(undefined)).toThrow(
        UnauthorizedException,
      );
      expect(() => service.verifyWebhookSecret('wrong-secret')).toThrow(
        UnauthorizedException,
      );
      delete process.env.TELEGRAM_WEBHOOK_SECRET;
      expect(() => service.verifyWebhookSecret('test-webhook-secret')).toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('handleWebhookUpdate', () => {
    it('should link Telegram chat ID for a valid token and send confirmation', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        id: 'setting-1',
        userId: 'user-1',
        telegramLinkTokenExpiresAt: new Date(fixedNow.getTime() + 10 * 60 * 1000),
        telegramLinkTokenUsedAt: null,
      });
      prisma.notificationSetting.findFirst.mockResolvedValue(null);
      prisma.notificationSetting.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.handleWebhookUpdate({
        update_id: 1001,
        message: {
          chat: { id: 987654321 },
          text: `/start ${rawToken}`,
        },
      });

      expect(prisma.notificationSetting.findUnique).toHaveBeenCalledWith({
        where: { telegramLinkTokenHash: tokenHash },
        select: {
          id: true,
          userId: true,
          telegramLinkTokenExpiresAt: true,
          telegramLinkTokenUsedAt: true,
        },
      });
      expect(prisma.notificationSetting.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'setting-1',
          telegramLinkTokenHash: tokenHash,
          telegramLinkTokenUsedAt: null,
          telegramLinkTokenExpiresAt: { gt: fixedNow },
        },
        data: {
          telegramChatId: '987654321',
          telegramEnabled: true,
          telegramLinkTokenUsedAt: fixedNow,
        },
      });
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.telegram.org/bottest-bot-token/sendMessage',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('987654321'),
        }),
      );
      expect(result).toEqual({ ok: true, status: 'linked' });
    });

    it('should reject an invalid token without updating settings', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue(null);

      const result = await service.handleWebhookUpdate({
        update_id: 1002,
        message: {
          chat: { id: 111 },
          text: '/start invalid-token',
        },
      });

      expect(prisma.notificationSetting.updateMany).not.toHaveBeenCalled();
      expect(result).toEqual({ ok: true, status: 'invalid_token' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('should reject an expired token', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        id: 'setting-1',
        userId: 'user-1',
        telegramLinkTokenExpiresAt: new Date(fixedNow.getTime() - 1000),
        telegramLinkTokenUsedAt: null,
      });

      const result = await service.handleWebhookUpdate({
        update_id: 1003,
        message: {
          chat: { id: 111 },
          text: `/start ${rawToken}`,
        },
      });

      expect(prisma.notificationSetting.updateMany).not.toHaveBeenCalled();
      expect(result).toEqual({ ok: true, status: 'expired_token' });
    });

    it('should reject an already-used token', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        id: 'setting-1',
        userId: 'user-1',
        telegramLinkTokenExpiresAt: new Date(fixedNow.getTime() + 60_000),
        telegramLinkTokenUsedAt: new Date(fixedNow.getTime() - 5000),
      });

      const result = await service.handleWebhookUpdate({
        update_id: 1004,
        message: {
          chat: { id: 111 },
          text: `/start ${rawToken}`,
        },
      });

      expect(prisma.notificationSetting.updateMany).not.toHaveBeenCalled();
      expect(result).toEqual({ ok: true, status: 'token_already_used' });
    });

    it('should handle atomic race condition when token is consumed concurrently', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        id: 'setting-1',
        userId: 'user-1',
        telegramLinkTokenExpiresAt: new Date(fixedNow.getTime() + 60_000),
        telegramLinkTokenUsedAt: null,
      });
      prisma.notificationSetting.findFirst.mockResolvedValue(null);
      prisma.notificationSetting.updateMany.mockResolvedValue({ count: 0 });

      const result = await service.handleWebhookUpdate({
        update_id: 1005,
        message: {
          chat: { id: 111 },
          text: `/start ${rawToken}`,
        },
      });

      expect(result).toEqual({ ok: true, status: 'token_already_used' });
    });

    it('should prevent linking a Telegram chat already linked to another user', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        id: 'setting-1',
        userId: 'user-1',
        telegramLinkTokenExpiresAt: new Date(fixedNow.getTime() + 60_000),
        telegramLinkTokenUsedAt: null,
      });
      prisma.notificationSetting.findFirst.mockResolvedValue({
        id: 'setting-other-user',
      });

      const result = await service.handleWebhookUpdate({
        update_id: 1006,
        message: {
          chat: { id: 987654321 },
          text: `/start ${rawToken}`,
        },
      });

      expect(prisma.notificationSetting.updateMany).not.toHaveBeenCalled();
      expect(result).toEqual({ ok: true, status: 'chat_already_linked' });
    });

    it('should safely ignore duplicate webhook update_id', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        id: 'setting-1',
        userId: 'user-1',
        telegramLinkTokenExpiresAt: new Date(fixedNow.getTime() + 60_000),
        telegramLinkTokenUsedAt: null,
      });
      prisma.notificationSetting.findFirst.mockResolvedValue(null);
      prisma.notificationSetting.updateMany.mockResolvedValue({ count: 1 });

      const update = {
        update_id: 2001,
        message: {
          chat: { id: 987654321 },
          text: `/start ${rawToken}`,
        },
      };

      const first = await service.handleWebhookUpdate(update);
      const second = await service.handleWebhookUpdate(update);

      expect(first).toEqual({ ok: true, status: 'linked' });
      expect(second).toEqual({ ok: true, status: 'duplicate' });
      expect(prisma.notificationSetting.findUnique).toHaveBeenCalledTimes(1);
    });

    it('should handle Telegram API failures gracefully without throwing', async () => {
      fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });

      const sent = await service.sendMessage('987654321', 'Hello');
      expect(sent).toBe(false);

      fetchMock.mockRejectedValueOnce(new Error('Network down'));
      const sentAfterThrow = await service.sendMessage('987654321', 'Hello');
      expect(sentAfterThrow).toBe(false);
    });

    it('should handle /start without token with instructions', async () => {
      const result = await service.handleWebhookUpdate({
        update_id: 3001,
        message: {
          chat: { id: 12345 },
          text: '/start',
        },
      });

      expect(result).toEqual({ ok: true, status: 'start_without_token' });
      expect(prisma.notificationSetting.findUnique).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
