import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const USER_SORT_FIELDS = ['createdAt', 'lastActiveAt'] as const;
export type UserSortField = (typeof USER_SORT_FIELDS)[number];

export const USER_ACTIVITY_FILTERS = ['all', '7d', '30d'] as const;
export type UserActivityFilter = (typeof USER_ACTIVITY_FILTERS)[number];

export class AdminUsersQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsIn(USER_SORT_FIELDS)
  sortBy?: UserSortField = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';

  @IsOptional()
  @IsIn(USER_ACTIVITY_FILTERS)
  activity?: UserActivityFilter = 'all';
}
