import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { AdminService } from './admin.service.js';
import { AdminRangeQueryDto } from './dto/admin-range-query.dto.js';
import { AdminUsersQueryDto } from './dto/admin-users-query.dto.js';

@Controller('admin')
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('dashboard/overview')
  getOverview() {
    return this.adminService.getOverview();
  }

  @Get('dashboard/user-growth')
  getUserGrowth(@Query() query: AdminRangeQueryDto) {
    return this.adminService.getUserGrowth(query.range ?? '30d');
  }

  @Get('dashboard/user-activity')
  getUserActivity(@Query() query: AdminRangeQueryDto) {
    return this.adminService.getUserActivity(query.range ?? '30d');
  }

  @Get('dashboard/engagement')
  getEngagement(@Query() query: AdminRangeQueryDto) {
    return this.adminService.getEngagement(query.range ?? '30d');
  }

  @Get('users')
  getUsers(@Query() query: AdminUsersQueryDto) {
    return this.adminService.getUsers(query);
  }
}
