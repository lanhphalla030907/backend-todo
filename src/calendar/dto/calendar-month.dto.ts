import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

export class CalendarMonthDto {
  @Type(() => Number)
  @IsInt({ message: 'year must be an integer' })
  @Min(1970, { message: 'year must be at least 1970' })
  @Max(2100, { message: 'year must be at most 2100' })
  year: number;

  @Type(() => Number)
  @IsInt({ message: 'month must be an integer' })
  @Min(1, { message: 'month must be between 1 and 12' })
  @Max(12, { message: 'month must be between 1 and 12' })
  month: number;
}
