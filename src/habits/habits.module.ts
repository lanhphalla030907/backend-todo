import { Module } from '@nestjs/common';
import { HabitsController } from './habits.controller.js';
import { HabitsService } from './habits.service.js';
import { HabitScheduleService } from './habit-schedule.service.js';
import { HabitStreakService } from './habit-streak.service.js';

@Module({
  controllers: [HabitsController],
  providers: [HabitsService, HabitScheduleService, HabitStreakService],
  exports: [HabitsService, HabitScheduleService, HabitStreakService],
})
export class HabitsModule {}
