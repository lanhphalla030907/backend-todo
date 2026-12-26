import { SetMetadata } from '@nestjs/common';

export const TRACK_ACTIVITY_KEY = 'tomorrow:track_activity';

/**
 * Marks a protected controller/handler as meaningful user activity.
 * Only routes decorated with @TrackActivity() update `users.lastActiveAt`.
 * Authentication bootstrap (/auth/*) and admin analytics (/admin/*) are
 * intentionally excluded so polling does not inflate activity metrics.
 */
export const TrackActivity = () => SetMetadata(TRACK_ACTIVITY_KEY, true);
