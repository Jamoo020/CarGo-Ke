-- CreateEnum
CREATE TYPE "MpesaInitiationStatus" AS ENUM ('NOT_STARTED', 'SUBMITTING', 'SUBMITTED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MpesaPayoutStatus" AS ENUM ('NOT_STARTED', 'SUBMITTING', 'SUBMITTED', 'UNKNOWN', 'COMPLETED', 'FAILED');

-- AlterEnum
ALTER TYPE "LedgerEventType" ADD VALUE 'PLATFORM_ROUNDING_ADJUSTMENT';

-- AlterTable
ALTER TABLE "PaymentAttempt" ADD COLUMN     "mpesaInitiationStatus" "MpesaInitiationStatus" NOT NULL DEFAULT 'NOT_STARTED';

-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "mpesaPayoutStatus" "MpesaPayoutStatus" NOT NULL DEFAULT 'NOT_STARTED';
