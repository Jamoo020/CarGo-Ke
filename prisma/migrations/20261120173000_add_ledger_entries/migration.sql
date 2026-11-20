-- CreateEnum
CREATE TYPE "LedgerEventType" AS ENUM (
    'PAYMENT_RECEIVED',
    'CARGO_FEE_COLLECTED',
    'DRIVER_RELEASE_FIRST',
    'DRIVER_RELEASE_FINAL',
    'DRIVER_CANCELLATION_COMP',
    'REFUND_ISSUED'
);

-- CreateEnum
CREATE TYPE "LedgerDirection" AS ENUM ('INFLOW', 'OUTFLOW');

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "eventType" "LedgerEventType" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "direction" "LedgerDirection" NOT NULL,
    "description" TEXT NOT NULL,
    "referenceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LedgerEntry_idempotencyKey_key" ON "LedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "LedgerEntry_tripId_createdAt_idx" ON "LedgerEntry"("tripId", "createdAt");

-- AddForeignKey
ALTER TABLE "LedgerEntry"
ADD CONSTRAINT "LedgerEntry_tripId_fkey"
FOREIGN KEY ("tripId") REFERENCES "Trip"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
