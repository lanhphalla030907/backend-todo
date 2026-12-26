import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { ACTIVITY_THROTTLE_MS, ActivityService } from './activity.service.js';

const now = new Date('2026-12-25T05:00:00.000Z');

describe('ActivityService', () => {
  let prisma: { user: { updateMany: ReturnType<typeof vi.fn> } };
  let service: ActivityService;

  beforeEach(() => {
    prisma = { user: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } };
    service = new ActivityService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes lastActiveAt on first activity with a 5-minute conditional guard', async () => {
    await service.recordActivity('user-1', now);

    expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'user-1',
        OR: [
          { lastActiveAt: null },
          { lastActiveAt: { lt: new Date(now.getTime() - ACTIVITY_THROTTLE_MS) } },
        ],
      },
      data: { lastActiveAt: now },
    });
  });

  it('throttles subsequent activity for the same user within 5 minutes', async () => {
    await service.recordActivity('user-1', now);
    await service.recordActivity('user-1', new Date(now.getTime() + 60_000));
    await service.recordActivity('user-1', new Date(now.getTime() + ACTIVITY_THROTTLE_MS - 1));

    expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
  });

  it('writes again once the 5-minute throttle window elapses', async () => {
    const later = new Date(now.getTime() + ACTIVITY_THROTTLE_MS);
    await service.recordActivity('user-1', now);
    await service.recordActivity('user-1', later);

    expect(prisma.user.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.user.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { lastActiveAt: later } }),
    );
  });

  it('tracks users independently', async () => {
    await service.recordActivity('user-1', now);
    await service.recordActivity('user-2', now);

    expect(prisma.user.updateMany).toHaveBeenCalledTimes(2);
  });

  it('never fails the caller when the database write errors', async () => {
    prisma.user.updateMany.mockRejectedValue(new Error('connection lost'));

    await expect(service.recordActivity('user-1', now)).resolves.toBeUndefined();
  });

  it('uses the current wall clock when no explicit timestamp is provided', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    await service.recordActivity('user-1');

    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { lastActiveAt: now } }),
    );
  });
});
