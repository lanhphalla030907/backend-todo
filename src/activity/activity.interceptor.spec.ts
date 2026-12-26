import 'reflect-metadata';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TrackActivity } from './activity.decorator.js';
import { ActivityService } from './activity.service.js';
import { ActivityTrackingInterceptor } from './activity.interceptor.js';

class TrackedController {
  @TrackActivity()
  handle() {}
}

class UntrackedController {
  handle() {}
}

function context(controller: TrackedController | UntrackedController, user?: unknown): ExecutionContext {
  return {
    getHandler: () => controller.handle,
    getClass: () => controller.constructor,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('ActivityTrackingInterceptor', () => {
  const reflector = new Reflector();

  it('records activity after a successful tracked request', async () => {
    const activityService = {
      recordActivity: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActivityService;
    const interceptor = new ActivityTrackingInterceptor(reflector, activityService);

    const result = await lastValueFrom(
      interceptor.intercept(context(new TrackedController(), { userId: 'u1' }), {
        handle: () => of({ ok: true }),
      }),
    );

    expect(result).toEqual({ ok: true });
    expect(activityService.recordActivity).toHaveBeenCalledWith('u1');
  });

  it('does not record activity for untracked routes', async () => {
    const activityService = {
      recordActivity: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActivityService;
    const interceptor = new ActivityTrackingInterceptor(reflector, activityService);

    await lastValueFrom(
      interceptor.intercept(context(new UntrackedController(), { userId: 'u1' }), {
        handle: () => of({ ok: true }),
      }),
    );

    expect(activityService.recordActivity).not.toHaveBeenCalled();
  });

  it('does not record activity when no authenticated user is present', async () => {
    const activityService = {
      recordActivity: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActivityService;
    const interceptor = new ActivityTrackingInterceptor(reflector, activityService);

    await lastValueFrom(
      interceptor.intercept(context(new TrackedController()), {
        handle: () => of({ ok: true }),
      }),
    );

    expect(activityService.recordActivity).not.toHaveBeenCalled();
  });

  it('does not record activity when the handler throws', async () => {
    const activityService = {
      recordActivity: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActivityService;
    const interceptor = new ActivityTrackingInterceptor(reflector, activityService);

    await expect(
      lastValueFrom(
        interceptor.intercept(context(new TrackedController(), { userId: 'u1' }), {
          handle: () => throwError(() => new Error('boom')),
        }),
      ),
    ).rejects.toThrow('boom');

    expect(activityService.recordActivity).not.toHaveBeenCalled();
  });
});
