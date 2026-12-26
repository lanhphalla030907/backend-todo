import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';
import { SkipRateLimit } from './rate-limit/rate-limit.decorator.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @SkipRateLimit()
  getHello() {
    return this.appService.getHello();
  }
}