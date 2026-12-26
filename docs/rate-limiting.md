# API Rate Limiting

The Tomorrow backend enforces configurable, Redis-backed API rate limiting across all HTTP endpoints using a global NestJS guard (`RateLimitGuard`).

## Rate-Limit Policies

| Endpoint | Policy Key | Default Limit | Window (TTL) | Identity Bucket |
|---|---|---:|---:|---|
| Global API (all other HTTP routes) | `global` | 100 requests | 60 seconds | Authenticated user ID, else client IP |
| `POST /auth/login` | `login` | 5 requests | 60 seconds | Client IP |
| `POST /auth/register` | `register` | 3 requests | 60 seconds | Client IP |
| `POST /auth/refresh` | `refresh` | 10 requests | 60 seconds | Client IP |
| `POST /telegram/webhook` | `telegramWebhook` | 60 requests | 60 seconds | Client IP |

Internal BullMQ notification workers do not pass through NestJS HTTP guards and are never rate-limited.

The `GET /` health-check endpoint is explicitly exempted via `@SkipRateLimit()` so brief Redis blips do not cause Render health-check failures or container restart loops. No other API routes are exempted.

## Response Headers & HTTP 429

Every rate-limited HTTP response includes:

- `X-RateLimit-Limit`: Maximum requests allowed in the current window.
- `X-RateLimit-Remaining`: Remaining requests allowed in the current window.
- `X-RateLimit-Reset`: Unix epoch timestamp (seconds) when the current window resets.

When a client exceeds its quota, the API returns **HTTP 429 Too Many Requests** with:

- Header `Retry-After`: Seconds until the client may retry (`>= 1`).
- JSON body:
  ```json
  {
    "statusCode": 429,
    "message": "Too many requests. Please try again later.",
    "error": "Too Many Requests",
    "retryAfter": 42
  }
  ```

## Environment Variables

All settings are validated at startup. Invalid values cause the application to fail fast.

| Variable | Default | Description |
|---|---:|---|
| `RATE_LIMIT_GLOBAL_MAX` | `100` | Max requests per window for general API routes. |
| `RATE_LIMIT_GLOBAL_WINDOW_SECONDS` | `60` | Window duration in seconds for general API routes. |
| `RATE_LIMIT_LOGIN_MAX` | `5` | Max requests per window for `POST /auth/login`. |
| `RATE_LIMIT_LOGIN_WINDOW_SECONDS` | `60` | Window duration in seconds for `POST /auth/login`. |
| `RATE_LIMIT_REGISTER_MAX` | `3` | Max requests per window for `POST /auth/register`. |
| `RATE_LIMIT_REGISTER_WINDOW_SECONDS` | `60` | Window duration in seconds for `POST /auth/register`. |
| `RATE_LIMIT_REFRESH_MAX` | `10` | Max requests per window for `POST /auth/refresh`. |
| `RATE_LIMIT_REFRESH_WINDOW_SECONDS` | `60` | Window duration in seconds for `POST /auth/refresh`. |
| `RATE_LIMIT_TELEGRAM_WEBHOOK_MAX` | `60` | Max requests per window for `POST /telegram/webhook`. |
| `RATE_LIMIT_TELEGRAM_WEBHOOK_WINDOW_SECONDS` | `60` | Window duration in seconds for `POST /telegram/webhook`. |
| `RATE_LIMIT_REDIS_FAILURE_POLICY` | `fail-closed` (prod) / `memory-fallback` (dev) | Behavior when Redis is unreachable. |
| `TRUST_PROXY_HOPS` | `0` | Exact number of trusted reverse-proxy hops (`1` on Render, `0` locally). |

## Redis Requirements & Connection Design

The rate limiter reuses `getRedisConnectionConfig()`, which supports:

- `REDIS_URL` (takes precedence when set), including `redis://`, `rediss://` (TLS with standard certificate verification), and ACL `username`/`password`.
- Legacy fallback to `REDIS_HOST`, `REDIS_PORT`, and `REDIS_PASSWORD` when `REDIS_URL` is unset.

- **Atomic counters**: Uses a Redis Lua script to execute `INCR` + `EXPIRE` atomically so keys cannot leak without a TTL.
- **Privacy**: Redis keys are hashed with SHA-256 (`rl:<policy>:<user|ip>:<hash>`). Raw IP addresses, user IDs, credentials, and connection URLs are never stored in Redis or written to logs.
- **Single non-blocking connection**: `RedisRateLimitStore` maintains one shared `ioredis` connection (`maxRetriesPerRequest: 1`, `enableOfflineQueue: false`, `connectTimeout: 2000`, `commandTimeout: 2000`). It connects eagerly in `onModuleInit()`, deduplicates concurrent readiness waits with a bounded timeout, lets `ioredis` handle reconnects automatically during `connecting`/`reconnecting`/`close`, and recreates the client only if its lifecycle reaches `end`. It is intentionally separate from BullMQ's blocking `Worker` connection so blocking queue commands never stall HTTP rate-limit checks.

### Redis Failure Policy

- **Production (`fail-closed`, default when `NODE_ENV=production`)**: If Redis is unreachable, requests fail with **HTTP 503 Service Unavailable** (`Rate limiting service temporarily unavailable`). Rate limiting is never silently disabled.
- **Development (`memory-fallback`, default when `NODE_ENV!=production`)**: Falls back to a bounded in-memory fixed-window store (`max 10,000 keys`) so local development remains functional without a running Redis server.

## Production Deployment (Render)

1. Provision a Redis instance and configure `REDIS_URL` (supports `redis://` and `rediss://` TLS with ACL auth) — or set `REDIS_HOST`, `REDIS_PORT`, and `REDIS_PASSWORD`.
2. Set `NODE_ENV=production` (matched case-insensitively).
3. **Required on Render:** Set `TRUST_PROXY_HOPS=1` so Express resolves `req.ip` from Render's single reverse-proxy hop without trusting arbitrary client-supplied `X-Forwarded-For` headers. The server logs a startup warning if `NODE_ENV=production` and `TRUST_PROXY_HOPS=0`.
4. Keep `RATE_LIMIT_REDIS_FAILURE_POLICY=fail-closed` (or omit it in production to use the safe default).

## Verifying HTTP 429 Responses

Against a running server (e.g. `http://localhost:3000`):

```bash
# Send 6 login requests (default limit is 5 per 60s); the 6th should return HTTP 429
for i in {1..6}; do
  echo "Request $i:"
  curl -i -s -X POST http://localhost:3000/auth/login \
    -H "Content-Type: application/json" \
    -d '{"email":"nobody@example.com","password":"wrong-password"}' | head -n 12
done
```

Verify the 6th response includes:

- `HTTP/1.1 429 Too Many Requests`
- `Retry-After: <seconds>`
- `X-RateLimit-Limit: 5`
- `X-RateLimit-Remaining: 0`
