import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Role } from '../../generated/prisma/enums.js';
import { AdminGuard } from './admin.guard.js';

function contextWithUser(user?: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as ExecutionContext;
}

describe('AdminGuard', () => {
  const prisma = { user: { findUnique: vi.fn() } };
  let guard: AdminGuard;

  beforeEach(() => {
    vi.resetAllMocks();
    guard = new AdminGuard(prisma as unknown as PrismaService);
  });

  it('rejects unauthenticated requests with 401', async () => {
    await expect(guard.canActivate(contextWithUser(undefined))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects normal USER role with 403 even if the JWT claims ADMIN', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: Role.USER });

    await expect(
      guard.canActivate(contextWithUser({ userId: 'u1', role: Role.ADMIN })),
    ).rejects.toThrow(ForbiddenException);

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u1' },
      select: { role: true },
    });
  });

  it('rejects when the user no longer exists in the database', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      guard.canActivate(contextWithUser({ userId: 'deleted', role: Role.ADMIN })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows users whose current DB role is ADMIN', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: Role.ADMIN });

    await expect(
      guard.canActivate(contextWithUser({ userId: 'admin-1', role: Role.USER })),
    ).resolves.toBe(true);
  });
});
