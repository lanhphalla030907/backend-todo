import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';
import {
  RATE_LIMIT_CONFIG_TOKEN,
  getEndpointPolicy,
  type EndpointRateLimitKey,
  type RateLimitConfig,
  type RateLimitPolicy,
} from './rate-limit.config.js';
import {
  RATE_LIMIT_POLICY_KEY,
  SKIP_RATE_LIMIT_KEY,
} from './rate-limit.decorator.js';
import {
  RATE_LIMIT_STORE,
  buildRateLimitKey,
  resolveClientIp,
  type RateLimitStore,
} from './rate-limit.store.js';

interface RequestWithUser extends Request {
  user?: {
    userId?: unknown;
  };
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(RATE_LIMIT_CONFIG_TOKEN)
    private readonly config: RateLimitConfig,
    @Inject(RATE_LIMIT_STORE)
    private readonly store: RateLimitStore,
    private readonly jwtService: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Only rate-limit HTTP requests; never interfere with workers or non-HTTP contexts.
    if (context.getType() !== 'http') {
      return true;
    }

    const skipRateLimit = this.reflector.getAllAndOverride<boolean>(
      SKIP_RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (skipRateLimit) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithUser>();
    const response = http.getResponse<Response>();

    const policyKey = this.reflector.getAllAndOverride<
      EndpointRateLimitKey | undefined
    >(RATE_LIMIT_POLICY_KEY, [context.getHandler(), context.getClass()]);

    const policy: RateLimitPolicy = policyKey
      ? getEndpointPolicy(this.config, policyKey)
      : this.config.global;

    const { identityType, identityValue } = this.resolveIdentity(
      request,
      policy,
    );
    const key = buildRateLimitKey(policy.name, identityType, identityValue);

    const result = await this.store.increment(
      key,
      policy.max,
      policy.windowSeconds,
    );

    const resetEpochSeconds =
      Math.floor(Date.now() / 1000) + result.retryAfterSeconds;

    if (typeof response?.setHeader === 'function') {
      response.setHeader('X-RateLimit-Limit', String(result.limit));
      response.setHeader('X-RateLimit-Remaining', String(result.remaining));
      response.setHeader('X-RateLimit-Reset', String(resetEpochSeconds));
    }

    if (!result.allowed) {
      if (typeof response?.setHeader === 'function') {
        response.setHeader('Retry-After', String(result.retryAfterSeconds));
      }

      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many requests. Please try again later.',
          error: 'Too Many Requests',
          retryAfter: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }

  private resolveIdentity(
    request: RequestWithUser,
    policy: RateLimitPolicy,
  ): { identityType: 'user' | 'ip'; identityValue: string } {
    if (policy.identity === 'user-or-ip') {
      const userId = this.extractAuthenticatedUserId(request);
      if (userId) {
        return { identityType: 'user', identityValue: userId };
      }
    }

    return {
      identityType: 'ip',
      identityValue: resolveClientIp(request),
    };
  }

  /**
   * Global guards execute before route-level JwtAuthGuard in NestJS.
   * When `req.user` is not yet populated, verify the Bearer JWT signature
   * read-only so authenticated users each receive an isolated rate-limit bucket.
   * Unverified, missing, or invalid tokens safely fall back to IP throttling.
   */
  private extractAuthenticatedUserId(request: RequestWithUser): string | null {
    const existingUserId = request.user?.userId;
    if (typeof existingUserId === 'string' && existingUserId.trim() !== '') {
      return existingUserId.trim();
    }

    const authHeader = request.headers?.authorization;
    if (typeof authHeader !== 'string') {
      return null;
    }

    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match) {
      return null;
    }

    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret) {
      return null;
    }

    try {
      const payload = this.jwtService.verify<{ sub?: unknown }>(match[1], {
        secret,
      });
      if (typeof payload?.sub === 'string' && payload.sub.trim() !== '') {
        return payload.sub.trim();
      }
    } catch {
      // Invalid or expired token: fall back to IP-based throttling without logging the token.
      return null;
    }

    return null;
  }
}
