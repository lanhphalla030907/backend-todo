-- AlterTable
ALTER TABLE "daily_reminder_logs" ADD COLUMN     "claimedAt" TIMESTAMP(3),
ADD COLUMN     "leaseExpiresAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "daily_reminder_logs_status_leaseExpiresAt_idx" ON "daily_reminder_logs"("status", "leaseExpiresAt");
