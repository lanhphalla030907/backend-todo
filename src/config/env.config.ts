import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface.js';

export function normalizeNodeEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return env.NODE_ENV?.trim().toLowerCase() ?? '';
}

export function isProductionEnv(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return normalizeNodeEnv(env) === 'production';
}

/**
 * Parses comma-separated `CORS_ALLOWED_ORIGINS` into normalized exact origins.
 * Wildcards (`*`) are explicitly rejected because `credentials: true` is enabled.
 */
export function parseCorsAllowedOrigins(
  raw: string | undefined,
): string[] {
  if (!raw || raw.trim() === '') {
    return [];
  }

  const origins: string[] = [];

  for (const part of raw.split(',')) {
    const candidate = part.trim();
    if (!candidate) {
      continue;
    }

    if (candidate === '*') {
      throw new Error(
        'Invalid CORS_ALLOWED_ORIGINS: wildcard "*" is not allowed when credentials are enabled',
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error(
        'Invalid CORS_ALLOWED_ORIGINS: each origin must be a valid http:// or https:// URL',
      );
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        'Invalid CORS_ALLOWED_ORIGINS: only http:// and https:// origins are allowed',
      );
    }

    origins.push(parsed.origin);
  }

  return Array.from(new Set(origins));
}

/**
 * Builds NestJS/Express CORS options using exact origin matching and credentials enabled.
 * Requests without an Origin header (health checks, server-to-server webhooks, curl) pass through.
 */
export function buildCorsOptions(allowedOrigins: string[]): CorsOptions {
  const allowSet = new Set(allowedOrigins);

  return {
    credentials: true,
    origin(
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) {
      if (!origin) {
        callback(null, true);
        return;
      }

      if (allowSet.has(origin)) {
        callback(null, true);
        return;
      }

      callback(null, false);
    },
  };
}

/**
 * Fail-fast startup validation for critical environment variables.
 * Never includes secret values, tokens, or connection URLs in error messages.
 */
export function validateStartupEnv(
  env: NodeJS.ProcessEnv = process.env,
): { isProduction: boolean; allowedOrigins: string[] } {
  const isProduction = isProductionEnv(env);
  const missing: string[] = [];

  const databaseUrl = env.DATABASE_URL?.trim();
  const directUrl = env.DIRECT_URL?.trim();
  const jwtAccessSecret = env.JWT_ACCESS_SECRET?.trim();
  const jwtRefreshSecret = env.JWT_REFRESH_SECRET?.trim();
  const redisUrl = env.REDIS_URL?.trim();

  if (!databaseUrl) missing.push('DATABASE_URL');
  if (!jwtAccessSecret) missing.push('JWT_ACCESS_SECRET');
  if (!jwtRefreshSecret) missing.push('JWT_REFRESH_SECRET');

  if (isProduction) {
    if (!directUrl) missing.push('DIRECT_URL');
    if (!redisUrl) missing.push('REDIS_URL');
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}`,
    );
  }

  if (jwtAccessSecret === jwtRefreshSecret) {
    throw new Error(
      'Invalid JWT configuration: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct',
    );
  }

  const allowedOrigins = parseCorsAllowedOrigins(env.CORS_ALLOWED_ORIGINS);

  return { isProduction, allowedOrigins };
}
