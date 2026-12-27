import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { TrackActivity } from '../activity/activity.decorator.js';
import { HabitsService } from './habits.service.js';
import {
  CheckInHabitDto,
  HabitDateQueryDto,
} from './dto/check-in-habit.dto.js';
import { CreateHabitDto } from './dto/create-habit.dto.js';
import { HabitHistoryQueryDto } from './dto/habit-history-query.dto.js';
import { QueryHabitDto } from './dto/query-habit.dto.js';
import { UpdateHabitDto } from './dto/update-habit.dto.js';

@Controller('habits')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class HabitsController {
  constructor(private readonly habitsService: HabitsService) {}

  @Post()
  create(
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateHabitDto,
  ) {
    return this.habitsService.create(userId, dto);
  }

  @Get()
  findAll(
    @CurrentUser('userId') userId: string,
    @Query() query: QueryHabitDto,
  ) {
    return this.habitsService.findAll(userId, query);
  }

  @Get('today')
  getToday(
    @CurrentUser('userId') userId: string,
    @Query() query: HabitDateQueryDto,
  ) {
    return this.habitsService.getToday(userId, query);
  }

  @Get('stats')
  getOverallStats(@CurrentUser('userId') userId: string) {
    return this.habitsService.getOverallStats(userId);
  }

  @Get(':id/history')
  getHistory(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Query() query: HabitHistoryQueryDto,
  ) {
    return this.habitsService.getHistory(userId, id, query);
  }

  @Get(':id/stats')
  getHabitStats(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.habitsService.getHabitStats(userId, id);
  }

  @Get(':id')
  findOne(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.habitsService.findOne(userId, id);
  }

  @Patch(':id')
  update(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateHabitDto,
  ) {
    return this.habitsService.update(userId, id, dto);
  }

  @Delete(':id')
  remove(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.habitsService.remove(userId, id);
  }

  @Post(':id/check-in')
  checkIn(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Body() dto: CheckInHabitDto,
  ) {
    return this.habitsService.checkIn(userId, id, dto);
  }

  @Delete(':id/check-in')
  undoCheckIn(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Query() query: HabitDateQueryDto,
  ) {
    return this.habitsService.undoCheckIn(userId, id, query);
  }
}
