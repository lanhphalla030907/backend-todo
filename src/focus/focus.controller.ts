import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { TrackActivity } from '../activity/activity.decorator.js';
import { FocusService } from './focus.service.js';
import { FocusStatsQueryDto } from './dto/focus-stats-query.dto.js';
import { QueryFocusSessionsDto } from './dto/query-focus-sessions.dto.js';
import { StartFocusSessionDto } from './dto/start-focus-session.dto.js';
import { UpdateFocusGoalDto } from './dto/update-focus-goal.dto.js';

@Controller('focus')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class FocusController {
  constructor(private readonly focusService: FocusService) {}

  @Post('sessions')
  startSession(
    @CurrentUser('userId') userId: string,
    @Body() dto: StartFocusSessionDto,
  ) {
    return this.focusService.startSession(userId, dto);
  }

  @Get('sessions/active')
  getActiveSession(@CurrentUser('userId') userId: string) {
    return this.focusService.getActiveSession(userId);
  }

  @Get('sessions')
  findAll(
    @CurrentUser('userId') userId: string,
    @Query() query: QueryFocusSessionsDto,
  ) {
    return this.focusService.findAll(userId, query);
  }

  @Get('sessions/:id')
  findOne(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.focusService.findOne(userId, id);
  }

  @Post('sessions/:id/complete')
  completeSession(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.focusService.completeSession(userId, id);
  }

  @Post('sessions/:id/interrupt')
  interruptSession(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.focusService.interruptSession(userId, id);
  }

  @Get('goal')
  getGoal(@CurrentUser('userId') userId: string) {
    return this.focusService.getGoal(userId);
  }

  @Put('goal')
  updateGoal(
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateFocusGoalDto,
  ) {
    return this.focusService.updateGoal(userId, dto);
  }

  @Get('stats')
  getStats(
    @CurrentUser('userId') userId: string,
    @Query() query: FocusStatsQueryDto,
  ) {
    return this.focusService.getStats(userId, query);
  }

  @Get('tasks/:taskId/stats')
  getTaskStats(
    @CurrentUser('userId') userId: string,
    @Param('taskId') taskId: string,
  ) {
    return this.focusService.getTaskStats(userId, taskId);
  }
}
