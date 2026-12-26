import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Role } from '../../generated/prisma/enums.js';

/**
 * Role-based authorization for admin endpoints.
 * Must be used together with JwtAuthGuard so `request.user` is populated.
 *
 * The role is read from the database on every admin request (not from the JWT
 * payload alone) so that granting or revoking ADMIN takes effect immediately
 * without waiting for the 15-minute access token to expire.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const userId: unknown = request.user?.userId;

    if (typeof userId !== 'string' || !userId) {
      throw new UnauthorizedException('Authentication required');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });

    if (!user || user.role !== Role.ADMIN) {
      throw new ForbiddenException('Admin access required');
    }

    return true;
  }
}
