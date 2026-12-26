import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { TrackActivity } from '../activity/activity.decorator.js';
import { DashboardService } from './dashboard.service.js';
import { DashboardAnalyticsQueryDto } from './dto/dashboard-analytics-query.dto.js';

@Controller('dashboard')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get()
  getDashboard(@CurrentUser('userId') userId: string) {
    return this.dashboardService.getDashboard(userId);
  }

  @Get('analytics')
  getAnalytics(
    @CurrentUser('userId') userId: string,
    @Query() query: DashboardAnalyticsQueryDto,
  ) {
    return this.dashboardService.getAnalytics(userId, query.range ?? '7d');
  }
}
