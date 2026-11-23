import { Prisma } from "@prisma/client";
import crypto from "crypto";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import {
  LedgerDirection,
  LedgerEventType,
  PaymentStatus,
  RefundStatus,
  UserRole,
} from "@prisma/client";
import { CurrentUser, verifyTripParticipation } from "./authorizationService";
import { fromCents, toCents } from "../lib/money";

export interface RefundPayload {
  amount: number;
  reason: string;
}

export async function createRefund(tripId: string, payload: RefundPayload, currentUser: CurrentUser) {
  return prisma.$transaction(async (tx) => createRefundTx(tx, tripId, payload, currentUser));
}

export async function createRefundTx(
  tx: PrismaTransactionClient,
  tripId: string,
  payload: RefundPayload,
  currentUser: CurrentUser,
) {
  const trip = await verifyTripParticipation(tripId, currentUser, tx);

  if (currentUser.role === UserRole.DRIVER) {
    throw new AppError("Drivers may not initiate customer refunds", 403);
  }

  const payment = await tx.payment.findUnique({
    where: { tripId },
    include: { refunds: true },
  });

  if (!payment) {
    throw new AppError("Payment not found for this trip", 404);
  }

  if (payment.status !== PaymentStatus.CONFIRMED) {
    throw new AppError("Refunds may only be processed for confirmed payments", 400);
  }

  const amount = payload.amount;
  if (typeof amount !== "number" || Number.isNaN(amount) || amount <= 0) {
    throw new AppError("Refund amount must be a positive number", 400);
  }

  const reason = payload.reason?.trim();
  if (!reason) {
    throw new AppError("Refund reason is required", 400);
  }
  if (reason.length > 500) {
    throw new AppError("Refund reason must not exceed 500 characters", 400);
  }

  const requestKey = `refund-request:${payment.id}:${crypto
    .createHash("sha256")
    .update(`${amount}\n${reason}`)
    .digest("hex")}`;
  const existingRequest = await tx.refund.findUnique({ where: { requestKey } });
  if (existingRequest) {
    return existingRequest;
  }

  const alreadyRefundedCents = payment.refunds
    .filter((refund) => refund.status !== RefundStatus.FAILED)
    .reduce((sum, refund) => sum + toCents(refund.amount), 0);
  const refundableAmountCents = toCents(payment.amount) - alreadyRefundedCents;

  if (refundableAmountCents <= 0) {
    throw new AppError("Payment has already been fully refunded", 400);
  }

  if (toCents(amount) > refundableAmountCents) {
    throw new AppError("Refund amount exceeds refundable balance", 400);
  }

  const tripWallet = await tx.tripWallet.findUnique({
    where: { tripId },
  });

  if (!tripWallet) {
    throw new AppError("Trip wallet not found for refund processing", 400);
  }

  const updatedTripWalletCount = await tx.tripWallet.updateMany({
    where: { id: tripWallet.id, refundAmount: tripWallet.refundAmount },
    data: {
      refundAmount: fromCents(toCents(tripWallet.refundAmount) + toCents(amount)),
    },
  });

  if (updatedTripWalletCount.count !== 1) {
    throw new AppError(
      "Refund could not be completed due to concurrent modification. Please retry.",
      409,
    );
  }

  const refund = await tx.refund.create({
    data: {
      tripId,
      paymentId: payment.id,
      customerId: trip.customerId ?? payment.customerId,
      amount,
      status: RefundStatus.PENDING,
      reason,
      requestKey,
    },
  });

  await tx.ledgerEntry.create({
    data: {
      tripId,
      eventType: LedgerEventType.REFUND_ISSUED,
      amountCents: toCents(refund.amount),
      direction: LedgerDirection.OUTFLOW,
      description: reason,
      referenceId: refund.id,
      idempotencyKey: `refund-issued:${refund.id}`,
    },
  });

  return refund;
}
