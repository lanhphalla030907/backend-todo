import { SetMetadata } from '@nestjs/common';
import type { EndpointRateLimitKey } from './rate-limit.config.js';

export const RATE_LIMIT_POLICY_KEY = 'rate_limit_policy';
export const SKIP_RATE_LIMIT_KEY = 'skip_rate_limit';

/**
 * Applies a dedicated, env-configurable rate-limit policy to an endpoint.
 * Decorated routes use this policy instead of the global API policy so that
 * auth endpoints and the Telegram webhook never share a quota with general traffic.
 */
export function RateLimit(policy: EndpointRateLimitKey) {
  return SetMetadata(RATE_LIMIT_POLICY_KEY, policy);
}

/**
 * Exempts a route (such as a health check endpoint) from rate limiting.
 * Use sparingly and never on authentication or mutation routes.
 */
export function SkipRateLimit() {
  return SetMetadata(SKIP_RATE_LIMIT_KEY, true);
}
