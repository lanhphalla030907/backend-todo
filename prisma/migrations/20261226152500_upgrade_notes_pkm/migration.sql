-- CreateEnum
CREATE TYPE "NoteCategory" AS ENUM ('PROGRAMMING', 'STUDY', 'PERSONAL', 'PROJECT', 'MEETING', 'IDEAS', 'OTHER');

-- AlterTable
ALTER TABLE "notes"
  ADD COLUMN "category" "NoteCategory" NOT NULL DEFAULT 'OTHER',
  ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "notes_userId_createdAt_idx" ON "notes"("userId", "createdAt");
CREATE INDEX "notes_userId_category_idx" ON "notes"("userId", "category");
