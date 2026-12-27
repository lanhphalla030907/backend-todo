import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { NoteCategory } from '../../generated/prisma/enums.js';
import {
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_NOTE,
} from '../../notes/note-sanitizer.js';
import {
  MAX_ANSWER_LENGTH,
  MAX_QUESTION_LENGTH,
} from './create-flashcard.dto.js';

export class UpdateFlashcardDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'question cannot be empty' })
  @MaxLength(MAX_QUESTION_LENGTH)
  question?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'answer cannot be empty' })
  @MaxLength(MAX_ANSWER_LENGTH)
  answer?: string;

  @IsOptional()
  @IsEnum(NoteCategory)
  category?: NoteCategory;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TAGS_PER_NOTE)
  @IsString({ each: true })
  @MaxLength(MAX_TAG_LENGTH, { each: true })
  tags?: string[];

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'noteId cannot be empty' })
  @MaxLength(100)
  noteId?: string | null;
}
