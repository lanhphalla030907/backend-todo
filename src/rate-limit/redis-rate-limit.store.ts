import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { getRedisConnectionConfig } from '../notifications/notifications.types.js';
import {
  RATE_LIMIT_CONFIG_TOKEN,
  type RateLimitConfig,
} from './rate-limit.config.js';
import {
  MemoryRateLimitStore,
  RateLimitStorageUnavailableException,
  type RateLimitResult,
  type RateLimitStore,
} from './rate-limit.store.js';

/**
 * Atomic fixed-window counter script.
 * Guarantees INCR and EXPIRE happen together so a key cannot leak without a TTL.
 */
const INCREMENT_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

export interface RedisRateLimitClient {
  status: string;
  connect(): Promise<unknown>;
  eval(
    script: string,
    numkeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
  quit(): Promise<unknown>;
  disconnect(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface RedisRateLimitStoreOptions {
  /** Factory override for tests or custom client lifecycle management. */
  clientFactory?: () => RedisRateLimitClient;
  /** Maximum milliseconds to wait for Redis to reach `ready` before failing fast. */
  readyTimeoutMs?: number;
}

export const REDIS_RATE_LIMIT_CLIENT = Symbol('REDIS_RATE_LIMIT_CLIENT');
export const REDIS_RATE_LIMIT_STORE_OPTIONS = Symbol(
  'REDIS_RATE_LIMIT_STORE_OPTIONS',
);

const LOG_THROTTLE_MS = 30_000;
const DEFAULT_READY_TIMEOUT_MS = 2500;

/**
 * Redis-backed rate-limit store using a single shared non-blocking ioredis client.
 *
 * Reuses `getRedisConnectionConfig()` (supporting `REDIS_URL`, `rediss://` TLS,
 * ACL username/password, and legacy host/port/password vars) while keeping its
 * connection separate from BullMQ's blocking Worker connection (BullMQ workers
 * use blocking commands and `maxRetriesPerRequest: null`, which would stall HTTP
 * requests if shared).
 */
@Injectable()
export class RedisRateLimitStore
  implements RateLimitStore, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(RedisRateLimitStore.name);
  private readonly fallbackStore = new MemoryRateLimitStore();
  private readonly clientFactory: () => RedisRateLimitClient;
  private readonly readyTimeoutMs: number;
  private client: RedisRateLimitClient | null = null;
  private readyPromise: Promise<RedisRateLimitClient> | null = null;
  private isDestroyed = false;
  private lastErrorLogAt = 0;

  constructor(
    @Inject(RATE_LIMIT_CONFIG_TOKEN)
    private readonly config: RateLimitConfig,
    @Optional()
    @Inject(REDIS_RATE_LIMIT_CLIENT)
    client?: RedisRateLimitClient,
    @Optional()
    @Inject(REDIS_RATE_LIMIT_STORE_OPTIONS)
    options?: RedisRateLimitStoreOptions,
  ) {
    this.readyTimeoutMs = options?.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.clientFactory = options?.clientFactory ?? (() => this.createClient());
    this.client = client ?? this.clientFactory();
  }

  onModuleInit(): void {
    if (this.isDestroyed) {
      return;
    }

    // Eagerly initiate the connection so cold-start traffic does not race on the first request.
    void this.ensureReady().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logThrottledWarning(
        `Initial Redis rate-limit connection failed (${this.config.redisFailurePolicy}): ${message}`,
      );
    });
  }

  private createClient(): RedisRateLimitClient {
    const base = getRedisConnectionConfig();
    const client = new Redis({
      host: base.host,
      port: base.port,
      ...(base.username ? { username: base.username } : {}),
      ...(base.password ? { password: base.password } : {}),
      ...(base.tls ? { tls: base.tls } : {}),
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      commandTimeout: 2000,
      retryStrategy: (times: number) => Math.min(times * 500, 5000),
    });

    client.on('error', (error: unknown) => {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logThrottledWarning(`Redis rate-limit client error: ${message}`);
    });

    return client;
  }

  private logThrottledWarning(message: string): void {
    const now = Date.now();
    if (now - this.lastErrorLogAt >= LOG_THROTTLE_MS) {
      this.lastErrorLogAt = now;
      this.logger.warn(message);
    }
  }

  private detachListener(
    client: RedisRateLimitClient,
    event: string,
    listener: (...args: unknown[]) => void,
  ): void {
    if (typeof client.off === 'function') {
      client.off(event, listener);
    } else if (typeof client.removeListener === 'function') {
      client.removeListener(event, listener);
    }
  }

  private waitForReady(
    client: RedisRateLimitClient,
  ): Promise<RedisRateLimitClient> {
    if (client.status === 'ready') {
      return Promise.resolve(client);
    }

    return new Promise<RedisRateLimitClient>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        this.detachListener(client, 'ready', onReady);
        this.detachListener(client, 'end', onEnd);
      };

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(client);
      };

      const finishReject = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };

      const onReady = () => finishResolve();
      const onEnd = () => finishReject(new Error('Redis connection ended'));

      client.on('ready', onReady);
      client.on('end', onEnd);

      timer = setTimeout(() => {
        finishReject(
          new Error(`Redis readiness timed out after ${this.readyTimeoutMs}ms`),
        );
      }, this.readyTimeoutMs);
      timer.unref?.();

      // Only call connect() from initial `wait` state.
      // During `connecting`, `connect`, `reconnecting`, or `close`, ioredis manages
      // the handshake/retry cycle automatically; calling connect() again throws.
      if (client.status === 'wait') {
        void client.connect().catch((error: unknown) => {
          const message =
            error instanceof Error ? error.message : 'Unknown error';
          finishReject(new Error(`Redis connect failed: ${message}`));
        });
      }
    });
  }

  /**
   * Deduplicates concurrent readiness waits and safely recreates the client only
   * when its lifecycle has permanently reached `end` (and the module is not shutting down).
   */
  private ensureReady(): Promise<RedisRateLimitClient> {
    if (this.isDestroyed) {
      return Promise.reject(new Error('Redis rate-limit store is shutting down'));
    }

    // Recreate only if the previous client permanently ended.
    if (!this.client || this.client.status === 'end') {
      if (this.readyPromise) {
        return this.readyPromise;
      }
      this.client = this.clientFactory();
    }

    const activeClient = this.client;

    if (activeClient.status === 'ready') {
      return Promise.resolve(activeClient);
    }

    if (this.readyPromise) {
      return this.readyPromise;
    }

    const promise = this.waitForReady(activeClient).finally(() => {
      if (this.readyPromise === promise) {
        this.readyPromise = null;
      }
    });

    this.readyPromise = promise;
    return promise;
  }

  async increment(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    try {
      const client = await this.ensureReady();
      const raw = await client.eval(INCREMENT_SCRIPT, 1, key, windowSeconds);

      if (!Array.isArray(raw) || raw.length < 2) {
        throw new Error('Unexpected Redis Lua script response');
      }

      const count = Number(raw[0]);
      const ttl = Number(raw[1]);

      if (!Number.isFinite(count) || !Number.isFinite(ttl)) {
        throw new Error(
          'Invalid numeric response from Redis rate-limit script',
        );
      }

      const remaining = Math.max(0, limit - count);
      const retryAfterSeconds = Math.max(1, Math.ceil(ttl));

      return {
        allowed: count <= limit,
        count,
        limit,
        remaining,
        retryAfterSeconds,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logThrottledWarning(
        `Redis rate-limit store unavailable (${this.config.redisFailurePolicy}): ${message}`,
      );

      if (this.config.redisFailurePolicy === 'memory-fallback') {
        return this.fallbackStore.increment(key, limit, windowSeconds);
      }

      throw new RateLimitStorageUnavailableException();
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.isDestroyed = true;
    this.readyPromise = null;

    if (!this.client) {
      return;
    }

    const client = this.client;
    this.client = null;

    try {
      if (client.status !== 'wait' && client.status !== 'end') {
        await client.quit();
      }
    } catch {
      client.disconnect();
    }
  }
}
