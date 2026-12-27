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
import { FlashcardsService } from './flashcards.service.js';
import { CreateFlashcardDto } from './dto/create-flashcard.dto.js';
import { UpdateFlashcardDto } from './dto/update-flashcard.dto.js';
import { QueryFlashcardDto } from './dto/query-flashcard.dto.js';
import { DueFlashcardsQueryDto } from './dto/due-flashcards-query.dto.js';
import { FlashcardHistoryQueryDto } from './dto/flashcard-history-query.dto.js';
import { ReviewFlashcardDto } from './dto/review-flashcard.dto.js';

@Controller('flashcards')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class FlashcardsController {
  constructor(private readonly flashcardsService: FlashcardsService) {}

  @Post()
  create(
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateFlashcardDto,
  ) {
    return this.flashcardsService.create(userId, dto);
  }

  @Get()
  findAll(
    @CurrentUser('userId') userId: string,
    @Query() query: QueryFlashcardDto,
  ) {
    return this.flashcardsService.findAll(userId, query);
  }

  @Get('due')
  findDue(
    @CurrentUser('userId') userId: string,
    @Query() query: DueFlashcardsQueryDto,
  ) {
    return this.flashcardsService.findDue(userId, query);
  }

  @Get('stats')
  getStats(@CurrentUser('userId') userId: string) {
    return this.flashcardsService.getStats(userId);
  }

  @Get('tags')
  getTags(@CurrentUser('userId') userId: string) {
    return this.flashcardsService.getTags(userId);
  }

  @Get(':id/history')
  getHistory(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Query() query: FlashcardHistoryQueryDto,
  ) {
    return this.flashcardsService.getHistory(userId, id, query);
  }

  @Get(':id')
  findOne(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.flashcardsService.findOne(userId, id);
  }

  @Patch(':id')
  update(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateFlashcardDto,
  ) {
    return this.flashcardsService.update(userId, id, dto);
  }

  @Post(':id/review')
  review(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Body() dto: ReviewFlashcardDto,
  ) {
    return this.flashcardsService.review(userId, id, dto);
  }

  @Delete(':id')
  remove(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.flashcardsService.remove(userId, id);
  }
}
