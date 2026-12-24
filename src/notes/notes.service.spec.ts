import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotesService } from './notes.service.js';

const mockUserId = 'user-1';
const otherUserId = 'user-2';

const baseNote = {
  id: 'note-1',
  title: 'Sprint Notes',
  content: 'Discuss Tomorrow API milestones',
  isPinned: false,
  createdAt: new Date('2026-12-24T10:00:00.000Z'),
  updatedAt: new Date('2026-12-24T10:00:00.000Z'),
};

describe('NotesService', () => {
  let service: NotesService;
  let prisma: {
    note: {
      create: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      deleteMany: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(async () => {
    prisma = {
      note: {
        create: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
        deleteMany: vi.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotesService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<NotesService>(NotesService);
  });

  describe('create', () => {
    it('should create a note successfully', async () => {
      prisma.note.create.mockResolvedValue(baseNote);

      const result = await service.create(mockUserId, {
        title: '  Sprint Notes  ',
        content: '  Discuss Tomorrow API milestones  ',
      });

      expect(prisma.note.create).toHaveBeenCalledWith({
        data: {
          title: 'Sprint Notes',
          content: 'Discuss Tomorrow API milestones',
          isPinned: false,
          userId: mockUserId,
        },
        select: {
          id: true,
          title: true,
          content: true,
          isPinned: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      expect(result).toEqual({
        message: 'Note created successfully',
        data: baseNote,
      });
    });

    it('should allow creating a pinned note', async () => {
      const pinnedNote = { ...baseNote, isPinned: true };
      prisma.note.create.mockResolvedValue(pinnedNote);

      const result = await service.create(mockUserId, {
        title: 'Pinned',
        content: 'Important content',
        isPinned: true,
      });

      expect(prisma.note.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isPinned: true, userId: mockUserId }),
        }),
      );
      expect(result.data.isPinned).toBe(true);
    });

    it('should reject an empty title', async () => {
      await expect(
        service.create(mockUserId, { title: '   ', content: 'Valid content' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.note.create).not.toHaveBeenCalled();
    });

    it('should reject empty content', async () => {
      await expect(
        service.create(mockUserId, { title: 'Valid title', content: '   ' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.note.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('should return only the current user notes ordered with pinned first', async () => {
      prisma.note.findMany.mockResolvedValue([baseNote]);
      prisma.note.count.mockResolvedValue(1);

      const result = await service.findAll(mockUserId, {});

      expect(prisma.note.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUserId },
          orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }],
          skip: 0,
          take: 10,
        }),
      );
      expect(prisma.note.count).toHaveBeenCalledWith({
        where: { userId: mockUserId },
      });
      expect(result).toEqual({
        data: [baseNote],
        pagination: {
          page: 1,
          limit: 10,
          total: 1,
          totalPages: 1,
        },
      });
    });

    it('should support search and pagination', async () => {
      prisma.note.findMany.mockResolvedValue([]);
      prisma.note.count.mockResolvedValue(15);

      const result = await service.findAll(mockUserId, {
        search: 'API',
        page: 2,
        limit: 5,
      });

      expect(prisma.note.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: mockUserId,
            OR: [
              { title: { contains: 'API', mode: 'insensitive' } },
              { content: { contains: 'API', mode: 'insensitive' } },
            ],
          },
          skip: 5,
          take: 5,
        }),
      );
      expect(result.pagination).toEqual({
        page: 2,
        limit: 5,
        total: 15,
        totalPages: 3,
      });
    });

    it('should return totalPages 0 when there are no notes', async () => {
      prisma.note.findMany.mockResolvedValue([]);
      prisma.note.count.mockResolvedValue(0);

      const result = await service.findAll(mockUserId, {});

      expect(result.pagination.totalPages).toBe(0);
    });
  });

  describe('findOne', () => {
    it('should return a note owned by the current user', async () => {
      prisma.note.findFirst.mockResolvedValue(baseNote);

      const result = await service.findOne(mockUserId, 'note-1');

      expect(prisma.note.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'note-1', userId: mockUserId },
        }),
      );
      expect(result).toEqual({ data: baseNote });
    });

    it('should throw NotFoundException when note does not exist or belongs to another user', async () => {
      prisma.note.findFirst.mockResolvedValue(null);

      await expect(service.findOne(otherUserId, 'note-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('should update only provided fields without overwriting others', async () => {
      const updatedNote = { ...baseNote, title: 'Updated Notes' };
      prisma.note.findFirst.mockResolvedValue(baseNote);
      prisma.note.update.mockResolvedValue(updatedNote);

      const result = await service.update(mockUserId, 'note-1', {
        title: 'Updated Notes',
      });

      expect(prisma.note.update).toHaveBeenCalledWith({
        where: { id: 'note-1', userId: mockUserId },
        data: { title: 'Updated Notes' },
        select: {
          id: true,
          title: true,
          content: true,
          isPinned: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      expect(result).toEqual({
        message: 'Note updated successfully',
        data: updatedNote,
      });
    });

    it('should return existing note when no fields are provided', async () => {
      prisma.note.findFirst.mockResolvedValue(baseNote);

      const result = await service.update(mockUserId, 'note-1', {});

      expect(prisma.note.update).not.toHaveBeenCalled();
      expect(result).toEqual({
        message: 'Note updated successfully',
        data: baseNote,
      });
    });

    it('should reject invalid blank title on update', async () => {
      prisma.note.findFirst.mockResolvedValue(baseNote);

      await expect(
        service.update(mockUserId, 'note-1', { title: '   ' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.note.update).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when updating another user note', async () => {
      prisma.note.findFirst.mockResolvedValue(null);

      await expect(
        service.update(otherUserId, 'note-1', { title: 'Hack' }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.note.update).not.toHaveBeenCalled();
    });
  });

  describe('togglePin', () => {
    it('should pin an unpinned note', async () => {
      const pinnedNote = { ...baseNote, isPinned: true };
      prisma.note.findFirst.mockResolvedValue({ id: 'note-1', isPinned: false });
      prisma.note.update.mockResolvedValue(pinnedNote);

      const result = await service.togglePin(mockUserId, 'note-1');

      expect(prisma.note.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'note-1', userId: mockUserId },
          data: { isPinned: true },
        }),
      );
      expect(result).toEqual({
        message: 'Note pinned successfully',
        data: pinnedNote,
      });
    });

    it('should unpin a pinned note', async () => {
      const unpinnedNote = { ...baseNote, isPinned: false };
      prisma.note.findFirst.mockResolvedValue({ id: 'note-1', isPinned: true });
      prisma.note.update.mockResolvedValue(unpinnedNote);

      const result = await service.togglePin(mockUserId, 'note-1');

      expect(prisma.note.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'note-1', userId: mockUserId },
          data: { isPinned: false },
        }),
      );
      expect(result).toEqual({
        message: 'Note unpinned successfully',
        data: unpinnedNote,
      });
    });

    it('should throw NotFoundException when toggling another user note', async () => {
      prisma.note.findFirst.mockResolvedValue(null);

      await expect(service.togglePin(otherUserId, 'note-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('remove', () => {
    it('should delete a note owned by the current user', async () => {
      prisma.note.deleteMany.mockResolvedValue({ count: 1 });

      const result = await service.remove(mockUserId, 'note-1');

      expect(prisma.note.deleteMany).toHaveBeenCalledWith({
        where: { id: 'note-1', userId: mockUserId },
      });
      expect(result).toEqual({ message: 'Note deleted successfully' });
    });

    it('should throw NotFoundException when deleting a missing or other user note', async () => {
      prisma.note.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.remove(otherUserId, 'note-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
