import {
  createParamDecorator,
  ExecutionContext,
} from '@nestjs/common';
import { Role } from '../../generated/prisma/enums.js';

export interface AuthenticatedUser {
  userId: string;
  email?: string;
  role: Role;
}

export const CurrentUser = createParamDecorator(
  (
    data: keyof AuthenticatedUser | undefined,
    ctx: ExecutionContext,
  ) => {
    const request = ctx.switchToHttp().getRequest();

    const user = request.user;

    return data ? user?.[data] : user;
  },
);
