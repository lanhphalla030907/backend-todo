import { createHash } from 'node:crypto';

export const NOTIFICATIONS_QUEUE_NAME = 'notifications';

export type NotificationType = 'TASK_REMINDER';

export interface NotificationJobData {
  userId: string;
  taskId: string;
  notificationType: NotificationType;
  scheduledFor: string;
}

export type NotificationJobStatus =
  | 'sent'
  | 'skipped_duplicate'
  | 'skipped_not_found'
  | 'skipped_completed'
  | 'skipped_telegram_disabled'
  | 'skipped_telegram_not_linked';

export interface NotificationJobResult {
  status: NotificationJobStatus;
}

export function buildNotificationJobId(data: NotificationJobData): string {
  const digest = createHash('sha256')
    .update(`${data.userId}:${data.notificationType}:${data.taskId}:${data.scheduledFor}`)
    .digest('hex')
    .slice(0, 24);

  return `${data.notificationType}-${data.taskId}-${digest}`;
}

export interface RedisConnectionConfig {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls?: Record<string, never>;
  maxRetriesPerRequest: null;
  lazyConnect: boolean;
}

function parseRedisPort(raw: string | undefined): number {
  const parsedPort = Number(raw ?? 6379);
  return Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
    ? parsedPort
    : 6379;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Resolves Redis connection options from environment variables.
 *
 * `REDIS_URL` (`redis://` or `rediss://`) takes precedence when provided,
 * including ACL username/password and TLS for `rediss://`. Falls back to
 * `REDIS_HOST`, `REDIS_PORT`, and `REDIS_PASSWORD` for local/legacy setups.
 *
 * Never includes credentials or raw URLs in thrown error messages.
 */
export function getRedisConnectionConfig(
  env: NodeJS.ProcessEnv = process.env,
): RedisConnectionConfig {
  const rawUrl = env.REDIS_URL?.trim();

  if (rawUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(
        'Invalid REDIS_URL: expected a valid redis:// or rediss:// URL',
      );
    }

    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
      throw new Error(
        'Invalid REDIS_URL protocol: expected redis:// or rediss://',
      );
    }

    if (!parsed.hostname) {
      throw new Error('Invalid REDIS_URL: hostname is required');
    }

    const username = parsed.username ? safeDecode(parsed.username) : undefined;
    const password = parsed.password ? safeDecode(parsed.password) : undefined;
    const port = parsed.port ? parseRedisPort(parsed.port) : 6379;
    const useTls = parsed.protocol === 'rediss:';

    return {
      host: parsed.hostname,
      port,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
      ...(useTls ? { tls: {} } : {}),
      maxRetriesPerRequest: null,
      lazyConnect: true,
    };
  }

  const password = env.REDIS_PASSWORD?.trim();

  return {
    host: env.REDIS_HOST?.trim() || '127.0.0.1',
    port: parseRedisPort(env.REDIS_PORT),
    ...(password ? { password } : {}),
    maxRetriesPerRequest: null,
    lazyConnect: true,
  };
}
