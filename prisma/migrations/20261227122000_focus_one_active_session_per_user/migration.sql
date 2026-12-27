-- Enforce at most one IN_PROGRESS focus session per user at the database level.
-- Additive partial unique index; does not modify existing rows or columns.
CREATE UNIQUE INDEX "focus_sessions_one_active_per_user_key"
ON "focus_sessions"("userId")
WHERE "status" = 'IN_PROGRESS';
