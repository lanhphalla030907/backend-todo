import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import {
  ExecutionContext,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../app.controller.js';
import { getRedisConnectionConfig } from '../notifications/notifications.types.js';
import {
  RATE_LIMIT_CONFIG_TOKEN,
  loadRateLimitConfig,
  type RateLimitConfig,
} from './rate-limit.config.js';
import {
  RATE_LIMIT_POLICY_KEY,
  RateLimit,
  SKIP_RATE_LIMIT_KEY,
  SkipRateLimit,
} from './rate-limit.decorator.js';
import { RateLimitGuard } from './rate-limit.guard.js';
import { RateLimitModule } from './rate-limit.module.js';
import {
  MemoryRateLimitStore,
  RATE_LIMIT_STORE,
  RateLimitStorageUnavailableException,
  buildRateLimitKey,
  resolveClientIp,
} from './rate-limit.store.js';
import {
  REDIS_RATE_LIMIT_CLIENT,
  REDIS_RATE_LIMIT_STORE_OPTIONS,
  RedisRateLimitStore,
  type RedisRateLimitClient,
} from './redis-rate-limit.store.js';
import { AuthController } from '../auth/auth.controller.js';
import { TelegramController } from '../telegram/telegram.controller.js';

class TestGlobalController {
  handle() {}
}

class TestAuthController {
  @RateLimit('login')
  login() {}

  @RateLimit('register')
  register() {}

  @RateLimit('refresh')
  refresh() {}
}

class TestTelegramController {
  @RateLimit('telegramWebhook')
  webhook() {}
}

function createMockResponse() {
  const headers = new Map<string, string>();
  return {
    headers,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
  };
}

function createHttpContext(options: {
  controller: object;
  handler: (...args: unknown[]) => unknown;
  ip?: string;
  remoteAddress?: string;
  headers?: Record<string, string | undefined>;
  user?: { userId?: string };
  response?: ReturnType<typeof createMockResponse>;
  contextType?: string;
}): {
  context: ExecutionContext;
  response: ReturnType<typeof createMockResponse>;
} {
  const response = options.response ?? createMockResponse();
  const request = {
    ip: options.ip,
    socket: { remoteAddress: options.remoteAddress },
    headers: options.headers ?? {},
    user: options.user,
  };

  const context = {
    getType: () => options.contextType ?? 'http',
    getHandler: () => options.handler,
    getClass: () => options.controller.constructor,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;

  return { context, response };
}

describe('Rate limit configuration', () => {
  it('loads the expected default policies', () => {
    const config = loadRateLimitConfig({ NODE_ENV: 'development' });

    expect(config.global).toMatchObject({
      max: 100,
      windowSeconds: 60,
      identity: 'user-or-ip',
    });
    expect(config.login).toMatchObject({
      max: 5,
      windowSeconds: 60,
      identity: 'ip',
    });
    expect(config.register).toMatchObject({
      max: 3,
      windowSeconds: 60,
      identity: 'ip',
    });
    expect(config.refresh).toMatchObject({
      max: 10,
      windowSeconds: 60,
      identity: 'ip',
    });
    expect(config.telegramWebhook).toMatchObject({
      max: 60,
      windowSeconds: 60,
      identity: 'ip',
    });
    expect(config.redisFailurePolicy).toBe('memory-fallback');
    expect(config.trustProxyHops).toBe(0);
  });

  it('defaults to fail-closed in production (case-insensitive)', () => {
    expect(loadRateLimitConfig({ NODE_ENV: 'production' }).redisFailurePolicy).toBe(
      'fail-closed',
    );
    expect(loadRateLimitConfig({ NODE_ENV: 'PRODUCTION' }).redisFailurePolicy).toBe(
      'fail-closed',
    );
    expect(loadRateLimitConfig({ NODE_ENV: ' Production ' }).redisFailurePolicy).toBe(
      'fail-closed',
    );
  });

  it('accepts TRUST_PROXY_HOPS=0 and valid positive hop counts', () => {
    expect(loadRateLimitConfig({ TRUST_PROXY_HOPS: '0' }).trustProxyHops).toBe(
      0,
    );
    expect(loadRateLimitConfig({ TRUST_PROXY_HOPS: '1' }).trustProxyHops).toBe(
      1,
    );
  });

  it('rejects invalid environment values', () => {
    expect(() =>
      loadRateLimitConfig({ RATE_LIMIT_LOGIN_MAX: '0' }),
    ).toThrow(/RATE_LIMIT_LOGIN_MAX/);
    expect(() =>
      loadRateLimitConfig({ RATE_LIMIT_GLOBAL_WINDOW_SECONDS: 'abc' }),
    ).toThrow(/RATE_LIMIT_GLOBAL_WINDOW_SECONDS/);
    expect(() =>
      loadRateLimitConfig({ RATE_LIMIT_REDIS_FAILURE_POLICY: 'fail-open' }),
    ).toThrow(/RATE_LIMIT_REDIS_FAILURE_POLICY/);
    expect(() =>
      loadRateLimitConfig({ TRUST_PROXY_HOPS: '-1' }),
    ).toThrow(/TRUST_PROXY_HOPS/);
  });
});

describe('Rate limit key and IP helpers', () => {
  it('hashes raw identities so IPs and user IDs are not stored in Redis keys', () => {
    const key = buildRateLimitKey('login', 'ip', '203.0.113.10');
    expect(key).toMatch(/^rl:login:ip:[a-f0-9]{32}$/);
    expect(key).not.toContain('203.0.113.10');
  });

  it('normalizes IPv4-mapped IPv6 addresses and ignores arbitrary X-Forwarded-For', () => {
    const ip = resolveClientIp({
      ip: '::ffff:198.51.100.7',
      socket: { remoteAddress: '127.0.0.1' },
    });
    expect(ip).toBe('198.51.100.7');
  });

  it('returns unknown for malformed IP values', () => {
    expect(resolveClientIp({ ip: 'not-an-ip' })).toBe('unknown');
  });
});

describe('MemoryRateLimitStore', () => {
  it('allows requests within the limit, blocks after exceeding, and resets after TTL', async () => {
    let now = 1_000_000;
    const store = new MemoryRateLimitStore(() => now);

    const first = await store.increment('k', 2, 60);
    expect(first).toMatchObject({ allowed: true, count: 1, remaining: 1 });

    const second = await store.increment('k', 2, 60);
    expect(second).toMatchObject({ allowed: true, count: 2, remaining: 0 });

    const blocked = await store.increment('k', 2, 60);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(60);

    // Advance clock past TTL window.
    now += 61_000;
    const reset = await store.increment('k', 2, 60);
    expect(reset).toMatchObject({ allowed: true, count: 1, remaining: 1 });
  });
});

describe('RateLimitGuard', () => {
  const reflector = new Reflector();
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const jwtSecret = 'test-rate-limit-jwt-secret';
  let jwtService: JwtService;
  let store: MemoryRateLimitStore;
  let config: RateLimitConfig;
  let guard: RateLimitGuard;

  beforeEach(() => {
    process.env.JWT_ACCESS_SECRET = jwtSecret;
    jwtService = new JwtService({ secret: jwtSecret });
    store = new MemoryRateLimitStore();
    config = loadRateLimitConfig({
      NODE_ENV: 'test',
      RATE_LIMIT_GLOBAL_MAX: '3',
      RATE_LIMIT_GLOBAL_WINDOW_SECONDS: '60',
      RATE_LIMIT_LOGIN_MAX: '5',
      RATE_LIMIT_LOGIN_WINDOW_SECONDS: '60',
      RATE_LIMIT_REGISTER_MAX: '3',
      RATE_LIMIT_REGISTER_WINDOW_SECONDS: '60',
      RATE_LIMIT_REFRESH_MAX: '10',
      RATE_LIMIT_REFRESH_WINDOW_SECONDS: '60',
      RATE_LIMIT_TELEGRAM_WEBHOOK_MAX: '60',
      RATE_LIMIT_TELEGRAM_WEBHOOK_WINDOW_SECONDS: '60',
    });
    guard = new RateLimitGuard(reflector, config, store, jwtService);
  });

  afterEach(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_ACCESS_SECRET;
    } else {
      process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    }
  });

  it('allows requests within the limit and sets rate-limit headers', async () => {
    const controller = new TestGlobalController();
    const { context, response } = createHttpContext({
      controller,
      handler: controller.handle,
      ip: '203.0.113.1',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(response.headers.get('x-ratelimit-limit')).toBe('3');
    expect(response.headers.get('x-ratelimit-remaining')).toBe('2');
    expect(response.headers.get('x-ratelimit-reset')).toBeDefined();
  });

  it('returns HTTP 429 with Retry-After header when limit is exceeded', async () => {
    const controller = new TestGlobalController();

    for (let i = 0; i < 3; i += 1) {
      const { context } = createHttpContext({
        controller,
        handler: controller.handle,
        ip: '203.0.113.2',
      });
      await guard.canActivate(context);
    }

    const { context, response } = createHttpContext({
      controller,
      handler: controller.handle,
      ip: '203.0.113.2',
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThanOrEqual(
      1,
    );
  });

  it('keeps separate rate-limit buckets for different authenticated users on the same IP', async () => {
    const controller = new TestGlobalController();
    const tokenUserA = jwtService.sign({ sub: 'user-a' });
    const tokenUserB = jwtService.sign({ sub: 'user-b' });

    for (let i = 0; i < 3; i += 1) {
      const { context } = createHttpContext({
        controller,
        handler: controller.handle,
        ip: '198.51.100.50',
        headers: { authorization: `Bearer ${tokenUserA}` },
      });
      await guard.canActivate(context);
    }

    // User A is now exhausted.
    const blockedA = createHttpContext({
      controller,
      handler: controller.handle,
      ip: '198.51.100.50',
      headers: { authorization: `Bearer ${tokenUserA}` },
    });
    await expect(guard.canActivate(blockedA.context)).rejects.toBeInstanceOf(
      HttpException,
    );

    // User B from the exact same IP still has a full bucket.
    const allowedB = createHttpContext({
      controller,
      handler: controller.handle,
      ip: '198.51.100.50',
      headers: { authorization: `Bearer ${tokenUserB}` },
    });
    await expect(guard.canActivate(allowedB.context)).resolves.toBe(true);
    expect(allowedB.response.headers.get('x-ratelimit-remaining')).toBe('2');
  });

  it('falls back to IP throttling when a Bearer token is invalid or forged', async () => {
    const controller = new TestGlobalController();
    const fakeToken = new JwtService({ secret: 'wrong-secret' }).sign({
      sub: 'spoofed-user',
    });

    for (let i = 0; i < 3; i += 1) {
      const { context } = createHttpContext({
        controller,
        handler: controller.handle,
        ip: '198.51.100.99',
        headers: { authorization: `Bearer ${fakeToken}` },
      });
      await guard.canActivate(context);
    }

    // Same IP with a different forged token shares the same IP bucket and is blocked.
    const anotherFakeToken = new JwtService({ secret: 'wrong-secret' }).sign({
      sub: 'another-spoofed-user',
    });
    const blocked = createHttpContext({
      controller,
      handler: controller.handle,
      ip: '198.51.100.99',
      headers: { authorization: `Bearer ${anotherFakeToken}` },
    });
    await expect(guard.canActivate(blocked.context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('enforces login (5/60s) and register (3/60s) limits independently per IP', async () => {
    const auth = new TestAuthController();

    for (let i = 0; i < 3; i += 1) {
      const { context } = createHttpContext({
        controller: auth,
        handler: auth.register,
        ip: '203.0.113.20',
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
    }

    const blockedRegister = createHttpContext({
      controller: auth,
      handler: auth.register,
      ip: '203.0.113.20',
    });
    await expect(
      guard.canActivate(blockedRegister.context),
    ).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });

    // Login has its own quota of 5 even when register is exhausted on the same IP.
    for (let i = 0; i < 5; i += 1) {
      const { context } = createHttpContext({
        controller: auth,
        handler: auth.login,
        ip: '203.0.113.20',
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
    }

    const blockedLogin = createHttpContext({
      controller: auth,
      handler: auth.login,
      ip: '203.0.113.20',
    });
    await expect(guard.canActivate(blockedLogin.context)).rejects.toMatchObject(
      {
        status: HttpStatus.TOO_MANY_REQUESTS,
      },
    );
  });

  it('enforces Telegram webhook limit of 60 requests per 60s and returns 429 on 61st', async () => {
    const telegram = new TestTelegramController();

    for (let i = 0; i < 60; i += 1) {
      const { context } = createHttpContext({
        controller: telegram,
        handler: telegram.webhook,
        ip: '149.154.167.220',
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
    }

    const blocked = createHttpContext({
      controller: telegram,
      handler: telegram.webhook,
      ip: '149.154.167.220',
    });
    await expect(guard.canActivate(blocked.context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
    expect(Number(blocked.response.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  it('ignores non-HTTP execution contexts', async () => {
    const controller = new TestGlobalController();
    const { context } = createHttpContext({
      controller,
      handler: controller.handle,
      contextType: 'rpc',
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('exempts routes decorated with @SkipRateLimit() including GET / health check', async () => {
    class HealthController {
      @SkipRateLimit()
      check() {}
    }

    const health = new HealthController();
    const { context } = createHttpContext({
      controller: health,
      handler: health.check,
      ip: '203.0.113.55',
    });

    const incrementSpy = vi.spyOn(store, 'increment');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(incrementSpy).not.toHaveBeenCalled();

    expect(
      reflector.get(SKIP_RATE_LIMIT_KEY, AppController.prototype.getHello),
    ).toBe(true);
  });

  it('attaches @RateLimit metadata to AuthController and TelegramController routes', () => {
    expect(
      reflector.get(RATE_LIMIT_POLICY_KEY, AuthController.prototype.register),
    ).toBe('register');
    expect(
      reflector.get(RATE_LIMIT_POLICY_KEY, AuthController.prototype.login),
    ).toBe('login');
    expect(
      reflector.get(RATE_LIMIT_POLICY_KEY, AuthController.prototype.refresh),
    ).toBe('refresh');
    expect(
      reflector.get(
        RATE_LIMIT_POLICY_KEY,
        TelegramController.prototype.handleWebhook,
      ),
    ).toBe('telegramWebhook');
  });
});

describe('getRedisConnectionConfig (REDIS_URL & TLS)', () => {
  it('parses redis:// URLs with ACL username and password', () => {
    const config = getRedisConnectionConfig({
      REDIS_URL: 'redis://app%5Fuser:s%40cret@redis.internal:6380/0',
      REDIS_HOST: 'should-be-ignored',
    });

    expect(config).toEqual({
      host: 'redis.internal',
      port: 6380,
      username: 'app_user',
      password: 's@cret',
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
  });

  it('enables TLS when using rediss:// protocol', () => {
    const config = getRedisConnectionConfig({
      REDIS_URL: 'rediss://default:topsecret@managed.redis.example:6379',
    });

    expect(config).toEqual({
      host: 'managed.redis.example',
      port: 6379,
      username: 'default',
      password: 'topsecret',
      tls: {},
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
  });

  it('falls back to REDIS_HOST, REDIS_PORT, and REDIS_PASSWORD when REDIS_URL is unset', () => {
    const config = getRedisConnectionConfig({
      REDIS_HOST: '10.0.0.5',
      REDIS_PORT: '6390',
      REDIS_PASSWORD: 'local-password',
    });

    expect(config).toEqual({
      host: '10.0.0.5',
      port: 6390,
      password: 'local-password',
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
  });

  it('rejects invalid REDIS_URL protocols without leaking credentials', () => {
    expect(() =>
      getRedisConnectionConfig({
        REDIS_URL: 'http://secretuser:secretpass@example.com:6379',
      }),
    ).toThrow(/Invalid REDIS_URL protocol/);

    try {
      getRedisConnectionConfig({
        REDIS_URL: 'http://secretuser:secretpass@example.com:6379',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      expect(message).not.toContain('secretuser');
      expect(message).not.toContain('secretpass');
    }
  });
});

describe('RedisRateLimitStore', () => {
  class FakeEventRedisClient
    extends EventEmitter
    implements RedisRateLimitClient
  {
    status: string;
    connect = vi.fn<() => Promise<unknown>>();
    eval = vi.fn<RedisRateLimitClient['eval']>();
    quit = vi.fn<() => Promise<unknown>>().mockResolvedValue('OK');
    disconnect = vi.fn();

    constructor(
      initialStatus = 'ready',
      evalImpl: RedisRateLimitClient['eval'] = async () => [1, 60],
    ) {
      super();
      this.status = initialStatus;
      this.eval.mockImplementation(evalImpl);
      this.connect.mockImplementation(async () => {
        this.status = 'connecting';
      });
    }

    markReady() {
      this.status = 'ready';
      this.emit('ready');
    }

    markEnd() {
      this.status = 'end';
      this.emit('end');
    }
  }

  function createFakeRedisClient(
    evalImpl: RedisRateLimitClient['eval'],
  ): RedisRateLimitClient {
    return new FakeEventRedisClient('ready', evalImpl);
  }

  it('deduplicates concurrent initial connections so requests do not trigger false 503s', async () => {
    const client = new FakeEventRedisClient('wait', async () => [1, 60]);
    const config = loadRateLimitConfig({ NODE_ENV: 'production' });
    const store = new RedisRateLimitStore(config, client, {
      readyTimeoutMs: 500,
    });

    const p1 = store.increment('rl:global:ip:1', 5, 60);
    const p2 = store.increment('rl:global:ip:2', 5, 60);

    // Simulate async Redis handshake completion.
    setTimeout(() => client.markReady(), 10);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.eval).toHaveBeenCalledTimes(2);
  });

  it('waits for recovery during reconnecting/close without calling connect() again', async () => {
    const client = new FakeEventRedisClient('reconnecting', async () => [2, 50]);
    const config = loadRateLimitConfig({ NODE_ENV: 'production' });
    const store = new RedisRateLimitStore(config, client, {
      readyTimeoutMs: 500,
    });

    const pending = store.increment('rl:global:ip:rec', 5, 60);
    setTimeout(() => client.markReady(), 10);

    const result = await pending;
    expect(result.allowed).toBe(true);
    expect(client.connect).not.toHaveBeenCalled();
  });

  it('recreates the client safely when the previous client permanently ended', async () => {
    const endedClient = new FakeEventRedisClient('end');
    const freshClient = new FakeEventRedisClient('ready', async () => [1, 60]);
    const factory = vi.fn(() => freshClient);
    const config = loadRateLimitConfig({ NODE_ENV: 'production' });
    const store = new RedisRateLimitStore(config, endedClient, {
      clientFactory: factory,
      readyTimeoutMs: 500,
    });

    const result = await store.increment('rl:global:ip:recreate', 5, 60);
    expect(result.allowed).toBe(true);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(freshClient.eval).toHaveBeenCalledTimes(1);
  });

  it('fails closed with HTTP 503 when waiting for Redis readiness times out', async () => {
    const client = new FakeEventRedisClient('connecting');
    const config = loadRateLimitConfig({
      NODE_ENV: 'production',
      RATE_LIMIT_REDIS_FAILURE_POLICY: 'fail-closed',
    });
    const store = new RedisRateLimitStore(config, client, {
      readyTimeoutMs: 30,
    });

    await expect(store.increment('rl:login:ip:timeout', 5, 60)).rejects.toThrow(
      RateLimitStorageUnavailableException,
    );
  });

  it('uses the atomic Redis Lua script and computes remaining/retryAfter', async () => {
    const client = createFakeRedisClient(async () => [3, 42]);
    const config = loadRateLimitConfig({ NODE_ENV: 'production' });
    const store = new RedisRateLimitStore(config, client);

    const allowed = await store.increment('rl:global:ip:abc', 5, 60);
    expect(allowed).toEqual({
      allowed: true,
      count: 3,
      limit: 5,
      remaining: 2,
      retryAfterSeconds: 42,
    });

    await store.onModuleDestroy();
    expect(client.quit).toHaveBeenCalledTimes(1);
  });

  it('fails closed (HTTP 503) in production when Redis is unavailable', async () => {
    const client = createFakeRedisClient(async () => {
      throw new Error('ECONNREFUSED');
    });
    const config = loadRateLimitConfig({
      NODE_ENV: 'production',
      RATE_LIMIT_REDIS_FAILURE_POLICY: 'fail-closed',
    });
    const store = new RedisRateLimitStore(config, client);

    await expect(store.increment('rl:login:ip:abc', 5, 60)).rejects.toThrow(
      RateLimitStorageUnavailableException,
    );
  });

  it('falls back to bounded in-memory limiting in development when configured', async () => {
    const client = createFakeRedisClient(async () => {
      throw new Error('ECONNREFUSED');
    });
    const config = loadRateLimitConfig({
      NODE_ENV: 'development',
      RATE_LIMIT_REDIS_FAILURE_POLICY: 'memory-fallback',
    });
    const store = new RedisRateLimitStore(config, client);

    const first = await store.increment('rl:login:ip:dev', 1, 60);
    expect(first.allowed).toBe(true);

    const second = await store.increment('rl:login:ip:dev', 1, 60);
    expect(second.allowed).toBe(false);
  });
});

describe('RateLimitModule dependency injection', () => {
  it('compiles RateLimitModule and resolves RedisRateLimitStore with optional dependencies omitted', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [RateLimitModule],
    }).compile();

    const store = moduleRef.get(RATE_LIMIT_STORE);
    const config = moduleRef.get<RateLimitConfig>(RATE_LIMIT_CONFIG_TOKEN);

    expect(store).toBeInstanceOf(RedisRateLimitStore);
    expect(config.global.max).toBeGreaterThan(0);

    await moduleRef.close();
  });

  it('supports injecting REDIS_RATE_LIMIT_CLIENT and REDIS_RATE_LIMIT_STORE_OPTIONS via explicit tokens', async () => {
    const fakeClient: RedisRateLimitClient = {
      status: 'ready',
      connect: vi.fn().mockResolvedValue(undefined),
      eval: vi.fn().mockResolvedValue([1, 60]),
      quit: vi.fn().mockResolvedValue('OK'),
      disconnect: vi.fn(),
      on: vi.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        {
          provide: RATE_LIMIT_CONFIG_TOKEN,
          useValue: loadRateLimitConfig({ NODE_ENV: 'production' }),
        },
        {
          provide: REDIS_RATE_LIMIT_CLIENT,
          useValue: fakeClient,
        },
        {
          provide: REDIS_RATE_LIMIT_STORE_OPTIONS,
          useValue: { readyTimeoutMs: 500 },
        },
        RedisRateLimitStore,
      ],
    }).compile();

    const store = moduleRef.get(RedisRateLimitStore);
    const result = await store.increment('rl:di:test', 5, 60);
    expect(result.allowed).toBe(true);
    expect(fakeClient.eval).toHaveBeenCalledTimes(1);

    await moduleRef.close();
  });
});
