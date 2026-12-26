import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { TrackActivity } from '../activity/activity.decorator.js';
import { CalendarService } from './calendar.service.js';
import { CalendarMonthDto } from './dto/calendar-month.dto.js';
import { CalendarDayDto } from './dto/calendar-day.dto.js';

@Controller('calendar')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class CalendarController {
  constructor(private readonly calendarService: CalendarService) {}

  @Get('month')
  getMonth(
    @CurrentUser('userId') userId: string,
    @Query() query: CalendarMonthDto,
  ) {
    return this.calendarService.getMonth(userId, query);
  }

  @Get('day')
  getDay(
    @CurrentUser('userId') userId: string,
    @Query() query: CalendarDayDto,
  ) {
    return this.calendarService.getDay(userId, query);
  }
}
