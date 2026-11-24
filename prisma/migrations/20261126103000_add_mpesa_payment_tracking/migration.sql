-- AlterTable
ALTER TABLE "PaymentAttempt" ADD COLUMN     "mpesaAmount" INTEGER,
ADD COLUMN     "mpesaCheckoutRequestId" TEXT,
ADD COLUMN     "mpesaMerchantRequestId" TEXT,
ADD COLUMN     "payerPhone" TEXT;

-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "mpesaAmount" INTEGER,
ADD COLUMN     "mpesaConversationId" TEXT,
ADD COLUMN     "mpesaFailureReason" TEXT,
ADD COLUMN     "mpesaOriginatorConversationId" TEXT,
ADD COLUMN     "mpesaReceiptNumber" TEXT,
ADD COLUMN     "mpesaResultCode" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_mpesaCheckoutRequestId_key" ON "PaymentAttempt"("mpesaCheckoutRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_mpesaConversationId_key" ON "Refund"("mpesaConversationId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_mpesaOriginatorConversationId_key" ON "Refund"("mpesaOriginatorConversationId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_mpesaReceiptNumber_key" ON "Refund"("mpesaReceiptNumber");
