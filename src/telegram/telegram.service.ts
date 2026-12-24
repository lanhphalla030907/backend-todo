import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

const MAX_PROCESSED_UPDATES = 1000;

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    chat?: {
      id?: number | string;
    };
    text?: string;
  };
}

export interface TelegramWebhookResult {
  ok: true;
  status:
    | 'ignored'
    | 'duplicate'
    | 'start_without_token'
    | 'invalid_token'
    | 'expired_token'
    | 'token_already_used'
    | 'chat_already_linked'
    | 'linked';
}

function hashLinkToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);
  private readonly processedUpdateIds = new Set<number>();

  constructor(private readonly prisma: PrismaService) {}

  verifyWebhookSecret(headerValue?: string | string[]): void {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    const providedSecret = Array.isArray(headerValue)
      ? headerValue[0]
      : headerValue;

    if (!expectedSecret || !providedSecret) {
      throw new UnauthorizedException('Invalid Telegram webhook secret');
    }

    const expectedBuf = Buffer.from(expectedSecret, 'utf8');
    const providedBuf = Buffer.from(providedSecret, 'utf8');

    if (
      expectedBuf.length !== providedBuf.length ||
      !timingSafeEqual(expectedBuf, providedBuf)
    ) {
      throw new UnauthorizedException('Invalid Telegram webhook secret');
    }
  }

  async handleWebhookUpdate(rawUpdate: unknown): Promise<TelegramWebhookResult> {
    const update = this.parseUpdate(rawUpdate);
    if (!update) {
      return { ok: true, status: 'ignored' };
    }

    if (update.update_id !== undefined) {
      if (this.processedUpdateIds.has(update.update_id)) {
        this.logger.debug(`Ignoring duplicate Telegram update ${update.update_id}`);
        return { ok: true, status: 'duplicate' };
      }
      this.recordProcessedUpdate(update.update_id);
    }

    const chatIdRaw = update.message?.chat?.id;
    const text = update.message?.text?.trim();

    if (chatIdRaw === undefined || chatIdRaw === null || !text) {
      return { ok: true, status: 'ignored' };
    }

    const chatId = String(chatIdRaw);

    if (!text.startsWith('/start')) {
      return { ok: true, status: 'ignored' };
    }

    const parts = text.split(/\s+/);
    const token = parts.length >= 2 ? parts[1]?.trim() : '';

    if (!token) {
      await this.sendMessage(
        chatId,
        'Welcome to Tomorrow! To connect your account, open Notification Settings in Tomorrow and click Connect Telegram.',
      );
      return { ok: true, status: 'start_without_token' };
    }

    return this.linkAccountByToken(chatId, token);
  }

  async sendMessage(chatId: string, text: string): Promise<boolean> {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) {
      this.logger.warn('TELEGRAM_BOT_TOKEN is not configured; skipping Telegram reply');
      return false;
    }

    try {
      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text,
          }),
        },
      );

      if (!response.ok) {
        this.logger.warn(
          `Telegram sendMessage failed with HTTP status ${response.status}`,
        );
        return false;
      }

      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Telegram sendMessage request failed: ${message}`);
      return false;
    }
  }

  private async linkAccountByToken(
    chatId: string,
    rawToken: string,
  ): Promise<TelegramWebhookResult> {
    const tokenHash = hashLinkToken(rawToken);
    const now = new Date();

    const setting = await this.prisma.notificationSetting.findUnique({
      where: { telegramLinkTokenHash: tokenHash },
      select: {
        id: true,
        userId: true,
        telegramLinkTokenExpiresAt: true,
        telegramLinkTokenUsedAt: true,
      },
    });

    if (!setting) {
      await this.sendMessage(
        chatId,
        'Invalid linking token. Please generate a new Telegram link from Tomorrow Notification Settings.',
      );
      return { ok: true, status: 'invalid_token' };
    }

    if (setting.telegramLinkTokenUsedAt) {
      await this.sendMessage(
        chatId,
        'This linking token has already been used. Please generate a new Telegram link from Tomorrow.',
      );
      return { ok: true, status: 'token_already_used' };
    }

    if (
      !setting.telegramLinkTokenExpiresAt ||
      setting.telegramLinkTokenExpiresAt.getTime() <= now.getTime()
    ) {
      await this.sendMessage(
        chatId,
        'This linking token has expired. Please generate a new Telegram link from Tomorrow.',
      );
      return { ok: true, status: 'expired_token' };
    }

    const existingChatLink = await this.prisma.notificationSetting.findFirst({
      where: {
        telegramChatId: chatId,
        userId: { not: setting.userId },
      },
      select: { id: true },
    });

    if (existingChatLink) {
      await this.sendMessage(
        chatId,
        'This Telegram account is already linked to another Tomorrow account. Disconnect it there first.',
      );
      return { ok: true, status: 'chat_already_linked' };
    }

    const updated = await this.prisma.notificationSetting.updateMany({
      where: {
        id: setting.id,
        telegramLinkTokenHash: tokenHash,
        telegramLinkTokenUsedAt: null,
        telegramLinkTokenExpiresAt: { gt: now },
      },
      data: {
        telegramChatId: chatId,
        telegramEnabled: true,
        telegramLinkTokenUsedAt: now,
      },
    });

    if (updated.count !== 1) {
      await this.sendMessage(
        chatId,
        'This linking token is no longer valid. Please generate a new Telegram link from Tomorrow.',
      );
      return { ok: true, status: 'token_already_used' };
    }

    await this.sendMessage(
      chatId,
      'Your Telegram account is now connected to Tomorrow! You will receive task reminders here when enabled.',
    );

    return { ok: true, status: 'linked' };
  }

  private parseUpdate(raw: unknown): TelegramUpdate | null {
    if (!isRecord(raw)) {
      return null;
    }

    const update: TelegramUpdate = {};

    if (typeof raw.update_id === 'number' && Number.isInteger(raw.update_id)) {
      update.update_id = raw.update_id;
    }

    if (isRecord(raw.message)) {
      const message: NonNullable<TelegramUpdate['message']> = {};

      if (isRecord(raw.message.chat)) {
        const id = raw.message.chat.id;
        if (typeof id === 'number' || typeof id === 'string') {
          message.chat = { id };
        }
      }

      if (typeof raw.message.text === 'string') {
        message.text = raw.message.text;
      }

      update.message = message;
    }

    return update;
  }

  private recordProcessedUpdate(updateId: number): void {
    if (this.processedUpdateIds.size >= MAX_PROCESSED_UPDATES) {
      const oldest = this.processedUpdateIds.values().next().value;
      if (oldest !== undefined) {
        this.processedUpdateIds.delete(oldest);
      }
    }
    this.processedUpdateIds.add(updateId);
  }
}
