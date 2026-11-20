-- CreateEnum
CREATE TYPE "PaymentAttemptStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- CreateTable
CREATE TABLE "PaymentAttempt" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "paymentId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'PENDING',
    "providerReference" TEXT,
    "providerCallbackReference" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_providerReference_key" ON "PaymentAttempt"("providerReference");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_providerCallbackReference_key" ON "PaymentAttempt"("providerCallbackReference");

-- CreateIndex
CREATE INDEX "PaymentAttempt_tripId_createdAt_idx" ON "PaymentAttempt"("tripId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentAttempt_paymentId_idx" ON "PaymentAttempt"("paymentId");

-- AddForeignKey
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill one attempt for every canonical payment without changing payment history.
INSERT INTO "PaymentAttempt" (
    "id",
    "tripId",
    "paymentId",
    "amount",
    "status",
    "providerReference",
    "providerCallbackReference",
    "createdAt",
    "updatedAt"
)
SELECT
    gen_random_uuid()::text,
    payment."tripId",
    payment."id",
    payment."amount",
    CASE payment."status"
        WHEN 'CONFIRMED' THEN 'SUCCESS'::"PaymentAttemptStatus"
        WHEN 'FAILED' THEN 'FAILED'::"PaymentAttemptStatus"
        ELSE 'PENDING'::"PaymentAttemptStatus"
    END,
    payment."providerReference",
    payment."providerCallbackReference",
    payment."createdAt",
    payment."updatedAt"
FROM "Payment" AS payment;
