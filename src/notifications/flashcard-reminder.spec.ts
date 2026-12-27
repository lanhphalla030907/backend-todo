import { describe, expect, it, vi, beforeEach } from 'vitest';
import { FlashcardState } from '../generated/prisma/enums.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { TelegramService } from '../telegram/telegram.service.js';
import { CLAIM_IN_PROGRESS_PREFIX } from './daily-reminder.processor.js';
import {
  buildFlashcardReminderJobId,
  formatFlashcardDailyReminderMessage,
  sanitizeReminderError,
  type FlashcardReminderService,
} from './flashcard-reminder.service.js';
import { FlashcardReminderProcessor } from './flashcard-reminder.processor.js';

// 2026-12-27 09:00:00 Asia/Phnom_Penh (UTC+7) = 2026-12-27T02:00:00.000Z
const FIXED_NINE_AM = new Date('2026-12-27T02:00:00.000Z');
const USER_ID = 'user-1';
const CHAT_ID = '123456789';
const LOCAL_DATE = '2026-12-27';

function createPrismaMock() {
  return {
    notificationSetting: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    flashcard: {
      groupBy: vi.fn(),
    },
    flashcardReminderLog: {
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    notificationLog: {
      create: vi.fn(),
    },
  };
}

function makeUniqueError() {
  return Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
  });
}

describe('Flashcard daily reminders', () => {
  let prisma: ReturnType<typeof createPrismaMock>;
  let telegram: { sendMessage: ReturnType<typeof vi.fn> };
  let service: { enqueueUserFlashcardReminder: ReturnType<typeof vi.fn> };
  let processor: FlashcardReminderProcessor;

  beforeEach(() => {
    prisma = createPrismaMock();
    telegram = { sendMessage: vi.fn() };
    service = {
      enqueueUserFlashcardReminder: vi.fn().mockResolvedValue({ jobId: 'j1' }),
    };

    processor = new FlashcardReminderProcessor(
      prisma as unknown as PrismaService,
      telegram as unknown as TelegramService,
      service as unknown as FlashcardReminderService,
    );
  });

  describe('message formatting and helpers', () => {
    it('formats message with accurate counts and singular/plural wording', () => {
      const plural = formatFlashcardDailyReminderMessage({
        newCount: 4,
        learningCount: 3,
        reviewCount: 5,
      });

      expect(plural).toContain('📚 Tomorrow — Flashcard Review');
      expect(plural).toContain('You have 12 cards waiting for review.');
      expect(plural).toContain('• New: 4');
      expect(plural).toContain('• Learning: 3');
      expect(plural).toContain('• Review: 5');
      expect(plural).toContain('Open Tomorrow to start reviewing.');

      const singular = formatFlashcardDailyReminderMessage({
        newCount: 0,
        learningCount: 1,
        reviewCount: 0,
      });
      expect(singular).toContain('You have 1 card waiting for review.');
    });

    it('builds deterministic per-user per-day job IDs', () => {
      expect(buildFlashcardReminderJobId('u1', '2026-12-27', '09:00')).toBe(
        'flashcard-reminder-u1-2026-12-27-0900',
      );
    });

    it('sanitizes and bounds error messages', () => {
      expect(sanitizeReminderError('err\n\tline\x00')).toBe('err line');
      expect(sanitizeReminderError('a'.repeat(400)).length).toBe(300);
      expect(sanitizeReminderError('   ')).toBe('Telegram delivery failed');
    });
  });

  describe('processTick', () => {
    it('queries eligible users matching Asia/Phnom_Penh HH:mm in bounded batches', async () => {
      const batch1 = Array.from({ length: 100 }, (_, i) => ({
        id: `s-${String(i).padStart(3, '0')}`,
        userId: `u-${i}`,
      }));
      const batch2 = [{ id: 's-100', userId: 'u-100' }];

      prisma.notificationSetting.findMany
        .mockResolvedValueOnce(batch1)
        .mockResolvedValueOnce(batch2);

      const result = await processor.processTick(FIXED_NINE_AM);

      expect(prisma.notificationSetting.findMany).toHaveBeenNthCalledWith(1, {
        where: {
          telegramEnabled: true,
          telegramChatId: { not: null },
          flashcardReminderEnabled: true,
          flashcardReminderTime: '09:00',
        },
        orderBy: { id: 'asc' },
        take: 100,
        select: { id: true, userId: true },
      });
      expect(prisma.notificationSetting.findMany).toHaveBeenNthCalledWith(2, {
        where: {
          telegramEnabled: true,
          telegramChatId: { not: null },
          flashcardReminderEnabled: true,
          flashcardReminderTime: '09:00',
        },
        orderBy: { id: 'asc' },
        take: 100,
        skip: 1,
        cursor: { id: 's-099' },
        select: { id: true, userId: true },
      });
      expect(service.enqueueUserFlashcardReminder).toHaveBeenCalledTimes(101);
      expect(result).toEqual({ status: 'tick_completed', enqueuedCount: 101 });
    });

    it('uses Asia/Phnom_Penh date across UTC midnight boundary', async () => {
      // 2026-12-31T17:00:00.000Z = 2027-01-01 00:00:00 Asia/Phnom_Penh
      const localMidnight = new Date('2026-12-31T17:00:00.000Z');
      prisma.notificationSetting.findMany.mockResolvedValueOnce([
        { id: 's-1', userId: 'u-1' },
      ]);

      await processor.processTick(localMidnight);

      expect(service.enqueueUserFlashcardReminder).toHaveBeenCalledWith(
        'u-1',
        '2027-01-01',
        '00:00',
      );
    });

    it('continues enqueuing other users if one enqueue fails', async () => {
      prisma.notificationSetting.findMany.mockResolvedValueOnce([
        { id: 's-1', userId: 'u-1' },
        { id: 's-2', userId: 'u-2' },
      ]);
      service.enqueueUserFlashcardReminder
        .mockRejectedValueOnce(new Error('Redis blip'))
        .mockResolvedValueOnce({ jobId: 'j2' });

      const result = await processor.processTick(FIXED_NINE_AM);

      expect(result).toEqual({ status: 'tick_completed', enqueuedCount: 1 });
    });
  });

  describe('processUserFlashcardReminder', () => {
    it('skips when flashcard reminders are disabled', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: false,
      });

      const result = await processor.processUserFlashcardReminder(
        USER_ID,
        LOCAL_DATE,
        FIXED_NINE_AM,
      );

      expect(result).toEqual({ status: 'skipped_disabled' });
      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });

    it('skips when Telegram is disabled or not linked', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValueOnce({
        telegramEnabled: false,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      expect(
        await processor.processUserFlashcardReminder(
          USER_ID,
          LOCAL_DATE,
          FIXED_NINE_AM,
        ),
      ).toEqual({ status: 'skipped_telegram_disabled' });

      prisma.notificationSetting.findUnique.mockResolvedValueOnce({
        telegramEnabled: true,
        telegramChatId: null,
        flashcardReminderEnabled: true,
      });
      expect(
        await processor.processUserFlashcardReminder(
          USER_ID,
          LOCAL_DATE,
          FIXED_NINE_AM,
        ),
      ).toEqual({ status: 'skipped_telegram_not_linked' });
      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });

    it('skips when already SENT for this user and localDate', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue({
        status: 'SENT',
        error: null,
        leaseExpiresAt: null,
      });

      const result = await processor.processUserFlashcardReminder(
        USER_ID,
        LOCAL_DATE,
        FIXED_NINE_AM,
      );

      expect(result).toEqual({ status: 'skipped_duplicate' });
      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });

    it('skips when an active IN_PROGRESS lease is held by another worker', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue({
        status: 'FAILED',
        error: `${CLAIM_IN_PROGRESS_PREFIX}:other-worker`,
        leaseExpiresAt: new Date(FIXED_NINE_AM.getTime() + 60_000),
      });

      const result = await processor.processUserFlashcardReminder(
        USER_ID,
        LOCAL_DATE,
        FIXED_NINE_AM,
      );

      expect(result).toEqual({ status: 'skipped_duplicate' });
      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });

    it('skips without sending or creating a log when due count is zero', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue(null);
      prisma.flashcard.groupBy.mockResolvedValue([]);

      const result = await processor.processUserFlashcardReminder(
        USER_ID,
        LOCAL_DATE,
        FIXED_NINE_AM,
      );

      expect(result).toEqual({ status: 'skipped_no_due_cards', dueCount: 0 });
      expect(prisma.flashcardReminderLog.create).not.toHaveBeenCalled();
      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });

    it('claims slot, sends Telegram with accurate counts, and marks SENT with fencing token', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue(null);
      prisma.flashcard.groupBy.mockResolvedValue([
        { state: FlashcardState.NEW, _count: { _all: 4 } },
        { state: FlashcardState.LEARNING, _count: { _all: 3 } },
        { state: FlashcardState.REVIEW, _count: { _all: 5 } },
      ]);
      prisma.flashcardReminderLog.create.mockResolvedValue({ id: 'rl-1' });
      prisma.flashcardReminderLog.updateMany.mockResolvedValue({ count: 1 });
      prisma.notificationLog.create.mockResolvedValue({ id: 'nl-1' });
      telegram.sendMessage.mockResolvedValue(true);

      const result = await processor.processUserFlashcardReminder(
        USER_ID,
        LOCAL_DATE,
        FIXED_NINE_AM,
      );

      expect(result).toEqual({ status: 'sent', dueCount: 12 });
      expect(prisma.flashcard.groupBy).toHaveBeenCalledWith({
        by: ['state'],
        where: { userId: USER_ID, dueAt: { lte: FIXED_NINE_AM } },
        _count: { _all: true },
      });

      const createdClaimToken =
        prisma.flashcardReminderLog.create.mock.calls[0]?.[0]?.data?.error;
      expect(createdClaimToken).toMatch(/^IN_PROGRESS:/);

      expect(prisma.flashcardReminderLog.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: USER_ID,
            localDate: LOCAL_DATE,
            status: 'FAILED',
            error: createdClaimToken,
          },
          data: expect.objectContaining({
            status: 'SENT',
            dueCount: 12,
            leaseExpiresAt: null,
            error: null,
          }),
        }),
      );
      expect(prisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: USER_ID,
            channel: 'TELEGRAM',
            status: 'SENT',
          }),
        }),
      );
    });

    it('skips when concurrent claim fails P2002 and reclaim returns 0', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue(null);
      prisma.flashcard.groupBy.mockResolvedValue([
        { state: FlashcardState.NEW, _count: { _all: 2 } },
      ]);
      prisma.flashcardReminderLog.create.mockRejectedValue(makeUniqueError());
      prisma.flashcardReminderLog.updateMany.mockResolvedValue({ count: 0 });

      const result = await processor.processUserFlashcardReminder(
        USER_ID,
        LOCAL_DATE,
        FIXED_NINE_AM,
      );

      expect(result).toEqual({ status: 'skipped_duplicate' });
      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });

    it('reclaims an expired IN_PROGRESS lease and sends reminder', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue({
        status: 'FAILED',
        error: `${CLAIM_IN_PROGRESS_PREFIX}:crashed-worker`,
        leaseExpiresAt: new Date(FIXED_NINE_AM.getTime() - 1000),
      });
      prisma.flashcard.groupBy.mockResolvedValue([
        { state: FlashcardState.REVIEW, _count: { _all: 3 } },
      ]);
      prisma.flashcardReminderLog.create.mockRejectedValue(makeUniqueError());
      prisma.flashcardReminderLog.updateMany
        .mockResolvedValueOnce({ count: 1 }) // reclaim
        .mockResolvedValueOnce({ count: 1 }); // mark SENT
      prisma.notificationLog.create.mockResolvedValue({ id: 'nl-1' });
      telegram.sendMessage.mockResolvedValue(true);

      const result = await processor.processUserFlashcardReminder(
        USER_ID,
        LOCAL_DATE,
        FIXED_NINE_AM,
      );

      expect(result).toEqual({ status: 'sent', dueCount: 3 });
      expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('records sanitized FAILED error and throws for BullMQ retry when Telegram fails', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue(null);
      prisma.flashcard.groupBy.mockResolvedValue([
        { state: FlashcardState.NEW, _count: { _all: 1 } },
      ]);
      prisma.flashcardReminderLog.create.mockResolvedValue({ id: 'rl-1' });
      prisma.flashcardReminderLog.updateMany.mockResolvedValue({ count: 1 });
      prisma.notificationLog.create.mockResolvedValue({ id: 'nl-1' });
      telegram.sendMessage.mockRejectedValue(
        new Error('Network timeout\nwhile calling Telegram'),
      );

      await expect(
        processor.processUserFlashcardReminder(
          USER_ID,
          LOCAL_DATE,
          FIXED_NINE_AM,
        ),
      ).rejects.toThrow('Daily flashcard reminder Telegram delivery failed');

      expect(prisma.flashcardReminderLog.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'FAILED',
            dueCount: 1,
            leaseExpiresAt: null,
            error: 'Network timeout while calling Telegram',
          }),
        }),
      );
      expect(prisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: USER_ID,
            channel: 'TELEGRAM',
            status: 'FAILED',
            error: 'Network timeout while calling Telegram',
          }),
        }),
      );
    });

    it('propagates unexpected database errors during claim without calling Telegram', async () => {
      prisma.notificationSetting.findUnique.mockResolvedValue({
        telegramEnabled: true,
        telegramChatId: CHAT_ID,
        flashcardReminderEnabled: true,
      });
      prisma.flashcardReminderLog.findUnique.mockResolvedValue(null);
      prisma.flashcard.groupBy.mockResolvedValue([
        { state: FlashcardState.NEW, _count: { _all: 1 } },
      ]);
      prisma.flashcardReminderLog.create.mockRejectedValue(
        new Error('DB connection lost'),
      );

      await expect(
        processor.processUserFlashcardReminder(
          USER_ID,
          LOCAL_DATE,
          FIXED_NINE_AM,
        ),
      ).rejects.toThrow('DB connection lost');

      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });
  });
});
