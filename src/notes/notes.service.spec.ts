import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NoteCategory } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotesService } from './notes.service.js';

const mockUserId = 'user-1';
const otherUserId = 'user-2';

const baseNote = {
  id: 'note-1',
  title: 'Sprint Notes',
  content: 'Discuss Tomorrow API milestones',
  category: NoteCategory.OTHER,
  tags: [],
  isPinned: false,
  createdAt: new Date('2026-12-24T10:00:00.000Z'),
  updatedAt: new Date('2026-12-24T10:00:00.000Z'),
};

const NOTE_SELECT = {
  id: true,
  title: true,
  content: true,
  category: true,
  tags: true,
  isPinned: true,
  createdAt: true,
  updatedAt: true,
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
    it('should create a plain-text note with default category and empty tags (backward compatibility)', async () => {
      prisma.note.create.mockResolvedValue(baseNote);

      const result = await service.create(mockUserId, {
        title: '  Sprint Notes  ',
        content: '  Discuss Tomorrow API milestones  ',
      });

      expect(prisma.note.create).toHaveBeenCalledWith({
        data: {
          title: 'Sprint Notes',
          content: 'Discuss Tomorrow API milestones',
          category: NoteCategory.OTHER,
          tags: [],
          isPinned: false,
          userId: mockUserId,
        },
        select: NOTE_SELECT,
      });
      expect(result).toEqual({
        message: 'Note created successfully',
        data: baseNote,
      });
    });

    it('should persist rich text HTML safely, strip scripts/events, normalize tags, and store category', async () => {
      const html =
        '<h2>Closures</h2><p>Key idea <script>alert(1)</script><strong>important</strong> <a href="javascript:alert(2)">bad</a> <a href="https://react.dev">docs</a></p><pre><code class="language-javascript">const x = 1;</code></pre>';
      const createdNote = {
        ...baseNote,
        title: 'JS Closures',
        content:
          '<h2>Closures</h2><p>Key idea <strong>important</strong> <a target="_blank" rel="noopener noreferrer nofollow">bad</a> <a href="https://react.dev" target="_blank" rel="noopener noreferrer nofollow">docs</a></p><pre><code class="language-javascript">const x = 1;</code></pre>',
        category: NoteCategory.PROGRAMMING,
        tags: ['javascript', 'react'],
      };
      prisma.note.create.mockResolvedValue(createdNote);

      await service.create(mockUserId, {
        title: 'JS Closures',
        content: html,
        category: NoteCategory.PROGRAMMING,
        tags: [' JavaScript ', 'REACT', 'javascript', '  '],
      });

      const call = prisma.note.create.mock.calls[0][0];
      expect(call.data.category).toBe(NoteCategory.PROGRAMMING);
      expect(call.data.tags).toEqual(['javascript', 'react']);
      expect(call.data.content).not.toContain('<script');
      expect(call.data.content).not.toContain('javascript:');
      expect(call.data.content).toContain('<code class="language-javascript">');
      expect(call.data.content).toContain('href="https://react.dev"');
      expect(call.data.content).toContain('rel="noopener noreferrer nofollow"');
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

    it('should reject empty content and empty HTML paragraphs', async () => {
      await expect(
        service.create(mockUserId, { title: 'Valid title', content: '   ' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.create(mockUserId, {
          title: 'Valid title',
          content: '<p>   <br></p>',
        }),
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

    it('should filter by search, category, and single or multiple tags', async () => {
      prisma.note.findMany.mockResolvedValue([]);
      prisma.note.count.mockResolvedValue(0);

      await service.findAll(mockUserId, {
        search: 'React',
        category: NoteCategory.PROGRAMMING,
        tag: 'TypeScript',
        page: 1,
        limit: 20,
      });

      expect(prisma.note.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: mockUserId,
            category: NoteCategory.PROGRAMMING,
            tags: { has: 'typescript' },
            OR: [
              { title: { contains: 'React', mode: 'insensitive' } },
              { content: { contains: 'React', mode: 'insensitive' } },
            ],
          },
        }),
      );

      await service.findAll(mockUserId, {
        tags: 'react, backend, React',
      });

      expect(prisma.note.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            userId: mockUserId,
            tags: { hasEvery: ['react', 'backend'] },
          },
        }),
      );
    });

    it('should support sortBy createdAt and title while keeping pinned notes first', async () => {
      prisma.note.findMany.mockResolvedValue([]);
      prisma.note.count.mockResolvedValue(0);

      await service.findAll(mockUserId, { sortBy: 'createdAt' });
      expect(prisma.note.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
        }),
      );

      await service.findAll(mockUserId, { sortBy: 'title' });
      expect(prisma.note.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          orderBy: [{ isPinned: 'desc' }, { title: 'asc' }],
        }),
      );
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

  describe('getTags', () => {
    it('should return unique sorted tags scoped to the authenticated user', async () => {
      prisma.note.findMany.mockResolvedValue([
        { tags: ['react', 'javascript'] },
        { tags: ['backend', 'React'] },
      ]);

      const result = await service.getTags(mockUserId);

      expect(prisma.note.findMany).toHaveBeenCalledWith({
        where: { userId: mockUserId },
        select: { tags: true },
      });
      expect(result).toEqual({
        data: ['backend', 'javascript', 'react'],
      });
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
      const updatedNote = {
        ...baseNote,
        title: 'Updated Notes',
        category: NoteCategory.STUDY,
        tags: ['notes'],
      };
      prisma.note.findFirst.mockResolvedValue(baseNote);
      prisma.note.update.mockResolvedValue(updatedNote);

      const result = await service.update(mockUserId, 'note-1', {
        title: 'Updated Notes',
        category: NoteCategory.STUDY,
        tags: ['Notes'],
      });

      expect(prisma.note.update).toHaveBeenCalledWith({
        where: { id: 'note-1', userId: mockUserId },
        data: {
          title: 'Updated Notes',
          category: NoteCategory.STUDY,
          tags: ['notes'],
        },
        select: NOTE_SELECT,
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
