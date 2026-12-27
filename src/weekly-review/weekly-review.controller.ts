import { Body, Controller, Delete, Get, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { TrackActivity } from '../activity/activity.decorator.js';
import { UpsertWeeklyReflectionDto } from './dto/upsert-weekly-reflection.dto.js';
import { WeeklySummaryQueryDto } from './dto/weekly-summary-query.dto.js';
import { WeeklyReviewService } from './weekly-review.service.js';

@Controller('weekly-review')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class WeeklyReviewController {
  constructor(private readonly weeklyReviewService: WeeklyReviewService) {}

  @Get('summary')
  getSummary(
    @CurrentUser('userId') userId: string,
    @Query() query: WeeklySummaryQueryDto,
  ) {
    return this.weeklyReviewService.getSummary(userId, query);
  }

  @Get('reflection')
  getReflection(
    @CurrentUser('userId') userId: string,
    @Query() query: WeeklySummaryQueryDto,
  ) {
    return this.weeklyReviewService.getReflection(userId, query);
  }

  @Put('reflection')
  upsertReflection(
    @CurrentUser('userId') userId: string,
    @Query() query: WeeklySummaryQueryDto,
    @Body() dto: UpsertWeeklyReflectionDto,
  ) {
    return this.weeklyReviewService.upsertReflection(userId, query, dto);
  }

  @Delete('reflection')
  deleteReflection(
    @CurrentUser('userId') userId: string,
    @Query() query: WeeklySummaryQueryDto,
  ) {
    return this.weeklyReviewService.deleteReflection(userId, query);
  }
}
