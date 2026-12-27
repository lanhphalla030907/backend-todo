-- CreateIndex
CREATE UNIQUE INDEX "habits_id_userId_key" ON "habits"("id", "userId");

-- DropForeignKey
ALTER TABLE "habit_completions" DROP CONSTRAINT "habit_completions_habitId_fkey";

-- AddForeignKey
ALTER TABLE "habit_completions" ADD CONSTRAINT "habit_completions_habitId_userId_fkey" FOREIGN KEY ("habitId", "userId") REFERENCES "habits"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;
