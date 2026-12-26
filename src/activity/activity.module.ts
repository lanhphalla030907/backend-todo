import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ActivityService } from './activity.service.js';
import { ActivityTrackingInterceptor } from './activity.interceptor.js';

@Module({
  providers: [
    ActivityService,
    {
      provide: APP_INTERCEPTOR,
      useClass: ActivityTrackingInterceptor,
    },
  ],
  exports: [ActivityService],
})
export class ActivityModule {}
