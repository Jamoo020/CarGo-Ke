-- CreateEnum
CREATE TYPE "CancellationStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED');

-- DropIndex
DROP INDEX "Cancellation_tripId_key";

-- AlterTable
ALTER TABLE "Cancellation"
ADD COLUMN "decisionReason" TEXT,
ADD COLUMN "pendingTripId" TEXT,
ADD COLUMN "reviewedAt" TIMESTAMP(3),
ADD COLUMN "reviewedById" TEXT,
ADD COLUMN "status" "CancellationStatus" NOT NULL DEFAULT 'REQUESTED';

-- Existing cancellation records already cancelled their trips, so preserve that history as approved.
UPDATE "Cancellation"
SET
  "status" = 'APPROVED',
  "reviewedAt" = "updatedAt";

-- CreateIndex
CREATE UNIQUE INDEX "Cancellation_pendingTripId_key" ON "Cancellation"("pendingTripId");

-- CreateIndex
CREATE INDEX "Cancellation_tripId_createdAt_idx" ON "Cancellation"("tripId", "createdAt");

-- AddForeignKey
ALTER TABLE "Cancellation"
ADD CONSTRAINT "Cancellation_reviewedById_fkey"
FOREIGN KEY ("reviewedById") REFERENCES "User"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
