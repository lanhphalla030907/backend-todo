import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import {
  RATE_LIMIT_CONFIG_TOKEN,
  loadRateLimitConfig,
} from './rate-limit.config.js';
import { RateLimitGuard } from './rate-limit.guard.js';
import { RATE_LIMIT_STORE } from './rate-limit.store.js';
import { RedisRateLimitStore } from './redis-rate-limit.store.js';

@Module({
  imports: [JwtModule.register({})],
  providers: [
    {
      provide: RATE_LIMIT_CONFIG_TOKEN,
      useFactory: () => loadRateLimitConfig(),
    },
    {
      provide: RATE_LIMIT_STORE,
      useClass: RedisRateLimitStore,
    },
    {
      provide: APP_GUARD,
      useClass: RateLimitGuard,
    },
  ],
  exports: [RATE_LIMIT_CONFIG_TOKEN, RATE_LIMIT_STORE],
})
export class RateLimitModule {}
