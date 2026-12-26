-- AlterTable
ALTER TABLE "notification_settings" ADD COLUMN     "dailyReminderEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "dailyReminderTime" TEXT NOT NULL DEFAULT '20:00';

-- CreateTable
CREATE TABLE "daily_reminder_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "taskCount" INTEGER NOT NULL,
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "daily_reminder_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "daily_reminder_logs_localDate_idx" ON "daily_reminder_logs"("localDate");

-- CreateIndex
CREATE UNIQUE INDEX "daily_reminder_logs_userId_localDate_key" ON "daily_reminder_logs"("userId", "localDate");

-- AddForeignKey
ALTER TABLE "daily_reminder_logs" ADD CONSTRAINT "daily_reminder_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
