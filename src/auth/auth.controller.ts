import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { AuthService } from './auth.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RateLimit } from '../rate-limit/rate-limit.decorator.js';

const REFRESH_COOKIE_NAME = 'tomorrow_refresh';
const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function parseSameSite(raw: string | undefined): CookieOptions['sameSite'] {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'strict' || normalized === 'none' || normalized === 'lax') {
    return normalized;
  }
  return 'lax';
}

export function getRefreshCookieBaseOptions(
  env: NodeJS.ProcessEnv = process.env,
): CookieOptions {
  const isProduction = env.NODE_ENV?.trim().toLowerCase() === 'production';
  const defaultPath = isProduction ? '/api/auth' : '/auth';
  const path = env.REFRESH_COOKIE_PATH?.trim() || defaultPath;
  const sameSite = parseSameSite(env.REFRESH_COOKIE_SAME_SITE);

  return {
    httpOnly: true,
    secure: isProduction || sameSite === 'none',
    sameSite,
    path,
  };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @RateLimit('register')
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('login')
  @RateLimit('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(dto, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, {
      ...getRefreshCookieBaseOptions(),
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
    });

    return {
      message: 'Login successful',
      accessToken: result.accessToken,
      user: result.user,
    };
  }
  @Post('refresh')
  @RateLimit('refresh')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.refresh(
      req.cookies?.tomorrow_refresh,
    );

    res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, {
      ...getRefreshCookieBaseOptions(),
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
    });

    return {
      message: 'Token refreshed successfully',
      accessToken: result.accessToken,
    };
  }

  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.authService.logout(req.cookies?.tomorrow_refresh);

    res.clearCookie(REFRESH_COOKIE_NAME, getRefreshCookieBaseOptions());

    return { message: 'Logout successful' };
  }
  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getMe(@CurrentUser('userId') userId: string) {
    return this.authService.getMe(userId);
  }
}
