import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, map, mergeMap, Observable } from 'rxjs';
import { TRACK_ACTIVITY_KEY } from './activity.decorator.js';
import { ActivityService } from './activity.service.js';

/**
 * Records meaningful activity only for routes marked with @TrackActivity()
 * that complete successfully for an authenticated user.
 */
@Injectable()
export class ActivityTrackingInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly activityService: ActivityService,
  ) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(
      mergeMap((value) =>
        from(this.trackIfNeeded(context)).pipe(map(() => value)),
      ),
    );
  }

  private async trackIfNeeded(context: ExecutionContext): Promise<void> {
    const shouldTrack = this.reflector.getAllAndOverride<boolean>(
      TRACK_ACTIVITY_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!shouldTrack) return;

    const request = context.switchToHttp().getRequest();
    const userId: unknown = request.user?.userId;
    if (typeof userId === 'string' && userId) {
      await this.activityService.recordActivity(userId);
    }
  }
}
