import { IsIn, IsOptional } from 'class-validator';

export const ADMIN_ANALYTICS_RANGES = ['7d', '30d', '90d'] as const;
export type AnalyticsRange = (typeof ADMIN_ANALYTICS_RANGES)[number];

export class AdminRangeQueryDto {
  @IsOptional()
  @IsIn(ADMIN_ANALYTICS_RANGES)
  range?: AnalyticsRange = '30d';
}
