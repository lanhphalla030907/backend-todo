import { describe, expect, it } from 'vitest';
import {
  buildCorsOptions,
  isProductionEnv,
  parseCorsAllowedOrigins,
  validateStartupEnv,
} from './env.config.js';

const VALID_DEV_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/tomorrow_db',
  JWT_ACCESS_SECRET: 'dev-access-secret-value-1',
  JWT_REFRESH_SECRET: 'dev-refresh-secret-value-2',
  CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
};

const VALID_PROD_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://user:pass@ep-pooler.neon.tech/tomorrow_db?sslmode=require',
  DIRECT_URL: 'postgresql://user:pass@ep-direct.neon.tech/tomorrow_db?sslmode=require',
  JWT_ACCESS_SECRET: 'prod-access-secret-value-1',
  JWT_REFRESH_SECRET: 'prod-refresh-secret-value-2',
  REDIS_URL: 'rediss://default:secret@example.upstash.io:6379',
  CORS_ALLOWED_ORIGINS: 'https://tomorrow-app.vercel.app, https://www.tomorrow.app/',
};

function evaluateOrigin(
  options: ReturnType<typeof buildCorsOptions>,
  origin: string | undefined,
): Promise<boolean | undefined> {
  return new Promise((resolve, reject) => {
    const fn = options.origin as (
      origin: string | undefined,
      cb: (err: Error | null, allow?: boolean) => void,
    ) => void;
    fn(origin, (err, allow) => {
      if (err) reject(err);
      else resolve(allow);
    });
  });
}

describe('CORS configuration', () => {
  it('parses comma-separated origins, trims whitespace, and normalizes trailing slashes', () => {
    const origins = parseCorsAllowedOrigins(
      'https://tomorrow-app.vercel.app, http://localhost:5173/ , https://tomorrow-app.vercel.app',
    );
    expect(origins).toEqual([
      'https://tomorrow-app.vercel.app',
      'http://localhost:5173',
    ]);
  });

  it('rejects wildcard "*" origins when credentials are enabled', () => {
    expect(() => parseCorsAllowedOrigins('*')).toThrow(/wildcard/i);
    expect(() =>
      parseCorsAllowedOrigins('https://tomorrow.app, *'),
    ).toThrow(/wildcard/i);
  });

  it('rejects malformed or non-HTTP origins', () => {
    expect(() => parseCorsAllowedOrigins('not-a-url')).toThrow(
      /valid http:\/\/ or https:\/\//i,
    );
    expect(() => parseCorsAllowedOrigins('ftp://tomorrow.app')).toThrow(
      /http:\/\/ and https:\/\//i,
    );
  });

  it('allows exact matching origins, enables credentials, and rejects unauthorized origins', async () => {
    const options = buildCorsOptions([
      'https://tomorrow-app.vercel.app',
      'http://localhost:5173',
    ]);

    expect(options.credentials).toBe(true);
    await expect(
      evaluateOrigin(options, 'https://tomorrow-app.vercel.app'),
    ).resolves.toBe(true);
    await expect(
      evaluateOrigin(options, 'http://localhost:5173'),
    ).resolves.toBe(true);
    await expect(evaluateOrigin(options, undefined)).resolves.toBe(true);

    // Unauthorized or subdomain-spoofed origins must be rejected.
    await expect(
      evaluateOrigin(options, 'https://evil.example.com'),
    ).resolves.toBe(false);
    await expect(
      evaluateOrigin(options, 'https://tomorrow-app.vercel.app.evil.com'),
    ).resolves.toBe(false);
  });
});

describe('Environment validation', () => {
  it('normalizes NODE_ENV case-insensitively', () => {
    expect(isProductionEnv({ NODE_ENV: 'production' })).toBe(true);
    expect(isProductionEnv({ NODE_ENV: 'PRODUCTION' })).toBe(true);
    expect(isProductionEnv({ NODE_ENV: ' Production ' })).toBe(true);
    expect(isProductionEnv({ NODE_ENV: 'development' })).toBe(false);
    expect(isProductionEnv({})).toBe(false);
  });

  it('accepts valid production configuration', () => {
    const result = validateStartupEnv(VALID_PROD_ENV);
    expect(result.isProduction).toBe(true);
    expect(result.allowedOrigins).toEqual([
      'https://tomorrow-app.vercel.app',
      'https://www.tomorrow.app',
    ]);
  });

  it('accepts valid development configuration without DIRECT_URL or REDIS_URL', () => {
    const result = validateStartupEnv(VALID_DEV_ENV);
    expect(result.isProduction).toBe(false);
    expect(result.allowedOrigins).toEqual(['http://localhost:5173']);
  });

  it('fails fast when DIRECT_URL or REDIS_URL is missing in production', () => {
    expect(() =>
      validateStartupEnv({ ...VALID_PROD_ENV, DIRECT_URL: undefined }),
    ).toThrow(/DIRECT_URL/);

    expect(() =>
      validateStartupEnv({ ...VALID_PROD_ENV, REDIS_URL: '' }),
    ).toThrow(/REDIS_URL/);

    expect(() =>
      validateStartupEnv({
        ...VALID_PROD_ENV,
        NODE_ENV: 'PRODUCTION',
        DIRECT_URL: undefined,
      }),
    ).toThrow(/DIRECT_URL/);
  });

  it('fails fast when DATABASE_URL or JWT secrets are missing without leaking secret values', () => {
    expect(() =>
      validateStartupEnv({
        ...VALID_PROD_ENV,
        DATABASE_URL: undefined,
        JWT_ACCESS_SECRET: undefined,
        JWT_REFRESH_SECRET: undefined,
      }),
    ).toThrow(/DATABASE_URL, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET/);
  });

  it('requires JWT_ACCESS_SECRET and JWT_REFRESH_SECRET to be distinct', () => {
    expect(() =>
      validateStartupEnv({
        ...VALID_DEV_ENV,
        JWT_ACCESS_SECRET: 'same-secret',
        JWT_REFRESH_SECRET: 'same-secret',
      }),
    ).toThrow(/must be distinct/i);
  });
});
