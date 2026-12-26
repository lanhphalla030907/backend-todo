import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { randomUUID } from 'crypto';

import { PrismaService } from '../prisma/prisma.service.js';
import { Role } from '../generated/prisma/enums.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException('Email already registered');
    }

    const passwordHash = await argon2.hash(dto.password, {
      type: argon2.argon2id,
    });

    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email,
        passwordHash,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        timezone: true,
        createdAt: true,
      },
    });

    return {
      message: 'Registration successful',
      user,
    };
  }

  async login(
    dto: LoginDto,
    metadata: { userAgent?: string; ipAddress?: string },
  ) {
    const email = dto.email.toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const passwordValid = await argon2.verify(user.passwordHash, dto.password);

    if (!passwordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    // Create unique session ID
    const sessionId = randomUUID();

    // Generate access token
    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

    // Generate refresh token
    const refreshToken = await this.jwtService.signAsync(
      {
        sub: user.id,
        sid: sessionId,
      },
      {
        secret: process.env.JWT_REFRESH_SECRET!,
        expiresIn: '7d',
      },
    );

    // Hash refresh token before storing it
    const refreshTokenHash = await argon2.hash(refreshToken);

    // Save session
    await this.prisma.authSession.create({
      data: {
        id: sessionId,
        refreshTokenHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        userAgent: metadata.userAgent,
        ipAddress: metadata.ipAddress,
        userId: user.id,
      },
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        timezone: user.timezone,
      },
    };
  }
  async refresh(refreshToken: string) {
    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token missing');
    }

    let payload: { sub: string; sid: string };

    try {
      payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const session = await this.prisma.authSession.findUnique({
      where: { id: payload.sid },
      include: {
        user: { select: { role: true, email: true } },
      },
    });

    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt ||
      session.expiresAt <= new Date()
    ) {
      throw new UnauthorizedException('Session expired or revoked');
    }

    const validToken = await argon2.verify(
      session.refreshTokenHash,
      refreshToken,
    );

    if (!validToken) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Generate new access token with the latest role from the database
    const accessToken = await this.jwtService.signAsync({
      sub: payload.sub,
      email: session.user.email,
      role: session.user.role,
    });

    // Generate new refresh token for the same session
    const newRefreshToken = await this.jwtService.signAsync(
      {
        sub: payload.sub,
        sid: payload.sid,
      },
      {
        secret: process.env.JWT_REFRESH_SECRET!,
        expiresIn: '7d',
      },
    );

    const newRefreshTokenHash = await argon2.hash(newRefreshToken);

    const newExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // Atomic update prevents two concurrent refresh requests
    // from successfully rotating the same old token.
    const updated = await this.prisma.authSession.updateMany({
      where: {
        id: session.id,
        refreshTokenHash: session.refreshTokenHash,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: {
        refreshTokenHash: newRefreshTokenHash,
        expiresAt: newExpiry,
      },
    });

    if (updated.count !== 1) {
      throw new UnauthorizedException('Refresh token already used');
    }

    return {
      accessToken,
      refreshToken: newRefreshToken,
    };
  }

  async logout(refreshToken?: string) {
    if (!refreshToken) {
      return { message: 'Logout successful' };
    }

    try {
      const payload = await this.jwtService.verifyAsync<{
        sub: string;
        sid: string;
      }>(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });

      const session = await this.prisma.authSession.findUnique({
        where: { id: payload.sid },
      });

      if (
        session &&
        session.userId === payload.sub &&
        !session.revokedAt &&
        session.expiresAt > new Date()
      ) {
        const validToken = await argon2.verify(
          session.refreshTokenHash,
          refreshToken,
        );

        if (validToken) {
          await this.prisma.authSession.updateMany({
            where: {
              id: session.id,
              refreshTokenHash: session.refreshTokenHash,
              revokedAt: null,
            },
            data: {
              revokedAt: new Date(),
            },
          });
        }
      }
    } catch {
      // Invalid or expired token: nothing to revoke.
    }

    return { message: 'Logout successful' };
  }
  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        timezone: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    return {
      message: 'User retrieved successfully',
      user,
    };
  }
}
