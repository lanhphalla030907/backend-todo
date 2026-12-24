import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  DEFAULT_REMINDER_MINUTES,
  NotificationsService,
} from '../notifications/notifications.service.js';
import { CreateTaskDto } from './dto/create-task.dto.js';
import { UpdateTaskDto } from './dto/update-task.dto.js';
import { QueryTaskDto } from './dto/query-task.dto.js';

const DEFAULT_TIMEZONE = 'Asia/Phnom_Penh';
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

const TASK_SELECT = {
  id: true,
  title: true,
  description: true,
  scheduledAt: true,
  alertAt: true,
  isDone: true,
  createdAt: true,
  updatedAt: true,
} as const;

function isValidTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const parts = formatter.formatToParts(date);
  const values: Record<string, number> = {};

  for (const part of parts) {
    if (part.type !== 'literal') {
      values[part.type] = Number(part.value);
    }
  }

  const hour = values.hour === 24 ? 0 : values.hour;
  const asUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    hour,
    values.minute,
    values.second,
  );

  return asUtc - date.getTime();
}

export function getUtcRangeForLocalDate(
  dateStr: string,
  timeZone: string,
): { start: Date; end: Date } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new BadRequestException('date must be in YYYY-MM-DD format');
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new BadRequestException('date must be a valid calendar date');
  }

  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;

  const guessStartUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const startOffset1 = getTimeZoneOffsetMs(new Date(guessStartUtc), tz);
  let startMs = guessStartUtc - startOffset1;
  const startOffset2 = getTimeZoneOffsetMs(new Date(startMs), tz);
  startMs = guessStartUtc - startOffset2;

  const guessEndUtc = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0);
  const endOffset1 = getTimeZoneOffsetMs(new Date(guessEndUtc), tz);
  let endMs = guessEndUtc - endOffset1;
  const endOffset2 = getTimeZoneOffsetMs(new Date(endMs), tz);
  endMs = guessEndUtc - endOffset2;

  return {
    start: new Date(startMs),
    end: new Date(endMs),
  };
}

@Injectable()
export class TasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async create(userId: string, dto: CreateTaskDto) {
    const title = this.validateTitle(dto.title);
    const scheduledAt = this.parseIsoDate(dto.scheduledAt, 'scheduledAt');
    const alertAt =
      dto.alertAt !== undefined && dto.alertAt !== null
        ? this.parseIsoDate(dto.alertAt, 'alertAt')
        : null;

    this.validateAlertBeforeOrEqualScheduled(alertAt, scheduledAt);

    const data: Prisma.TaskUncheckedCreateInput = {
      title,
      description:
        dto.description === undefined
          ? null
          : dto.description === null
            ? null
            : dto.description.trim(),
      scheduledAt,
      alertAt,
      isDone: false,
      userId,
    };

    const task = await this.prisma.task.create({
      data,
      select: TASK_SELECT,
    });

    if (!task.isDone) {
      const reminderMinutesBefore = task.alertAt
        ? undefined
        : await this.getReminderMinutesBefore(userId);
      await this.notificationsService.scheduleTaskReminder(
        userId,
        task,
        reminderMinutesBefore,
      );
    }

    return {
      message: 'Task created successfully',
      data: task,
    };
  }

  async findAll(userId: string, query: QueryTaskDto = {}) {
    const page =
      query.page && Number.isInteger(query.page) && query.page >= 1
        ? query.page
        : DEFAULT_PAGE;
    const limit =
      query.limit && Number.isInteger(query.limit) && query.limit >= 1
        ? Math.min(query.limit, MAX_LIMIT)
        : DEFAULT_LIMIT;
    const skip = (page - 1) * limit;

    const where: Prisma.TaskWhereInput = { userId };

    if (query.date) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { timezone: true },
      });

      const timezone = user?.timezone || DEFAULT_TIMEZONE;
      const { start, end } = getUtcRangeForLocalDate(query.date, timezone);
      where.scheduledAt = {
        gte: start,
        lt: end,
      };
    }

    if (query.status === 'completed') {
      where.isDone = true;
    } else if (query.status === 'pending') {
      where.isDone = false;
    }

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [tasks, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        select: TASK_SELECT,
        orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.task.count({ where }),
    ]);

    return {
      data: tasks,
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async findOne(userId: string, id: string) {
    const task = await this.prisma.task.findFirst({
      where: { id, userId },
      select: TASK_SELECT,
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    return {
      data: task,
    };
  }

  async update(userId: string, id: string, dto: UpdateTaskDto) {
    const existing = await this.prisma.task.findFirst({
      where: { id, userId },
      select: TASK_SELECT,
    });

    if (!existing) {
      throw new NotFoundException('Task not found');
    }

    const updateData: Prisma.TaskUncheckedUpdateInput = {};

    if (dto.title !== undefined) {
      updateData.title = this.validateTitle(dto.title);
    }

    if (dto.description !== undefined) {
      updateData.description =
        dto.description === null ? null : dto.description.trim();
    }

    let nextScheduledAt = existing.scheduledAt;
    if (dto.scheduledAt !== undefined) {
      nextScheduledAt = this.parseIsoDate(dto.scheduledAt, 'scheduledAt');
      updateData.scheduledAt = nextScheduledAt;
    }

    let nextAlertAt: Date | null = existing.alertAt;
    if (dto.alertAt !== undefined) {
      nextAlertAt =
        dto.alertAt === null
          ? null
          : this.parseIsoDate(dto.alertAt, 'alertAt');
      updateData.alertAt = nextAlertAt;
    }

    this.validateAlertBeforeOrEqualScheduled(nextAlertAt, nextScheduledAt);

    if (Object.keys(updateData).length === 0) {
      return {
        message: 'Task updated successfully',
        data: existing,
      };
    }

    const updated = await this.prisma.task.update({
      where: { id: existing.id, userId },
      data: updateData,
      select: TASK_SELECT,
    });

    if (dto.scheduledAt !== undefined || dto.alertAt !== undefined) {
      const reminderMinutesBefore = updated.alertAt
        ? undefined
        : await this.getReminderMinutesBefore(userId);
      await this.notificationsService.rescheduleTaskReminder(
        userId,
        updated,
        reminderMinutesBefore,
      );
    }

    return {
      message: 'Task updated successfully',
      data: updated,
    };
  }

  async complete(userId: string, id: string) {
    return this.setCompletionStatus(userId, id, true);
  }

  async undo(userId: string, id: string) {
    return this.setCompletionStatus(userId, id, false);
  }

  async remove(userId: string, id: string) {
    const deleted = await this.prisma.task.deleteMany({
      where: { id, userId },
    });

    if (deleted.count === 0) {
      throw new NotFoundException('Task not found');
    }

    await this.notificationsService.cancelTaskReminder(id);

    return {
      message: 'Task deleted successfully',
    };
  }

  private async setCompletionStatus(
    userId: string,
    id: string,
    isDone: boolean,
  ) {
    const existing = await this.prisma.task.findFirst({
      where: { id, userId },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Task not found');
    }

    const task = await this.prisma.task.update({
      where: { id: existing.id, userId },
      data: { isDone },
      select: TASK_SELECT,
    });

    if (isDone) {
      await this.notificationsService.cancelTaskReminder(task.id);
    } else {
      const reminderMinutesBefore = task.alertAt
        ? undefined
        : await this.getReminderMinutesBefore(userId);
      await this.notificationsService.rescheduleTaskReminder(
        userId,
        task,
        reminderMinutesBefore,
      );
    }

    return {
      message: isDone
        ? 'Task marked as completed'
        : 'Task marked as not completed',
      data: task,
    };
  }

  private async getReminderMinutesBefore(userId: string): Promise<number> {
    const setting = await this.prisma.notificationSetting.findUnique({
      where: { userId },
      select: { reminderMinutesBefore: true },
    });

    return setting?.reminderMinutesBefore ?? DEFAULT_REMINDER_MINUTES;
  }

  private validateTitle(title: unknown): string {
    if (typeof title !== 'string' || title.trim().length === 0) {
      throw new BadRequestException('title cannot be empty');
    }

    return title.trim();
  }

  private parseIsoDate(value: unknown, fieldName: string): Date {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new BadRequestException(
        `${fieldName} must be a valid ISO 8601 date string`,
      );
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(
        `${fieldName} must be a valid ISO 8601 date string`,
      );
    }

    return parsed;
  }

  private validateAlertBeforeOrEqualScheduled(
    alertAt: Date | null,
    scheduledAt: Date,
  ): void {
    if (alertAt && alertAt.getTime() > scheduledAt.getTime()) {
      throw new BadRequestException(
        'alertAt must not be later than scheduledAt',
      );
    }
  }
}
