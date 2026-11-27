import {
  MpesaPayoutStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  Prisma,
  RefundStatus,
} from "@prisma/client";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import { config } from "../config";
import { initiateB2CPayout, roundMpesaAmount } from "./darajaClient";
import {
  processDriverWithdrawalResultTx,
  processDriverWithdrawalTimeoutTx,
} from "./driverWalletService";
import type { DriverWithdrawalCallbackOutcome } from "./driverWalletService";

interface B2cCallbackData {
  conversationId: string;
  originatorConversationId?: string;
  resultCode: number | null;
  resultDescription: string;
  transactionReceipt?: string;
  transactionAmount?: number;
  receiverPartyPublicName?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function getResultParameter(parameters: unknown, key: string): unknown {
  const record = asRecord(parameters);
  const items = record?.ResultParameter;
  if (!Array.isArray(items)) {
    return undefined;
  }

  const match = items.map(asRecord).find((item) => item?.Key === key);
  return match?.Value;
}

function parseB2cCallback(body: unknown, requireResultCode: boolean): B2cCallbackData {
  const envelope = asRecord(body);
  const result = asRecord(envelope?.Result);
  const conversationId = result?.ConversationID;
  const rawResultCode = result?.ResultCode;
  const resultCode =
    typeof rawResultCode === "number" ||
    (typeof rawResultCode === "string" && rawResultCode.trim() !== "")
      ? Number(rawResultCode)
      : null;

  if (
    typeof conversationId !== "string" ||
    !conversationId.trim() ||
    (requireResultCode && (resultCode === null || !Number.isSafeInteger(resultCode))) ||
    (resultCode !== null && !Number.isSafeInteger(resultCode))
  ) {
    throw new AppError("Invalid M-Pesa B2C callback payload", 400);
  }

  const resultParameters = asRecord(result?.ResultParameters)?.ResultParameter;
  const rawAmount = getResultParameter({ ResultParameter: resultParameters }, "TransactionAmount");
  const transactionAmount =
    typeof rawAmount === "number" ||
    (typeof rawAmount === "string" && rawAmount.trim() !== "")
      ? Number(rawAmount)
      : undefined;
  if (transactionAmount !== undefined && !Number.isSafeInteger(transactionAmount)) {
    throw new AppError("Invalid M-Pesa B2C transaction amount", 400);
  }

  const rawReceipt = getResultParameter({ ResultParameter: resultParameters }, "TransactionReceipt");
  const rawReceiverName = getResultParameter(
    { ResultParameter: resultParameters },
    "ReceiverPartyPublicName",
  );

  return {
    conversationId: conversationId.trim(),
    originatorConversationId:
      typeof result?.OriginatorConversationID === "string"
        ? result.OriginatorConversationID.trim()
        : undefined,
    resultCode,
    resultDescription:
      typeof result?.ResultDesc === "string" && result.ResultDesc.trim()
        ? result.ResultDesc.trim()
        : "M-Pesa B2C transaction did not complete",
    transactionReceipt:
      typeof rawReceipt === "string" && rawReceipt.trim() ? rawReceipt.trim() : undefined,
    transactionAmount,
    receiverPartyPublicName:
      typeof rawReceiverName === "string" && rawReceiverName.trim()
        ? rawReceiverName.trim()
        : undefined,
  };
}

type CallbackOutcome =
  | { kind: "completed"; refundId: string }
  | { kind: "failed"; refundId: string }
  | { kind: "timeout"; refundId: string }
  | { kind: "unknown"; conversationId: string }
  | { kind: "mismatch"; refundId: string; conversationId: string; reason: string }
  | { kind: "duplicate" | "ignored" | "race"; refundId?: string }
  | DriverWithdrawalCallbackOutcome;

function isTerminalRefundStatus(status: RefundStatus): boolean {
  return status === RefundStatus.COMPLETED || status === RefundStatus.FAILED;
}

function isAwaitingB2cResult(status: RefundStatus, payoutStatus: MpesaPayoutStatus): boolean {
  return (
    (status === RefundStatus.PENDING || status === RefundStatus.TIMEOUT) &&
    (payoutStatus === MpesaPayoutStatus.SUBMITTED || payoutStatus === MpesaPayoutStatus.UNKNOWN)
  );
}

async function findRefundForCallback(
  tx: PrismaTransactionClient,
  callback: B2cCallbackData,
) {
  const refund = await tx.refund.findUnique({
    where: { mpesaConversationId: callback.conversationId },
  });
  if (!refund) {
    return { kind: "unknown", conversationId: callback.conversationId } as const;
  }
  if (isTerminalRefundStatus(refund.status)) {
    return { kind: "duplicate", refundId: refund.id } as const;
  }
  if (!isAwaitingB2cResult(refund.status, refund.mpesaPayoutStatus)) {
    return { kind: "ignored", refundId: refund.id } as const;
  }
  if (
    callback.originatorConversationId &&
    callback.originatorConversationId !== refund.mpesaOriginatorConversationId
  ) {
    return {
      kind: "mismatch",
      refundId: refund.id,
      conversationId: callback.conversationId,
      reason: "Originator conversation ID did not match the stored payout",
    } as const;
  }

  return { kind: "ready", refund } as const;
}

async function processB2cResultTx(
  tx: PrismaTransactionClient,
  callback: B2cCallbackData,
): Promise<CallbackOutcome> {
  const match = await findRefundForCallback(tx, callback);
  if (match.kind === "unknown") {
    const withdrawalOutcome = await processDriverWithdrawalResultTx(tx, callback);
    if (withdrawalOutcome) return withdrawalOutcome;
  }
  if (match.kind !== "ready") {
    return match;
  }

  const refund = match.refund;
  if (callback.resultCode === 0) {
    if (
      !callback.transactionReceipt ||
      callback.transactionAmount === undefined ||
      refund.mpesaAmount === null ||
      callback.transactionAmount !== refund.mpesaAmount
    ) {
      return {
        kind: "mismatch",
        refundId: refund.id,
        conversationId: callback.conversationId,
        reason: "Successful B2C result did not match the stored amount or receipt",
      };
    }

    const updated = await tx.refund.updateMany({
      where: {
        id: refund.id,
        status: { in: [RefundStatus.PENDING, RefundStatus.TIMEOUT] },
        mpesaPayoutStatus: { in: [MpesaPayoutStatus.SUBMITTED, MpesaPayoutStatus.UNKNOWN] },
        mpesaConversationId: callback.conversationId,
        ...(callback.originatorConversationId
          ? { mpesaOriginatorConversationId: callback.originatorConversationId }
          : {}),
      },
      data: {
        status: RefundStatus.COMPLETED,
        mpesaPayoutStatus: MpesaPayoutStatus.COMPLETED,
        mpesaReceiptNumber: callback.transactionReceipt,
        mpesaResultCode: callback.resultCode,
        mpesaFailureReason: null,
      },
    });
    if (updated.count !== 1) {
      return { kind: "race", refundId: refund.id };
    }

    const ledgerUpdate = await tx.ledgerEntry.updateMany({
      where: {
        referenceId: refund.id,
        idempotencyKey: `refund-issued:${refund.id}`,
        settledAt: null,
      },
      data: { settledAt: new Date() },
    });
    if (ledgerUpdate.count !== 1) {
      throw new AppError("Refund ledger entry is missing or already settled", 409);
    }

    return { kind: "completed", refundId: refund.id };
  }

  const updated = await tx.refund.updateMany({
    where: {
      id: refund.id,
      status: { in: [RefundStatus.PENDING, RefundStatus.TIMEOUT] },
      mpesaPayoutStatus: { in: [MpesaPayoutStatus.SUBMITTED, MpesaPayoutStatus.UNKNOWN] },
      mpesaConversationId: callback.conversationId,
      ...(callback.originatorConversationId
        ? { mpesaOriginatorConversationId: callback.originatorConversationId }
        : {}),
    },
    data: {
      status: RefundStatus.FAILED,
      mpesaPayoutStatus: MpesaPayoutStatus.FAILED,
      mpesaResultCode: callback.resultCode,
      mpesaFailureReason: callback.resultDescription,
    },
  });
  return updated.count === 1
    ? { kind: "failed", refundId: refund.id }
    : { kind: "race", refundId: refund.id };
}

function logB2cOutcome(outcome: CallbackOutcome, callback: B2cCallbackData): void {
  if (outcome.kind === "unknown") {
    console.warn("[M-Pesa B2C reconciliation-needed]", {
      event: "unknown-conversation",
      conversationId: outcome.conversationId,
    });
  } else if (outcome.kind === "mismatch") {
    console.warn("[M-Pesa B2C reconciliation-needed]", {
      event: "callback-mismatch",
      refundId: outcome.refundId,
      conversationId: outcome.conversationId,
      reason: outcome.reason,
    });
  } else if (outcome.kind === "failed") {
    console.warn("[M-Pesa B2C reconciliation-needed]", {
      event: "payout-failed",
      refundId: outcome.refundId,
      conversationId: callback.conversationId,
      resultCode: callback.resultCode,
      reason: callback.resultDescription,
    });
  } else if (outcome.kind === "withdrawal-failed") {
    console.warn("[M-Pesa withdrawal reconciliation-needed]", {
      event: "payout-failed",
      withdrawalId: outcome.withdrawalId,
      conversationId: callback.conversationId,
      resultCode: callback.resultCode,
      reason: callback.resultDescription,
    });
  } else if (outcome.kind === "withdrawal-mismatch") {
    console.warn("[M-Pesa withdrawal reconciliation-needed]", {
      event: "callback-mismatch",
      withdrawalId: outcome.withdrawalId,
      conversationId: callback.conversationId,
      reason: outcome.reason,
    });
  }
}

export async function handleB2cResult(body: unknown): Promise<CallbackOutcome> {
  const callback = parseB2cCallback(body, true);
  const outcome = await prisma.$transaction(
    (tx) => processB2cResultTx(tx, callback),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  logB2cOutcome(outcome, callback);
  return outcome;
}

export async function handleB2cTimeout(body: unknown): Promise<CallbackOutcome> {
  const callback = parseB2cCallback(body, false);
  const outcome = await prisma.$transaction(async (tx) => {
    const match = await findRefundForCallback(tx, callback);
    if (match.kind === "unknown") {
      const withdrawalOutcome = await processDriverWithdrawalTimeoutTx(tx, callback);
      if (withdrawalOutcome) return withdrawalOutcome;
    }
    if (match.kind !== "ready") {
      return match;
    }
    if (match.refund.status === RefundStatus.TIMEOUT) {
      return { kind: "duplicate", refundId: match.refund.id } as const;
    }

    const updated = await tx.refund.updateMany({
      where: {
        id: match.refund.id,
        status: RefundStatus.PENDING,
        mpesaPayoutStatus: { in: [MpesaPayoutStatus.SUBMITTED, MpesaPayoutStatus.UNKNOWN] },
        mpesaConversationId: callback.conversationId,
        ...(callback.originatorConversationId
          ? { mpesaOriginatorConversationId: callback.originatorConversationId }
          : {}),
      },
      data: {
        status: RefundStatus.TIMEOUT,
        mpesaPayoutStatus: MpesaPayoutStatus.UNKNOWN,
        mpesaResultCode: callback.resultCode,
        mpesaFailureReason: callback.resultDescription,
      },
    });
    return updated.count === 1
      ? { kind: "timeout", refundId: match.refund.id } as const
      : { kind: "race", refundId: match.refund.id } as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  if (outcome.kind === "unknown") {
    console.warn("[M-Pesa B2C reconciliation-needed]", {
      event: "unknown-timeout-conversation",
      conversationId: outcome.conversationId,
    });
  } else if (outcome.kind === "timeout") {
    console.warn("[M-Pesa B2C retry-needed]", {
      event: "payout-timeout",
      refundId: outcome.refundId,
      conversationId: callback.conversationId,
      reason: callback.resultDescription,
    });
  } else if (outcome.kind === "mismatch") {
    console.warn("[M-Pesa B2C reconciliation-needed]", {
      event: "timeout-callback-mismatch",
      refundId: outcome.refundId,
      conversationId: outcome.conversationId,
      reason: outcome.reason,
    });
  } else if (outcome.kind === "withdrawal-timeout") {
    console.warn("[M-Pesa withdrawal reconciliation-needed]", {
      event: "payout-timeout",
      withdrawalId: outcome.withdrawalId,
      conversationId: callback.conversationId,
      reason: callback.resultDescription,
    });
  } else if (outcome.kind === "withdrawal-mismatch") {
    console.warn("[M-Pesa withdrawal reconciliation-needed]", {
      event: "timeout-callback-mismatch",
      withdrawalId: outcome.withdrawalId,
      conversationId: callback.conversationId,
      reason: outcome.reason,
    });
  }

  return outcome;
}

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
