import {
  MpesaPayoutStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  RefundStatus,
} from "@prisma/client";
import { prisma } from "../db";
import { AppError } from "../errors/AppError";
import { config } from "../config";
import { initiateB2CPayout, roundMpesaAmount } from "./darajaClient";

export async function initiateApprovedMpesaRefund(refundId: string) {
  if (
    config.paymentMode === "live" &&
    (config.environment === "production" || !config.mpesaLiveRefundsEnabled)
  ) {
    console.warn(
      "[M-Pesa refund] Live B2C payouts are disabled until B2C result and timeout callbacks are implemented.",
    );
    throw new AppError("Live M-Pesa refunds are disabled pending B2C callback handling", 503);
  }

  const refund = await prisma.refund.findUnique({
    where: { id: refundId },
    include: {
      payment: {
        include: {
          attempts: {
            where: { status: PaymentAttemptStatus.SUCCESS },
            orderBy: { updatedAt: "desc" },
          },
        },
      },
    },
  });
  if (!refund) {
    throw new AppError("Refund not found", 404);
  }
  if (refund.status !== RefundStatus.PENDING || refund.payment.status !== PaymentStatus.CONFIRMED) {
    throw new AppError("Only pending refunds for confirmed payments may be paid out", 409);
  }

  const successfulAttempt = refund.payment.attempts.find((attempt) => attempt.payerPhone);
  if (!successfulAttempt?.payerPhone) {
    throw new AppError("M-Pesa payer phone is not available for this refund", 409);
  }

  const amount = roundMpesaAmount(Number(refund.amount));
  if (refund.mpesaPayoutStatus === MpesaPayoutStatus.SUBMITTED) {
    return refund;
  }
  if (refund.mpesaPayoutStatus !== MpesaPayoutStatus.NOT_STARTED) {
    throw new AppError("Refund payout is already in progress or requires reconciliation", 409);
  }

  const claim = await prisma.refund.updateMany({
    where: {
      id: refund.id,
      status: RefundStatus.PENDING,
      mpesaPayoutStatus: MpesaPayoutStatus.NOT_STARTED,
    },
    data: {
      mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
      mpesaAmount: amount,
    },
  });
  if (claim.count !== 1) {
    throw new AppError("Refund payout is already in progress; refresh and retry", 409);
  }

  try {
    const payout = await initiateB2CPayout({
      amount: Number(refund.amount),
      phoneNumber: successfulAttempt.payerPhone,
      remarks: refund.reason?.slice(0, 100) || `CarGo refund ${refund.id}`,
      occasion: refund.id.slice(0, 20),
    });
    if (payout.amount !== amount) {
      throw new AppError("Daraja payout amount did not match the reserved refund amount", 502);
    }

    const saved = await prisma.refund.updateMany({
      where: {
        id: refund.id,
        status: RefundStatus.PENDING,
        mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
      },
      data: {
        mpesaConversationId: payout.conversationId,
        mpesaOriginatorConversationId: payout.originatorConversationId,
        mpesaAmount: payout.amount,
        mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTED,
      },
    });
    if (saved.count !== 1) {
      throw new AppError("B2C payout was accepted but could not be correlated locally", 409);
    }

    const updatedRefund = await prisma.refund.findUnique({ where: { id: refund.id } });
    if (!updatedRefund) {
      throw new AppError("Refund not found after B2C initiation", 404);
    }
    return updatedRefund;
  } catch (error) {
    await prisma.refund.updateMany({
      where: {
        id: refund.id,
        status: RefundStatus.PENDING,
        mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
      },
      data: { mpesaPayoutStatus: MpesaPayoutStatus.UNKNOWN },
    });
    throw error;
  }
}
