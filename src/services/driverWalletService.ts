import {
  DriverVerificationStatus,
  MpesaPayoutStatus,
  Prisma,
  UserRole,
  WalletTransactionType,
} from "@prisma/client";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import { config } from "../config";
import { normalizeMpesaPhoneNumber, initiateB2CPayout } from "./darajaClient";
import type { B2CPayoutResult } from "./darajaClient";
import type { CurrentUser } from "./walletService";
import { toCents } from "../lib/money";

export interface DriverWithdrawalCallback {
  conversationId: string;
  originatorConversationId?: string;
  resultCode: number | null;
  resultDescription: string;
  transactionReceipt?: string;
  transactionAmount?: number;
}

export type DriverWithdrawalCallbackOutcome =
  | { kind: "withdrawal-completed" | "withdrawal-failed"; withdrawalId: string }
  | { kind: "withdrawal-timeout"; withdrawalId: string }
  | { kind: "withdrawal-duplicate" | "withdrawal-ignored" | "withdrawal-race"; withdrawalId: string }
  | { kind: "withdrawal-mismatch"; withdrawalId: string; reason: string };

async function getApprovedDriver(currentUser: CurrentUser) {
  if (currentUser.role !== UserRole.DRIVER) {
    throw new AppError("Only drivers may access their wallet", 403);
  }

  const driver = await prisma.driver.findUnique({
    where: { userId: currentUser.userId },
    select: { id: true, verified: true, verificationStatus: true },
  });
  if (!driver) {
    throw new AppError("Driver profile not found", 404);
  }
  if (!driver.verified || driver.verificationStatus !== DriverVerificationStatus.APPROVED) {
    throw new AppError("Driver account must be approved to access wallet withdrawals", 403);
  }
  return driver;
}

export async function getMyDriverWallet(currentUser: CurrentUser) {
  const driver = await getApprovedDriver(currentUser);
  const wallet = await prisma.driverWallet.findUnique({
    where: { driverId: driver.id },
    include: {
      transactions: {
        where: { type: WalletTransactionType.WITHDRAWAL },
        orderBy: { createdAt: "desc" },
        take: 25,
        select: {
          id: true,
          amount: true,
          note: true,
          mpesaPayoutStatus: true,
          mpesaAmount: true,
          mpesaReceiptNumber: true,
          mpesaFailureReason: true,
          createdAt: true,
        },
      },
    },
  });

  return {
    availableBalance: Number(wallet?.availableBalance ?? 0),
    pendingBalance: Number(wallet?.pendingBalance ?? 0),
    totalEarned: Number(wallet?.totalEarned ?? 0),
    withdrawals: (wallet?.transactions ?? []).map((transaction) => ({
      ...transaction,
      amount: Number(transaction.amount),
    })),
  };
}

function isConcurrentWrite(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error.code === "P2002" || error.code === "P2034");
}

function validateWithdrawalInput(input: {
  amount: unknown;
  phoneNumber: unknown;
  idempotencyKey: unknown;
}) {
  if (typeof input.amount !== "number" || !Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new AppError("amount must be a positive whole number of Kenyan shillings", 400);
  }
  if (typeof input.phoneNumber !== "string" || !input.phoneNumber.trim()) {
    throw new AppError("phoneNumber is required", 400);
  }
  if (
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.trim().length < 8 ||
    input.idempotencyKey.trim().length > 128
  ) {
    throw new AppError("idempotencyKey must be between 8 and 128 characters", 400);
  }
  return {
    amount: input.amount,
    phoneNumber: normalizeMpesaPhoneNumber(input.phoneNumber),
    idempotencyKey: input.idempotencyKey.trim(),
  };
}

async function getExistingWithdrawal(idempotencyKey: string) {
  return prisma.walletTransaction.findUnique({ where: { idempotencyKey } });
}

function verifyExistingWithdrawal(
  existing: NonNullable<Awaited<ReturnType<typeof getExistingWithdrawal>>>,
  driverWalletId: string,
  amount: number,
  phoneNumber: string,
) {
  if (
    existing.type !== WalletTransactionType.WITHDRAWAL ||
    existing.driverWalletId !== driverWalletId ||
    toCents(existing.amount) !== toCents(amount) ||
    existing.mpesaPhoneNumber !== phoneNumber
  ) {
    throw new AppError("idempotencyKey has already been used for a different request", 409);
  }
  return existing;
}

async function reserveWithdrawal(
  currentUser: CurrentUser,
  amount: number,
  phoneNumber: string,
  idempotencyKey: string,
) {
  const driver = await getApprovedDriver(currentUser);
  const result = await prisma.$transaction(async (tx) => {
    const driverWallet = await tx.driverWallet.upsert({
      where: { driverId: driver.id },
      create: { driverId: driver.id, availableBalance: 0, pendingBalance: 0, totalEarned: 0 },
      update: {},
    });

    const scopedIdempotencyKey = `driver-withdrawal:${driverWallet.id}:${idempotencyKey}`;
    const existing = await tx.walletTransaction.findUnique({
      where: { idempotencyKey: scopedIdempotencyKey },
    });
    if (existing) {
      return {
        withdrawal: verifyExistingWithdrawal(existing, driverWallet.id, amount, phoneNumber),
        shouldInitiate: false,
      };
    }

    const unresolvedWithdrawal = await tx.walletTransaction.findFirst({
      where: {
        driverWalletId: driverWallet.id,
        type: WalletTransactionType.WITHDRAWAL,
        mpesaPayoutStatus: {
          in: [
            MpesaPayoutStatus.SUBMITTING,
            MpesaPayoutStatus.SUBMITTED,
            MpesaPayoutStatus.UNKNOWN,
          ],
        },
      },
      select: { id: true },
    });
    if (unresolvedWithdrawal) {
      throw new AppError("A previous withdrawal is still being processed or reconciled", 409);
    }

    const debit = await tx.driverWallet.updateMany({
      where: { id: driverWallet.id, availableBalance: { gte: amount } },
      data: { availableBalance: { decrement: amount } },
    });
    if (debit.count !== 1) {
      throw new AppError("Insufficient available balance for this withdrawal", 409);
    }

    const withdrawal = await tx.walletTransaction.create({
      data: {
        driverWalletId: driverWallet.id,
        type: WalletTransactionType.WITHDRAWAL,
        amount,
        idempotencyKey: scopedIdempotencyKey,
        mpesaPhoneNumber: phoneNumber,
        mpesaAmount: amount,
        mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
        note: config.paymentMode === "mock"
          ? "Mock payout simulation (no external transfer)"
          : "M-Pesa driver withdrawal",
      },
    });
    return { withdrawal, shouldInitiate: true };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return result;
}

async function savePayoutResult(
  withdrawalId: string,
  payout: B2CPayoutResult,
  status: MpesaPayoutStatus,
  failureReason: string | null = null,
) {
  if (!Number.isSafeInteger(payout.amount) || payout.amount <= 0) {
    throw new AppError("Daraja returned an invalid payout amount", 502);
  }
  const result = await prisma.walletTransaction.updateMany({
    where: {
      id: withdrawalId,
      type: WalletTransactionType.WITHDRAWAL,
      mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
    },
    data: {
      mpesaConversationId: payout.conversationId,
      mpesaOriginatorConversationId: payout.originatorConversationId,
      mpesaAmount: payout.amount,
      mpesaPayoutStatus: status,
      mpesaFailureReason: failureReason,
    },
  });
  if (result.count !== 1) {
    throw new AppError("M-Pesa payout was accepted but could not be correlated locally", 409);
  }
  const updated = await prisma.walletTransaction.findUnique({ where: { id: withdrawalId } });
  if (!updated) {
    throw new AppError("Withdrawal not found after payout initiation", 404);
  }
  return updated;
}

export async function withdrawDriverFunds(
  currentUser: CurrentUser,
  rawInput: { amount: unknown; phoneNumber: unknown; idempotencyKey: unknown },
) {
  const input = validateWithdrawalInput(rawInput);
  if (config.paymentMode === "live" && !config.mpesaLiveWithdrawalsEnabled) {
    throw new AppError("Live M-Pesa withdrawals are disabled by configuration", 503);
  }

  const driver = await getApprovedDriver(currentUser);
  const wallet = await prisma.driverWallet.findUnique({ where: { driverId: driver.id } });
  if (!wallet) {
    throw new AppError("Insufficient available balance for this withdrawal", 409);
  }

  const idempotencyKey = `driver-withdrawal:${wallet.id}:${input.idempotencyKey}`;
  const prior = await getExistingWithdrawal(idempotencyKey);
  if (prior) {
    return verifyExistingWithdrawal(prior, wallet.id, input.amount, input.phoneNumber);
  }

  let reservation: Awaited<ReturnType<typeof reserveWithdrawal>>;
  try {
    reservation = await reserveWithdrawal(
      currentUser,
      input.amount,
      input.phoneNumber,
      input.idempotencyKey,
    );
  } catch (error) {
    if (isConcurrentWrite(error)) {
      const raced = await getExistingWithdrawal(idempotencyKey);
      if (raced) {
        return verifyExistingWithdrawal(raced, wallet.id, input.amount, input.phoneNumber);
      }
      throw new AppError("Wallet changed during withdrawal; refresh and try again", 409);
    }
    throw error;
  }

  const { withdrawal, shouldInitiate } = reservation;
  if (!shouldInitiate) {
    return withdrawal;
  }

  if (withdrawal.mpesaPayoutStatus !== MpesaPayoutStatus.SUBMITTING) {
    return withdrawal;
  }

  try {
    const payout = await initiateB2CPayout({
      amount: input.amount,
      phoneNumber: input.phoneNumber,
      remarks: `CarGo driver withdrawal ${withdrawal.id.slice(0, 20)}`,
      occasion: withdrawal.id.slice(0, 20),
    });
    if (payout.amount !== input.amount) {
      await prisma.walletTransaction.updateMany({
        where: { id: withdrawal.id, mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING },
        data: {
          mpesaConversationId: payout.conversationId,
          mpesaOriginatorConversationId: payout.originatorConversationId,
          mpesaAmount: payout.amount,
          mpesaPayoutStatus: MpesaPayoutStatus.UNKNOWN,
          mpesaFailureReason: "Provider amount differed from the reserved withdrawal amount",
        },
      });
      throw new AppError("M-Pesa payout amount did not match the reserved withdrawal", 502);
    }

    const status = config.paymentMode === "mock"
      ? MpesaPayoutStatus.COMPLETED
      : MpesaPayoutStatus.SUBMITTED;
    return await savePayoutResult(withdrawal.id, payout, status);
  } catch (error) {
    if (config.paymentMode === "mock") {
      throw error;
    }
    const reason = error instanceof AppError
      ? error.message
      : "M-Pesa payout outcome is unknown; funds remain reserved pending reconciliation";
    await prisma.walletTransaction.updateMany({
      where: {
        id: withdrawal.id,
        mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
      },
      data: {
        mpesaPayoutStatus: MpesaPayoutStatus.UNKNOWN,
        mpesaFailureReason: reason,
      },
    });
    const updated = await prisma.walletTransaction.findUnique({ where: { id: withdrawal.id } });
    if (!updated) throw new AppError("Withdrawal not found after payout initiation", 404);
    return updated;
  }
}

async function findWithdrawalForCallback(
  tx: PrismaTransactionClient,
  callback: DriverWithdrawalCallback,
) {
  return tx.walletTransaction.findUnique({
    where: { mpesaConversationId: callback.conversationId },
  });
}

export async function processDriverWithdrawalResultTx(
  tx: PrismaTransactionClient,
  callback: DriverWithdrawalCallback,
): Promise<DriverWithdrawalCallbackOutcome | null> {
  const withdrawal = await findWithdrawalForCallback(tx, callback);
  if (!withdrawal || withdrawal.type !== WalletTransactionType.WITHDRAWAL) return null;

  if (
    withdrawal.mpesaPayoutStatus === MpesaPayoutStatus.COMPLETED ||
    withdrawal.mpesaPayoutStatus === MpesaPayoutStatus.FAILED
  ) {
    return { kind: "withdrawal-duplicate", withdrawalId: withdrawal.id };
  }
  if (
    withdrawal.mpesaPayoutStatus !== MpesaPayoutStatus.SUBMITTED &&
    withdrawal.mpesaPayoutStatus !== MpesaPayoutStatus.UNKNOWN
  ) {
    return { kind: "withdrawal-ignored", withdrawalId: withdrawal.id };
  }
  if (
    !callback.originatorConversationId ||
    callback.originatorConversationId !== withdrawal.mpesaOriginatorConversationId
  ) {
    return {
      kind: "withdrawal-mismatch",
      withdrawalId: withdrawal.id,
      reason: "Originator conversation ID did not match the stored withdrawal",
    };
  }

  if (callback.resultCode === 0 && (
    !callback.transactionReceipt ||
    callback.transactionAmount === undefined ||
    withdrawal.mpesaAmount === null ||
    callback.transactionAmount !== withdrawal.mpesaAmount ||
    toCents(withdrawal.amount) !== toCents(withdrawal.mpesaAmount)
  )) {
    return {
      kind: "withdrawal-mismatch",
      withdrawalId: withdrawal.id,
      reason: "Successful B2C result did not match the withdrawal amount or receipt",
    };
  }

  const succeeded = callback.resultCode === 0;
  const updated = await tx.walletTransaction.updateMany({
    where: {
      id: withdrawal.id,
      type: WalletTransactionType.WITHDRAWAL,
      mpesaPayoutStatus: { in: [MpesaPayoutStatus.SUBMITTED, MpesaPayoutStatus.UNKNOWN] },
      mpesaConversationId: callback.conversationId,
      mpesaOriginatorConversationId: callback.originatorConversationId,
    },
    data: {
      mpesaPayoutStatus: succeeded ? MpesaPayoutStatus.COMPLETED : MpesaPayoutStatus.FAILED,
      mpesaReceiptNumber: succeeded ? callback.transactionReceipt : undefined,
      mpesaResultCode: callback.resultCode,
      mpesaFailureReason: succeeded ? null : callback.resultDescription,
    },
  });
  if (updated.count !== 1) {
    return { kind: "withdrawal-race", withdrawalId: withdrawal.id };
  }

  if (!succeeded) {
    if (!withdrawal.driverWalletId) {
      throw new AppError("Withdrawal is missing its driver wallet", 409);
    }
    await tx.driverWallet.update({
      where: { id: withdrawal.driverWalletId },
      data: { availableBalance: { increment: withdrawal.amount } },
    });
  }

  return {
    kind: succeeded ? "withdrawal-completed" : "withdrawal-failed",
    withdrawalId: withdrawal.id,
  };
}

export async function processDriverWithdrawalTimeoutTx(
  tx: PrismaTransactionClient,
  callback: DriverWithdrawalCallback,
): Promise<DriverWithdrawalCallbackOutcome | null> {
  const withdrawal = await findWithdrawalForCallback(tx, callback);
  if (!withdrawal || withdrawal.type !== WalletTransactionType.WITHDRAWAL) return null;

  if (
    withdrawal.mpesaPayoutStatus === MpesaPayoutStatus.UNKNOWN
  ) {
    return { kind: "withdrawal-duplicate", withdrawalId: withdrawal.id };
  }
  if (withdrawal.mpesaPayoutStatus !== MpesaPayoutStatus.SUBMITTED) {
    return { kind: "withdrawal-ignored", withdrawalId: withdrawal.id };
  }
  if (
    !callback.originatorConversationId ||
    callback.originatorConversationId !== withdrawal.mpesaOriginatorConversationId
  ) {
    return {
      kind: "withdrawal-mismatch",
      withdrawalId: withdrawal.id,
      reason: "Originator conversation ID did not match the stored withdrawal",
    };
  }

  const updated = await tx.walletTransaction.updateMany({
    where: {
      id: withdrawal.id,
      type: WalletTransactionType.WITHDRAWAL,
      mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTED,
      mpesaConversationId: callback.conversationId,
      mpesaOriginatorConversationId: callback.originatorConversationId,
    },
    data: {
      mpesaPayoutStatus: MpesaPayoutStatus.UNKNOWN,
      mpesaResultCode: callback.resultCode,
      mpesaFailureReason: callback.resultDescription,
    },
  });
  return updated.count === 1
    ? { kind: "withdrawal-timeout", withdrawalId: withdrawal.id }
    : { kind: "withdrawal-race", withdrawalId: withdrawal.id };
}
