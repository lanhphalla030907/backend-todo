import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpdateTaskDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'title cannot be empty' })
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsDateString(
    {},
    { message: 'scheduledAt must be a valid ISO 8601 date string' },
  )
  scheduledAt?: string;

  @IsOptional()
  @IsDateString(
    {},
    { message: 'alertAt must be a valid ISO 8601 date string' },
  )
  alertAt?: string | null;
}
