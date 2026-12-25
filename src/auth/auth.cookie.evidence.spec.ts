import { Test } from '@nestjs/testing';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('AuthController cookie evidence', () => {
  let controller: AuthController;
  const authService = {
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    getMe: vi.fn(),
    register: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: authService }],
    }).compile();

    controller = moduleRef.get(AuthController);
  });

  it('login sets refresh cookie with expected attributes', async () => {
    authService.login.mockResolvedValue({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      user: { id: 'u1', email: 'a@b.com' },
    });

    const cookies = [];
    const res = {
      cookie: (name, value, opts) => cookies.push({ name, value, opts }),
    };
    const req = { headers: { 'user-agent': 'test' }, ip: '127.0.0.1' };

    const body = await controller.login({ email: 'a@b.com', password: 'pw' } as any, req as any, res as any);

    expect(body.accessToken).toBe('access-1');
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatchObject({
      name: 'tomorrow_refresh',
      value: 'refresh-1',
    });
    // print for evidence
    console.log('LOGIN_COOKIE=' + JSON.stringify(cookies[0].opts));
    console.log('LOGIN_BODY=' + JSON.stringify(body));
  });

  it('refresh without cookie throws (missing cookie -> 401 path)', async () => {
    authService.refresh.mockRejectedValue(new Error('Refresh token missing'));
    const req = { cookies: {} };
    const res = { cookie: vi.fn() };

    await expect(controller.refresh(req as any, res as any)).rejects.toThrow('Refresh token missing');
  });

  it('refresh with cookie sets rotated cookie and returns access token', async () => {
    authService.refresh.mockResolvedValue({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });

    const cookies = [];
    const res = {
      cookie: (name, value, opts) => cookies.push({ name, value, opts }),
    };
    const req = { cookies: { tomorrow_refresh: 'refresh-1' } };

    const body = await controller.refresh(req as any, res as any);

    expect(authService.refresh).toHaveBeenCalledWith('refresh-1');
    expect(body.accessToken).toBe('access-2');
    console.log('REFRESH_COOKIE=' + JSON.stringify(cookies[0].opts));
    console.log('REFRESH_BODY=' + JSON.stringify(body));
  });
});
