import { Injectable } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service.js';

@Injectable()
export class AppService {
  constructor(private readonly prisma: PrismaService) {}

  async getHello() {
    const users = await this.prisma.user.count();

    return {
      message: 'Tomorrow API is running!',
      database: 'Connected',
      totalUsers: users,
    };
  }
}