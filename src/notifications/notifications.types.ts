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

export function getRedisConnectionConfig(): {
  host: string;
  port: number;
  password?: string;
  maxRetriesPerRequest: null;
  lazyConnect: boolean;
} {
  const parsedPort = Number(process.env.REDIS_PORT ?? 6379);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : 6379;

  const password = process.env.REDIS_PASSWORD?.trim();

  return {
    host: process.env.REDIS_HOST?.trim() || '127.0.0.1',
    port,
    ...(password ? { password } : {}),
    maxRetriesPerRequest: null,
    lazyConnect: true,
  };
}
