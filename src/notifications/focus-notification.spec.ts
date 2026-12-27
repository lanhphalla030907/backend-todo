import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FocusSessionStatus,
  FocusSessionType,
} from '../generated/prisma/enums.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { TelegramService } from '../telegram/telegram.service.js';
import { CLAIM_IN_PROGRESS_PREFIX } from './daily-reminder.processor.js';
import {
  FOCUS_NOTIFICATION_PENDING_ERROR,
  buildFocusNotificationJobId,
  formatFocusNotificationMessage,
  sanitizeFocusTaskTitle,
  type FocusNotificationService,
} from './focus-notification.service.js';
import { FocusNotificationProcessor } from './focus-notification.processor.js';

const USER_ID = 'user-1';
const SESSION_ID = 'session-1';
const CHAT_ID = '123456789';
const FIXED_NOW = new Date('2026-12-27T05:00:00.000Z');

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    type: FocusSessionType.FOCUS,
    status: FocusSessionStatus.COMPLETED,
    actualDurationSeconds: 1500,
    taskId: 'task-1',
    task: { title: 'Learn NestJS' },
    ...overrides,
  };
}

function makeUniqueError() {
  return Object.assign(new Error('Unique violation'), { code: 'P2002' });
}

describe('Focus completion Telegram notifications', () => {
  let prisma: {
    focusSession: { findFirst: ReturnType<typeof vi.fn> };
    notificationSetting: { findUnique: ReturnType<typeof vi.fn> };
    focusNotificationLog: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    notificationLog: { create: ReturnType<typeof vi.fn> };
  };
  let telegram: { sendMessage: ReturnType<typeof vi.fn> };
  let service: { enqueueCompletedSession: ReturnType<typeof vi.fn> };
  let processor: FocusNotificationProcessor;

  beforeEach(() => {
    prisma = {
      focusSession: { findFirst: vi.fn() },
      notificationSetting: { findUnique: vi.fn() },
      focusNotificationLog: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      notificationLog: { create: vi.fn() },
    };
    telegram = { sendMessage: vi.fn() };
    service = {
      enqueueCompletedSession: vi.fn().mockResolvedValue({ jobId: 'j1' }),
    };
    processor = new FocusNotificationProcessor(
      prisma as unknown as PrismaService,
      telegram as unknown as TelegramService,
      service as unknown as FocusNotificationService,
    );
  });

  it('formats messages for FOCUS (with/without task), SHORT_BREAK, and LONG_BREAK with sanitization', () => {
    const focusWithTask = formatFocusNotificationMessage({
      type: FocusSessionType.FOCUS,
      actualDurationSeconds: 1500,
      taskTitle: 'Learn\nNestJS\x00Now',
    });
    expect(focusWithTask).toContain('🎯 Focus Session Completed');
    expect(focusWithTask).toContain('Task: Learn NestJS Now');
    expect(focusWithTask).toContain('Focused: 25 minutes');

    const focusNoTask = formatFocusNotificationMessage({
      type: FocusSessionType.FOCUS,
      actualDurationSeconds: 60,
      taskTitle: null,
    });
    expect(focusNoTask).not.toContain('Task:');
    expect(focusNoTask).toContain('Focused: 1 minute');

    expect(
      formatFocusNotificationMessage({
        type: FocusSessionType.SHORT_BREAK,
        actualDurationSeconds: 300,
      }),
    ).toContain('☕ Short Break Finished');

    expect(
      formatFocusNotificationMessage({
        type: FocusSessionType.LONG_BREAK,
        actualDurationSeconds: 900,
      }),
    ).toContain('🌿 Long Break Finished');

    expect(sanitizeFocusTaskTitle('   ')).toBe('Untitled task');
    expect(buildFocusNotificationJobId('s-1')).toBe('focus-completed-s-1');
  });

  it('skips missing, non-completed, disabled, telegram-disabled, or unlinked sessions', async () => {
    prisma.focusSession.findFirst.mockResolvedValueOnce(null);
    expect(
      await processor.processCompletedSession(
        { sessionId: SESSION_ID, userId: USER_ID },
        FIXED_NOW,
      ),
    ).toEqual({ status: 'skipped_not_found' });

    prisma.focusSession.findFirst.mockResolvedValueOnce(
      makeSession({ status: FocusSessionStatus.INTERRUPTED }),
    );
    expect(
      await processor.processCompletedSession(
        { sessionId: SESSION_ID, userId: USER_ID },
        FIXED_NOW,
      ),
    ).toEqual({ status: 'skipped_not_completed' });

    prisma.focusSession.findFirst.mockResolvedValue(makeSession());

    prisma.notificationSetting.findUnique.mockResolvedValueOnce({
      focusNotificationEnabled: false,
      telegramEnabled: true,
      telegramChatId: CHAT_ID,
    });
    expect(
      await processor.processCompletedSession(
        { sessionId: SESSION_ID, userId: USER_ID },
        FIXED_NOW,
      ),
    ).toEqual({ status: 'skipped_disabled' });

    prisma.notificationSetting.findUnique.mockResolvedValueOnce({
      focusNotificationEnabled: true,
      telegramEnabled: false,
      telegramChatId: CHAT_ID,
    });
    expect(
      await processor.processCompletedSession(
        { sessionId: SESSION_ID, userId: USER_ID },
        FIXED_NOW,
      ),
    ).toEqual({ status: 'skipped_telegram_disabled' });

    prisma.notificationSetting.findUnique.mockResolvedValueOnce({
      focusNotificationEnabled: true,
      telegramEnabled: true,
      telegramChatId: null,
    });
    expect(
      await processor.processCompletedSession(
        { sessionId: SESSION_ID, userId: USER_ID },
        FIXED_NOW,
      ),
    ).toEqual({ status: 'skipped_telegram_not_linked' });

    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('claims slot with fencing token, sends Telegram, and marks SENT', async () => {
    prisma.focusSession.findFirst.mockResolvedValue(makeSession());
    prisma.notificationSetting.findUnique.mockResolvedValue({
      focusNotificationEnabled: true,
      telegramEnabled: true,
      telegramChatId: CHAT_ID,
    });
    prisma.focusNotificationLog.findUnique.mockResolvedValue(null);
    prisma.focusNotificationLog.create.mockResolvedValue({ id: 'l-1' });
    prisma.focusNotificationLog.updateMany.mockResolvedValue({ count: 1 });
    prisma.notificationLog.create.mockResolvedValue({ id: 'nl-1' });
    telegram.sendMessage.mockResolvedValue(true);

    const res = await processor.processCompletedSession(
      { sessionId: SESSION_ID, userId: USER_ID },
      FIXED_NOW,
    );

    expect(res).toEqual({ status: 'sent' });
    const token =
      prisma.focusNotificationLog.create.mock.calls[0]?.[0]?.data?.error;
    expect(token).toMatch(/^IN_PROGRESS:/);
    expect(prisma.focusNotificationLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sessionId: SESSION_ID, status: 'FAILED', error: token },
        data: expect.objectContaining({
          status: 'SENT',
          leaseExpiresAt: null,
          error: null,
        }),
      }),
    );
  });

  it('skips SENT duplicate, reclaims expired lease, and throws on Telegram failure for retry', async () => {
    prisma.focusSession.findFirst.mockResolvedValue(makeSession());
    prisma.notificationSetting.findUnique.mockResolvedValue({
      focusNotificationEnabled: true,
      telegramEnabled: true,
      telegramChatId: CHAT_ID,
    });

    prisma.focusNotificationLog.findUnique.mockResolvedValueOnce({
      status: 'SENT',
      error: null,
      leaseExpiresAt: null,
    });
    expect(
      await processor.processCompletedSession(
        { sessionId: SESSION_ID, userId: USER_ID },
        FIXED_NOW,
      ),
    ).toEqual({ status: 'skipped_duplicate' });

    prisma.focusNotificationLog.findUnique.mockResolvedValueOnce({
      status: 'FAILED',
      error: `${CLAIM_IN_PROGRESS_PREFIX}:dead-worker`,
      leaseExpiresAt: new Date(FIXED_NOW.getTime() - 1000),
    });
    prisma.focusNotificationLog.create.mockRejectedValueOnce(makeUniqueError());
    prisma.focusNotificationLog.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.notificationLog.create.mockResolvedValue({ id: 'nl-1' });
    telegram.sendMessage.mockRejectedValueOnce(new Error('Telegram down'));

    await expect(
      processor.processCompletedSession(
        { sessionId: SESSION_ID, userId: USER_ID },
        FIXED_NOW,
      ),
    ).rejects.toThrow('Focus notification Telegram delivery failed');
  });

  it('recovers pending outbox records after Redis outage', async () => {
    prisma.focusNotificationLog.findMany.mockResolvedValueOnce([
      {
        id: 'log-1',
        sessionId: SESSION_ID,
        userId: USER_ID,
        error: FOCUS_NOTIFICATION_PENDING_ERROR,
      },
    ]);

    const res = await processor.processRecoveryTick(FIXED_NOW);

    expect(service.enqueueCompletedSession).toHaveBeenCalledWith(
      USER_ID,
      SESSION_ID,
    );
    expect(res).toEqual({ status: 'recovery_completed', enqueuedCount: 1 });
  });
});
