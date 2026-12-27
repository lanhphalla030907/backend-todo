import { Module } from '@nestjs/common';
import { HabitsModule } from '../habits/habits.module.js';
import { WeeklyReviewController } from './weekly-review.controller.js';
import { WeeklyReviewService } from './weekly-review.service.js';

@Module({
  imports: [HabitsModule],
  controllers: [WeeklyReviewController],
  providers: [WeeklyReviewService],
  exports: [WeeklyReviewService],
})
export class WeeklyReviewModule {}
