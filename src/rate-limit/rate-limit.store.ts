import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';

export const RATE_LIMIT_STORE = Symbol('RATE_LIMIT_STORE');

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  /** Seconds until the current window expires (>= 1). */
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  increment(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitResult>;
}

export class RateLimitStorageUnavailableException extends ServiceUnavailableException {
  constructor() {
    super('Rate limiting service temporarily unavailable');
  }
}

/**
 * Produces a fixed-length, non-reversible Redis key. Raw user IDs and IP
 * addresses are never persisted in Redis or written to logs.
 */
export function buildRateLimitKey(
  policyName: string,
  identityType: 'user' | 'ip',
  identityValue: string,
): string {
  const digest = createHash('sha256')
    .update(`${policyName}:${identityType}:${identityValue}`)
    .digest('hex')
    .slice(0, 32);

  return `rl:${policyName}:${identityType}:${digest}`;
}

/**
 * Uses Express's `req.ip`, which is computed only from trusted proxy hops
 * configured via TRUST_PROXY_HOPS. Raw X-Forwarded-For headers are never read.
 */
export function resolveClientIp(request: {
  ip?: unknown;
  socket?: { remoteAddress?: string };
}): string {
  const candidate =
    typeof request.ip === 'string'
      ? request.ip
      : typeof request.socket?.remoteAddress === 'string'
        ? request.socket.remoteAddress
        : '';

  let normalized = candidate.trim();
  // Express/Node may report IPv4-mapped IPv6 addresses (::ffff:127.0.0.1).
  if (normalized.toLowerCase().startsWith('::ffff:')) {
    normalized = normalized.slice(7);
  }
  // Strip zone identifiers on IPv6 (e.g. fe80::1%eth0).
  const zoneIndex = normalized.indexOf('%');
  if (zoneIndex !== -1) normalized = normalized.slice(0, zoneIndex);

  return isIP(normalized) ? normalized : 'unknown';
}

interface MemoryEntry {
  count: number;
  expiresAt: number;
}

const MAX_MEMORY_KEYS = 10_000;

/**
 * Process-local fixed-window fallback used only when explicitly configured
 * for local development. Production defaults to fail-closed instead.
 */
@Injectable()
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, MemoryEntry>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async increment(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const currentTime = this.now();
    const existing = this.entries.get(key);
    const windowMs = windowSeconds * 1000;

    let entry = existing;
    if (!entry || entry.expiresAt <= currentTime) {
      entry = { count: 0, expiresAt: currentTime + windowMs };
      this.entries.set(key, entry);
    } else if (this.entries.size >= MAX_MEMORY_KEYS) {
      // Bound memory usage under IP churn: evict the earliest expiring entry.
      let oldestKey: string | null = null;
      let oldestExpiry = Infinity;
      for (const [candidateKey, candidate] of this.entries) {
        if (candidate.expiresAt < oldestExpiry) {
          oldestExpiry = candidate.expiresAt;
          oldestKey = candidateKey;
        }
      }
      if (oldestKey) this.entries.delete(oldestKey);
    }

    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((entry.expiresAt - currentTime) / 1000),
    );

    return {
      allowed: entry.count <= limit,
      count: entry.count,
      limit,
      remaining,
      retryAfterSeconds,
    };
  }

  clear(): void {
    this.entries.clear();
  }
}
