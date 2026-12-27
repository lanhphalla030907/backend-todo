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
import { NotesService } from './notes.service.js';
import { CreateNoteDto } from './dto/create-note.dto.js';
import { UpdateNoteDto } from './dto/update-note.dto.js';
import { QueryNoteDto } from './dto/query-note.dto.js';

@Controller('notes')
@UseGuards(JwtAuthGuard)
@TrackActivity()
export class NotesController {
  constructor(private readonly notesService: NotesService) {}

  @Post()
  create(
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateNoteDto,
  ) {
    return this.notesService.create(userId, dto);
  }

  @Get()
  findAll(
    @CurrentUser('userId') userId: string,
    @Query() query: QueryNoteDto,
  ) {
    return this.notesService.findAll(userId, query);
  }

  @Get('tags')
  getTags(@CurrentUser('userId') userId: string) {
    return this.notesService.getTags(userId);
  }

  @Get(':id')
  findOne(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.notesService.findOne(userId, id);
  }

  @Patch(':id')
  update(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateNoteDto,
  ) {
    return this.notesService.update(userId, id, dto);
  }

  @Patch(':id/pin')
  togglePin(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.notesService.togglePin(userId, id);
  }

  @Delete(':id')
  remove(
    @CurrentUser('userId') userId: string,
    @Param('id') id: string,
  ) {
    return this.notesService.remove(userId, id);
  }
}
