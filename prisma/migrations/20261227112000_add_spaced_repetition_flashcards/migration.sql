-- CreateEnum
CREATE TYPE "FlashcardState" AS ENUM ('NEW', 'LEARNING', 'REVIEW');

-- CreateEnum
CREATE TYPE "ReviewRating" AS ENUM ('AGAIN', 'HARD', 'GOOD', 'EASY');

-- AlterTable
ALTER TABLE "notification_settings" ADD COLUMN     "flashcardReminderEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "flashcardReminderTime" TEXT NOT NULL DEFAULT '09:00';

-- CreateTable
CREATE TABLE "flashcards" (
    "id" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "category" "NoteCategory" NOT NULL DEFAULT 'OTHER',
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "state" "FlashcardState" NOT NULL DEFAULT 'NEW',
    "easeFactor" DOUBLE PRECISION NOT NULL DEFAULT 2.5,
    "intervalDays" INTEGER NOT NULL DEFAULT 0,
    "repetitions" INTEGER NOT NULL DEFAULT 0,
    "lapses" INTEGER NOT NULL DEFAULT 0,
    "learningStep" INTEGER NOT NULL DEFAULT 0,
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReviewedAt" TIMESTAMP(3),
    "userId" TEXT NOT NULL,
    "noteId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "flashcards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flashcard_review_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "flashcardId" TEXT NOT NULL,
    "rating" "ReviewRating" NOT NULL,
    "previousState" "FlashcardState" NOT NULL,
    "nextState" "FlashcardState" NOT NULL,
    "previousEase" DOUBLE PRECISION NOT NULL,
    "nextEase" DOUBLE PRECISION NOT NULL,
    "previousInterval" INTEGER NOT NULL,
    "nextInterval" INTEGER NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "localDate" TEXT NOT NULL,

    CONSTRAINT "flashcard_review_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flashcard_reminder_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "dueCount" INTEGER NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "flashcard_reminder_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "flashcards_userId_dueAt_idx" ON "flashcards"("userId", "dueAt");

-- CreateIndex
CREATE INDEX "flashcards_userId_state_idx" ON "flashcards"("userId", "state");

-- CreateIndex
CREATE INDEX "flashcards_userId_category_idx" ON "flashcards"("userId", "category");

-- CreateIndex
CREATE INDEX "flashcards_userId_noteId_idx" ON "flashcards"("userId", "noteId");

-- CreateIndex
CREATE INDEX "flashcard_review_logs_userId_localDate_idx" ON "flashcard_review_logs"("userId", "localDate");

-- CreateIndex
CREATE INDEX "flashcard_review_logs_userId_reviewedAt_idx" ON "flashcard_review_logs"("userId", "reviewedAt");

-- CreateIndex
CREATE INDEX "flashcard_review_logs_flashcardId_reviewedAt_idx" ON "flashcard_review_logs"("flashcardId", "reviewedAt");

-- CreateIndex
CREATE INDEX "flashcard_reminder_logs_localDate_idx" ON "flashcard_reminder_logs"("localDate");

-- CreateIndex
CREATE INDEX "flashcard_reminder_logs_status_leaseExpiresAt_idx" ON "flashcard_reminder_logs"("status", "leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "flashcard_reminder_logs_userId_localDate_key" ON "flashcard_reminder_logs"("userId", "localDate");

-- AddForeignKey
ALTER TABLE "flashcards" ADD CONSTRAINT "flashcards_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flashcards" ADD CONSTRAINT "flashcards_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "notes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flashcard_review_logs" ADD CONSTRAINT "flashcard_review_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flashcard_review_logs" ADD CONSTRAINT "flashcard_review_logs_flashcardId_fkey" FOREIGN KEY ("flashcardId") REFERENCES "flashcards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flashcard_reminder_logs" ADD CONSTRAINT "flashcard_reminder_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
