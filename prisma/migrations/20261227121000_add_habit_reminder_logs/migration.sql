-- CreateTable
CREATE TABLE "habit_reminder_logs" (
    "id" TEXT NOT NULL,
    "habitId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "habit_reminder_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "habit_reminder_logs_habitId_localDate_key" ON "habit_reminder_logs"("habitId", "localDate");

-- CreateIndex
CREATE INDEX "habit_reminder_logs_userId_localDate_idx" ON "habit_reminder_logs"("userId", "localDate");

-- CreateIndex
CREATE INDEX "habit_reminder_logs_localDate_idx" ON "habit_reminder_logs"("localDate");

-- CreateIndex
CREATE INDEX "habit_reminder_logs_status_leaseExpiresAt_idx" ON "habit_reminder_logs"("status", "leaseExpiresAt");

-- AddForeignKey
ALTER TABLE "habit_reminder_logs" ADD CONSTRAINT "habit_reminder_logs_habitId_userId_fkey" FOREIGN KEY ("habitId", "userId") REFERENCES "habits"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "habit_reminder_logs" ADD CONSTRAINT "habit_reminder_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
