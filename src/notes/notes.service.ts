import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { CreateNoteDto } from './dto/create-note.dto.js';
import { UpdateNoteDto } from './dto/update-note.dto.js';
import { QueryNoteDto } from './dto/query-note.dto.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

const NOTE_SELECT = {
  id: true,
  title: true,
  content: true,
  isPinned: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class NotesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateNoteDto) {
    const title = this.validateNonEmptyText(dto.title, 'title');
    const content = this.validateNonEmptyText(dto.content, 'content');

    const data: Prisma.NoteUncheckedCreateInput = {
      title,
      content,
      isPinned: dto.isPinned ?? false,
      userId,
    };

    const note = await this.prisma.note.create({
      data,
      select: NOTE_SELECT,
    });

    return {
      message: 'Note created successfully',
      data: note,
    };
  }

  async findAll(userId: string, query: QueryNoteDto = {}) {
    const page =
      query.page && Number.isInteger(query.page) && query.page >= 1
        ? query.page
        : DEFAULT_PAGE;
    const limit =
      query.limit && Number.isInteger(query.limit) && query.limit >= 1
        ? Math.min(query.limit, MAX_LIMIT)
        : DEFAULT_LIMIT;
    const skip = (page - 1) * limit;

    const where: Prisma.NoteWhereInput = { userId };

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { content: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [notes, total] = await Promise.all([
      this.prisma.note.findMany({
        where,
        select: NOTE_SELECT,
        orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.note.count({ where }),
    ]);

    return {
      data: notes,
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async findOne(userId: string, id: string) {
    const note = await this.prisma.note.findFirst({
      where: { id, userId },
      select: NOTE_SELECT,
    });

    if (!note) {
      throw new NotFoundException('Note not found');
    }

    return {
      data: note,
    };
  }

  async update(userId: string, id: string, dto: UpdateNoteDto) {
    const existing = await this.prisma.note.findFirst({
      where: { id, userId },
      select: NOTE_SELECT,
    });

    if (!existing) {
      throw new NotFoundException('Note not found');
    }

    const updateData: Prisma.NoteUncheckedUpdateInput = {};

    if (dto.title !== undefined) {
      updateData.title = this.validateNonEmptyText(dto.title, 'title');
    }

    if (dto.content !== undefined) {
      updateData.content = this.validateNonEmptyText(dto.content, 'content');
    }

    if (dto.isPinned !== undefined) {
      updateData.isPinned = dto.isPinned;
    }

    if (Object.keys(updateData).length === 0) {
      return {
        message: 'Note updated successfully',
        data: existing,
      };
    }

    const updated = await this.prisma.note.update({
      where: { id: existing.id, userId },
      data: updateData,
      select: NOTE_SELECT,
    });

    return {
      message: 'Note updated successfully',
      data: updated,
    };
  }

  async togglePin(userId: string, id: string) {
    const existing = await this.prisma.note.findFirst({
      where: { id, userId },
      select: { id: true, isPinned: true },
    });

    if (!existing) {
      throw new NotFoundException('Note not found');
    }

    const nextPinned = !existing.isPinned;

    const note = await this.prisma.note.update({
      where: { id: existing.id, userId },
      data: { isPinned: nextPinned },
      select: NOTE_SELECT,
    });

    return {
      message: nextPinned
        ? 'Note pinned successfully'
        : 'Note unpinned successfully',
      data: note,
    };
  }

  async remove(userId: string, id: string) {
    const deleted = await this.prisma.note.deleteMany({
      where: { id, userId },
    });

    if (deleted.count === 0) {
      throw new NotFoundException('Note not found');
    }

    return {
      message: 'Note deleted successfully',
    };
  }

  private validateNonEmptyText(value: unknown, fieldName: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new BadRequestException(`${fieldName} cannot be empty`);
    }

    return value.trim();
  }
}
