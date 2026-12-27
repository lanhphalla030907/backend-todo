-- AlterTable
ALTER TABLE "notification_settings" ADD COLUMN     "focusNotificationEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "focus_notification_logs" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "focus_notification_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "focus_notification_logs_sessionId_key" ON "focus_notification_logs"("sessionId");

-- CreateIndex
CREATE INDEX "focus_notification_logs_userId_createdAt_idx" ON "focus_notification_logs"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "focus_notification_logs_status_leaseExpiresAt_idx" ON "focus_notification_logs"("status", "leaseExpiresAt");

-- AddForeignKey
ALTER TABLE "focus_notification_logs" ADD CONSTRAINT "focus_notification_logs_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "focus_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "focus_notification_logs" ADD CONSTRAINT "focus_notification_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
