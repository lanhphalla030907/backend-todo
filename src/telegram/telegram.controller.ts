import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { TelegramService } from './telegram.service.js';
import { RateLimit } from '../rate-limit/rate-limit.decorator.js';

@Controller('telegram')
export class TelegramController {
  constructor(private readonly telegramService: TelegramService) {}

  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @RateLimit('telegramWebhook')
  handleWebhook(
    @Headers('x-telegram-bot-api-secret-token')
    secretToken: string | string[] | undefined,
    @Body() update: unknown,
  ) {
    this.telegramService.verifyWebhookSecret(secretToken);
    return this.telegramService.handleWebhookUpdate(update);
  }
}
