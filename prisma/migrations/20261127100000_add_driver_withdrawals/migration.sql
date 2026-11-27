-- AlterEnum
ALTER TYPE "WalletTransactionType" ADD VALUE 'WITHDRAWAL';

-- AlterTable
ALTER TABLE "WalletTransaction"
ADD COLUMN "mpesaPhoneNumber" TEXT,
ADD COLUMN "mpesaPayoutStatus" "MpesaPayoutStatus",
ADD COLUMN "mpesaConversationId" TEXT,
ADD COLUMN "mpesaOriginatorConversationId" TEXT,
ADD COLUMN "mpesaReceiptNumber" TEXT,
ADD COLUMN "mpesaAmount" INTEGER,
ADD COLUMN "mpesaResultCode" INTEGER,
ADD COLUMN "mpesaFailureReason" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "WalletTransaction_mpesaConversationId_key" ON "WalletTransaction"("mpesaConversationId");
CREATE UNIQUE INDEX "WalletTransaction_mpesaOriginatorConversationId_key" ON "WalletTransaction"("mpesaOriginatorConversationId");
CREATE UNIQUE INDEX "WalletTransaction_mpesaReceiptNumber_key" ON "WalletTransaction"("mpesaReceiptNumber");
