import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export const MAX_REFLECTION_FIELD_LENGTH = 2000;

export class UpsertWeeklyReflectionDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(MAX_REFLECTION_FIELD_LENGTH)
  wins?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(MAX_REFLECTION_FIELD_LENGTH)
  challenges?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(MAX_REFLECTION_FIELD_LENGTH)
  lessonsLearned?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(MAX_REFLECTION_FIELD_LENGTH)
  improvements?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt({ message: 'weeklyRating must be an integer between 1 and 5' })
  @Min(1, { message: 'weeklyRating must be between 1 and 5' })
  @Max(5, { message: 'weeklyRating must be between 1 and 5' })
  weeklyRating?: number | null;
}
