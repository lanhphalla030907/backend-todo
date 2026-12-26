export const RATE_LIMIT_CONFIG_TOKEN = 'RATE_LIMIT_CONFIG';

export type RateLimitFailurePolicy = 'fail-closed' | 'memory-fallback';

export interface RateLimitPolicy {
  /** Stable identifier used to namespace Redis keys for this policy. */
  name: string;
  max: number;
  windowSeconds: number;
  /** 'ip' for unauthenticated endpoints, 'user-or-ip' for global API traffic. */
  identity: 'ip' | 'user-or-ip';
}

export interface RateLimitConfig {
  global: RateLimitPolicy;
  login: RateLimitPolicy;
  register: RateLimitPolicy;
  refresh: RateLimitPolicy;
  telegramWebhook: RateLimitPolicy;
  redisFailurePolicy: RateLimitFailurePolicy;
  /** Number of trusted reverse-proxy hops (Render = 1, local dev = 0). */
  trustProxyHops: number;
}

const MAX_LIMIT = 100_000;
const MAX_WINDOW_SECONDS = 86_400;
const MAX_TRUST_PROXY_HOPS = 10;

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  maximum = MAX_LIMIT,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;

  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new Error(
      `Invalid ${name}: expected an integer between 1 and ${maximum}, got "${raw}"`,
    );
  }
  return value;
}

function parseNonNegativeInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  maximum = MAX_TRUST_PROXY_HOPS,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;

  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < 0 || value > maximum) {
    throw new Error(
      `Invalid ${name}: expected an integer between 0 and ${maximum}, got "${raw}"`,
    );
  }
  return value;
}

function parseFailurePolicy(
  raw: string | undefined,
  nodeEnv: string | undefined,
): RateLimitFailurePolicy {
  if (raw === undefined || raw.trim() === '') {
    return nodeEnv?.trim().toLowerCase() === 'production'
      ? 'fail-closed'
      : 'memory-fallback';
  }

  const value = raw.trim().toLowerCase();
  if (value === 'fail-closed' || value === 'memory-fallback') return value;

  throw new Error(
    `Invalid RATE_LIMIT_REDIS_FAILURE_POLICY: expected "fail-closed" or "memory-fallback", got "${raw}"`,
  );
}

/**
 * Loads and validates all rate-limiting settings from environment variables.
 * Throws on invalid configuration so misconfiguration fails fast at startup.
 */
export function loadRateLimitConfig(
  env: NodeJS.ProcessEnv = process.env,
): RateLimitConfig {
  return {
    global: {
      name: 'global',
      max: parsePositiveInt(
        env.RATE_LIMIT_GLOBAL_MAX,
        100,
        'RATE_LIMIT_GLOBAL_MAX',
      ),
      windowSeconds: parsePositiveInt(
        env.RATE_LIMIT_GLOBAL_WINDOW_SECONDS,
        60,
        'RATE_LIMIT_GLOBAL_WINDOW_SECONDS',
        MAX_WINDOW_SECONDS,
      ),
      identity: 'user-or-ip',
    },
    login: {
      name: 'login',
      max: parsePositiveInt(env.RATE_LIMIT_LOGIN_MAX, 5, 'RATE_LIMIT_LOGIN_MAX'),
      windowSeconds: parsePositiveInt(
        env.RATE_LIMIT_LOGIN_WINDOW_SECONDS,
        60,
        'RATE_LIMIT_LOGIN_WINDOW_SECONDS',
        MAX_WINDOW_SECONDS,
      ),
      identity: 'ip',
    },
    register: {
      name: 'register',
      max: parsePositiveInt(
        env.RATE_LIMIT_REGISTER_MAX,
        3,
        'RATE_LIMIT_REGISTER_MAX',
      ),
      windowSeconds: parsePositiveInt(
        env.RATE_LIMIT_REGISTER_WINDOW_SECONDS,
        60,
        'RATE_LIMIT_REGISTER_WINDOW_SECONDS',
        MAX_WINDOW_SECONDS,
      ),
      identity: 'ip',
    },
    refresh: {
      name: 'refresh',
      max: parsePositiveInt(
        env.RATE_LIMIT_REFRESH_MAX,
        10,
        'RATE_LIMIT_REFRESH_MAX',
      ),
      windowSeconds: parsePositiveInt(
        env.RATE_LIMIT_REFRESH_WINDOW_SECONDS,
        60,
        'RATE_LIMIT_REFRESH_WINDOW_SECONDS',
        MAX_WINDOW_SECONDS,
      ),
      identity: 'ip',
    },
    telegramWebhook: {
      name: 'telegram-webhook',
      max: parsePositiveInt(
        env.RATE_LIMIT_TELEGRAM_WEBHOOK_MAX,
        60,
        'RATE_LIMIT_TELEGRAM_WEBHOOK_MAX',
      ),
      windowSeconds: parsePositiveInt(
        env.RATE_LIMIT_TELEGRAM_WEBHOOK_WINDOW_SECONDS,
        60,
        'RATE_LIMIT_TELEGRAM_WEBHOOK_WINDOW_SECONDS',
        MAX_WINDOW_SECONDS,
      ),
      identity: 'ip',
    },
    redisFailurePolicy: parseFailurePolicy(
      env.RATE_LIMIT_REDIS_FAILURE_POLICY,
      env.NODE_ENV,
    ),
    trustProxyHops: parseNonNegativeInt(
      env.TRUST_PROXY_HOPS,
      0,
      'TRUST_PROXY_HOPS',
      MAX_TRUST_PROXY_HOPS,
    ),
  };
}

export type EndpointRateLimitKey =
  | 'login'
  | 'register'
  | 'refresh'
  | 'telegramWebhook';

/** Returns the configured policy for a decorated endpoint. */
export function getEndpointPolicy(
  config: RateLimitConfig,
  key: EndpointRateLimitKey,
): RateLimitPolicy {
  return config[key];
}
