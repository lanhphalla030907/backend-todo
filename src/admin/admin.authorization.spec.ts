import {
  ExecutionContext,
  INestApplication,
  CanActivate,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../generated/prisma/enums.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

const adminService = {
  getOverview: vi.fn().mockResolvedValue({ data: { kpis: {} } }),
  getUserGrowth: vi.fn().mockResolvedValue({ data: { series: [] } }),
  getUserActivity: vi.fn().mockResolvedValue({ data: { daily: [] } }),
  getEngagement: vi.fn().mockResolvedValue({ data: { series: [] } }),
  getUsers: vi.fn().mockResolvedValue({ data: { users: [] } }),
};

/** Simulates JwtAuthGuard populating request.user based on a test header. */
class FakeJwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const role = req.headers['x-test-role'];
    if (!role) throw new UnauthorizedException('Authentication required');
    req.user = { userId: 'test-user', role };
    return true;
  }
}

describe('Admin endpoints authorization (HTTP)', () => {
  let app: INestApplication;
  const prisma = { user: { findUnique: vi.fn() } };

  beforeEach(async () => {
    vi.resetAllMocks();
    adminService.getOverview.mockResolvedValue({ data: { kpis: {} } });
    adminService.getUserGrowth.mockResolvedValue({ data: { series: [] } });
    adminService.getUserActivity.mockResolvedValue({ data: { daily: [] } });
    adminService.getEngagement.mockResolvedValue({ data: { series: [] } });
    adminService.getUsers.mockResolvedValue({ data: { users: [] } });

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        { provide: AdminService, useValue: adminService },
        { provide: PrismaService, useValue: prisma },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(FakeJwtAuthGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const endpoints = [
    '/admin/dashboard/overview',
    '/admin/dashboard/user-growth?range=30d',
    '/admin/dashboard/user-activity?range=30d',
    '/admin/dashboard/engagement?range=30d',
    '/admin/users?page=1&limit=10',
  ];

  it.each(endpoints)('returns 401 for unauthenticated requests to %s', async (path) => {
    await request(app.getHttpServer()).get(path).expect(401);
    expect(adminService.getOverview).not.toHaveBeenCalled();
  });

  it.each(endpoints)('returns 403 for USER role requests to %s', async (path) => {
    prisma.user.findUnique.mockResolvedValue({ role: Role.USER });

    await request(app.getHttpServer())
      .get(path)
      .set('x-test-role', Role.USER)
      .expect(403);
  });

  it.each(endpoints)('returns 200 for ADMIN role requests to %s', async (path) => {
    prisma.user.findUnique.mockResolvedValue({ role: Role.ADMIN });

    await request(app.getHttpServer())
      .get(path)
      .set('x-test-role', Role.ADMIN)
      .expect(200);
  });

  it('rejects invalid range and unexpected query params with 400', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: Role.ADMIN });

    await request(app.getHttpServer())
      .get('/admin/dashboard/user-growth?range=365d')
      .set('x-test-role', Role.ADMIN)
      .expect(400);

    await request(app.getHttpServer())
      .get('/admin/users?passwordHash=leak')
      .set('x-test-role', Role.ADMIN)
      .expect(400);
  });
});
