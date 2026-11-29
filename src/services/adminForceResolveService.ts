import {
  CancellationStatus,
  DisputeStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  Prisma,
  RefundStatus,
  TripStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import { fromCents, toCents, type MoneyValue } from "../lib/money";
import { assertAdminCapability, ADMIN_CAPABILITIES, type AdminActor } from "./adminService";
import { createAdminAuditLog } from "./adminAuditService";
import { forceCompleteTripTx } from "./completionService";
import { initiateApprovedMpesaRefund } from "./mpesaRefundService";
import { createRefundTx } from "./refundService";

export type ForceResolveAction = "FORCE_COMPLETE" | "FORCE_CANCEL";

export interface ForceResolvePayload {
  action: ForceResolveAction;
  reason: string;
}

const FORCE_CANCELLABLE_STATUSES: TripStatus[] = [
  TripStatus.PAYMENT_PENDING,
  TripStatus.BOOKED,
  TripStatus.PICKUP_PENDING,
  TripStatus.PICKUP_INSPECTION,
  TripStatus.TRIP_START_PENDING,
  TripStatus.TRIP_ACTIVE,
  TripStatus.IN_TRANSIT,
  TripStatus.DELIVERY_PENDING,
];

type RefundSnapshot = {
  amount: MoneyValue;
  status: RefundStatus;
};

type ForceCancelWalletSnapshot = {
  customerPaymentAmount: MoneyValue;
  refundAmount: MoneyValue;
  driverFee: MoneyValue;
  fuelBudget: MoneyValue;
  carGoFee: MoneyValue;
  driverCompensationReleased: MoneyValue;
  driverCompensationRemaining: MoneyValue;
  releaseAccountingVersion: number;
  fuelAllocated: MoneyValue;
  fuelSpent: MoneyValue;
  fuelPending: MoneyValue;
  fuelRemaining: MoneyValue;
  fuelAccountingStatus: string;
};

export function calculateForceCancelRefundCents(
  input: {
    bookingAmount: MoneyValue;
    driverFee: MoneyValue;
    fuelBudget: MoneyValue | null;
    paymentAmount: MoneyValue;
    wallet: ForceCancelWalletSnapshot;
    refunds: RefundSnapshot[];
  },
) {
  const { wallet } = input;
  if (wallet.releaseAccountingVersion !== 2 || wallet.fuelAccountingStatus !== "RESTRICTED") {
    throw new AppError("Trip wallet accounting must be reconciled before force cancellation", 409);
  }
  if (input.fuelBudget === null) {
    throw new AppError("Trip fuel budget is unavailable for force cancellation", 409);
  }

  const bookingAmountCents = toCents(input.bookingAmount);
  const paymentAmountCents = toCents(input.paymentAmount);
  const driverFeeCents = toCents(input.driverFee);
  const fuelBudgetCents = toCents(input.fuelBudget);
  const walletDriverFeeCents = toCents(wallet.driverFee);
  const walletFuelBudgetCents = toCents(wallet.fuelBudget);
  const fuelAllocatedCents = toCents(wallet.fuelAllocated);
  const fuelSpentCents = toCents(wallet.fuelSpent);
  const fuelPendingCents = toCents(wallet.fuelPending);
  const fuelRemainingCents = toCents(wallet.fuelRemaining);
  const driverReleasedCents = toCents(wallet.driverCompensationReleased);
  const driverRemainingCents = toCents(wallet.driverCompensationRemaining);
  const carGoFeeCents = toCents(wallet.carGoFee);
  const completedRefundCents = input.refunds
    .filter((refund) => refund.status === RefundStatus.COMPLETED)
    .reduce((sum, refund) => sum + toCents(refund.amount), 0);
  const recordedRefundCents = input.refunds
    .reduce((sum, refund) => sum + toCents(refund.amount), 0);

  if (
    paymentAmountCents <= 0 ||
    driverFeeCents < 0 ||
    fuelBudgetCents < 0 ||
    carGoFeeCents < 0 ||
    toCents(wallet.customerPaymentAmount) !== paymentAmountCents ||
    paymentAmountCents !== bookingAmountCents ||
    walletDriverFeeCents !== driverFeeCents ||
    walletFuelBudgetCents !== fuelBudgetCents ||
    fuelAllocatedCents !== fuelBudgetCents ||
    walletDriverFeeCents + walletFuelBudgetCents + carGoFeeCents !== paymentAmountCents
  ) {
    throw new AppError("Payment and trip wallet totals do not reconcile; force cancellation is blocked", 409);
  }
  if (
    driverReleasedCents < 0 ||
    driverRemainingCents < 0 ||
    driverReleasedCents + driverRemainingCents !== driverFeeCents
  ) {
    throw new AppError("Driver compensation balance does not reconcile; force cancellation is blocked", 409);
  }
  if (
    fuelSpentCents < 0 ||
    fuelPendingCents < 0 ||
    fuelRemainingCents < 0 ||
    fuelAllocatedCents !== fuelSpentCents + fuelPendingCents + fuelRemainingCents
  ) {
    throw new AppError("Fuel allocation does not reconcile; force cancellation is blocked", 409);
  }
  if (recordedRefundCents < 0 || toCents(wallet.refundAmount) !== recordedRefundCents) {
    throw new AppError("Recorded refunds do not reconcile with the trip wallet; force cancellation is blocked", 409);
  }

  const refundableCents = driverRemainingCents + fuelRemainingCents - completedRefundCents;
  if (refundableCents < 0) {
    throw new AppError("Previously completed refunds exceed the remaining escrow; force cancellation is blocked", 409);
  }
  return refundableCents;
}

function validateForceResolvePayload(payload: ForceResolvePayload): ForceResolvePayload {
  if (payload?.action !== "FORCE_COMPLETE" && payload?.action !== "FORCE_CANCEL") {
    throw new AppError("action must be FORCE_COMPLETE or FORCE_CANCEL", 400);
  }
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (!reason || reason.length > 500) {
    throw new AppError("reason must be a non-empty string of at most 500 characters", 400);
  }
  return { action: payload.action, reason };
}

async function forceCancelTripTx(
  tx: PrismaTransactionClient,
  tripId: string,
  currentUser: AdminActor,
  reason: string,
) {
  const trip = await tx.trip.findUnique({
    where: { id: tripId },
    include: {
      payment: { include: { refunds: true } },
      paymentAttempts: { select: { status: true } },
      tripWallet: true,
      dispute: true,
    },
  });
  if (!trip) {
    throw new AppError("Trip not found", 404);
  }
  if (!FORCE_CANCELLABLE_STATUSES.includes(trip.status)) {
    throw new AppError("Force cancellation is not allowed in the current trip status", 409);
  }

  const pendingCancellation = await tx.cancellation.findUnique({
    where: { pendingTripId: tripId },
    select: { id: true },
  });
  if (pendingCancellation) {
    throw new AppError("Resolve the pending cancellation request before force cancellation", 409);
  }
  if (
    trip.status === TripStatus.DISPUTED ||
    trip.dispute?.status === DisputeStatus.OPEN ||
    trip.dispute?.status === DisputeStatus.UNDER_REVIEW
  ) {
    throw new AppError("Force cancellation is blocked while this trip has an active dispute", 409);
  }
  if (trip.paymentAttempts.some((attempt) => attempt.status === PaymentAttemptStatus.PENDING)) {
    throw new AppError("A payment attempt is still pending; reconcile it before force cancellation", 409);
  }
  if (trip.payment?.status === PaymentStatus.PENDING) {
    throw new AppError("Customer payment is still pending; reconcile it before force cancellation", 409);
  }

  const refunds = trip.payment?.refunds ?? [];
  if (refunds.some((refund) => refund.status === RefundStatus.PENDING || refund.status === RefundStatus.TIMEOUT)) {
    throw new AppError("Resolve pending or timed-out refunds before force cancellation", 409);
  }

  let refundAmountCents = 0;
  if (trip.payment?.status === PaymentStatus.CONFIRMED) {
    if (!trip.tripWallet) {
      throw new AppError("A confirmed payment has no trip wallet; force cancellation is blocked", 409);
    }
    refundAmountCents = calculateForceCancelRefundCents({
      bookingAmount: trip.bookingAmount,
      driverFee: trip.driverFee,
      fuelBudget: trip.fuelBudget,
      paymentAmount: trip.payment.amount,
      wallet: trip.tripWallet,
      refunds,
    });
  } else if (trip.status !== TripStatus.PAYMENT_PENDING || trip.tripWallet) {
    throw new AppError("A confirmed payment and reconciled wallet are required for force cancellation", 409);
  }

  const refundAmount = fromCents(refundAmountCents);
  const reviewedAt = new Date();
  const cancellation = await tx.cancellation.create({
    data: {
      tripId,
      initiatedById: currentUser.userId,
      initiatorRole: UserRole.ADMIN,
      reason,
      statusBefore: trip.status,
      statusAfter: TripStatus.CANCELLED,
      status: CancellationStatus.APPROVED,
      refundAmount,
      reviewedById: currentUser.userId,
      reviewedAt,
      decisionReason: reason,
    },
  });

  let refund: Awaited<ReturnType<typeof createRefundTx>> | null = null;
  if (refundAmountCents > 0) {
    refund = await createRefundTx(
      tx,
      tripId,
      {
        amount: refundAmount,
        reason: `Admin force cancellation ${cancellation.id}: ${reason}`,
      },
      currentUser,
    );

    const wallet = trip.tripWallet;
    if (!wallet) {
      throw new AppError("Trip wallet not found while recording the force-cancel refund", 409);
    }
    const walletUpdate = await tx.tripWallet.updateMany({
      where: {
        id: wallet.id,
        driverCompensationRemaining: wallet.driverCompensationRemaining,
        fuelRemaining: wallet.fuelRemaining,
      },
      data: {
        driverCompensationRemaining: 0,
        driverAmountReleased: wallet.driverCompensationReleased,
        driverAmountRemaining: 0,
        fuelRemaining: 0,
      },
    });
    if (walletUpdate.count !== 1) {
      throw new AppError("Trip wallet changed during force cancellation; retry the request", 409);
    }
  } else if (trip.tripWallet) {
    const wallet = trip.tripWallet;
    const walletUpdate = await tx.tripWallet.updateMany({
      where: {
        id: wallet.id,
        driverCompensationRemaining: wallet.driverCompensationRemaining,
        fuelRemaining: wallet.fuelRemaining,
      },
      data: {
        driverCompensationRemaining: 0,
        driverAmountReleased: wallet.driverCompensationReleased,
        driverAmountRemaining: 0,
        fuelRemaining: 0,
      },
    });
    if (walletUpdate.count !== 1) {
      throw new AppError("Trip wallet changed during force cancellation; retry the request", 409);
    }
  }

  const tripUpdate = await tx.trip.updateMany({
    where: { id: tripId, status: trip.status },
    data: {
      status: TripStatus.CANCELLED,
      refundAmount,
      driverAmountReleased: trip.tripWallet?.driverCompensationReleased ?? trip.driverAmountReleased,
      driverAmountRemaining: 0,
    },
  });
  if (tripUpdate.count !== 1) {
    throw new AppError("Trip status changed while force cancelling; refresh and retry", 409);
  }

  await tx.transportRequest.update({
    where: { id: trip.transportRequestId },
    data: { status: TripStatus.CANCELLED },
  });

  await createAdminAuditLog({
    actorId: currentUser.userId,
    entity: "Trip",
    entityId: tripId,
    action: "TRIP_FORCE_CANCELLED",
    capability: ADMIN_CAPABILITIES.TRIP_OVERSIGHT,
    previousState: trip.status,
    newState: TripStatus.CANCELLED,
    reason,
    result: "SUCCESS",
    metadata: {
      cancellationId: cancellation.id,
      refundId: refund?.id ?? null,
      refundAmountCents,
      paymentStatus: trip.payment?.status ?? null,
    },
    tx,
  });

  const updatedTrip = await tx.trip.findUnique({ where: { id: tripId } });
  if (!updatedTrip) {
    throw new AppError("Trip not found after force cancellation", 404);
  }

  return { trip: updatedTrip, cancellation, refund };
}

export async function forceResolveTrip(
  tripId: string,
  payload: ForceResolvePayload,
  currentUser: AdminActor,
) {
  const validatedPayload = validateForceResolvePayload(payload);
  await assertAdminCapability(currentUser, ADMIN_CAPABILITIES.TRIP_OVERSIGHT);

  try {
    if (validatedPayload.action === "FORCE_COMPLETE") {
      return await prisma.$transaction(async (tx) => {
        const completion = await forceCompleteTripTx(tx, tripId, currentUser);
        await createAdminAuditLog({
          actorId: currentUser.userId,
          entity: "Trip",
          entityId: tripId,
          action: "TRIP_FORCE_COMPLETED",
          capability: ADMIN_CAPABILITIES.TRIP_OVERSIGHT,
          previousState: TripStatus.DELIVERED,
          newState: TripStatus.COMPLETED,
          reason: validatedPayload.reason,
          result: "SUCCESS",
          metadata: {
            releaseAmountCents: toCents(completion.driverRelease.amount),
            walletTransactionType: completion.driverRelease.type,
          },
          tx,
        });
        return {
          action: validatedPayload.action,
          trip: completion.trip,
          driverRelease: completion.driverRelease,
          cancellation: null,
          refund: null,
          payout: null,
        };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }

    const result = await prisma.$transaction(
      (tx) => forceCancelTripTx(tx, tripId, currentUser, validatedPayload.reason),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (!result.refund) {
      return {
        action: validatedPayload.action,
        ...result,
        payout: null,
      };
    }

    try {
      const payoutRefund = await initiateApprovedMpesaRefund(result.refund.id);
      return {
        action: validatedPayload.action,
        ...result,
        refund: payoutRefund,
        payout: { status: payoutRefund.mpesaPayoutStatus, error: null },
      };
    } catch (error) {
      if (!(error instanceof AppError)) {
        throw error;
      }
      const pendingRefund = await prisma.refund.findUnique({ where: { id: result.refund.id } });
      return {
        action: validatedPayload.action,
        ...result,
        refund: pendingRefund ?? result.refund,
        payout: {
          status: pendingRefund?.mpesaPayoutStatus ?? result.refund.mpesaPayoutStatus,
          error: error.message,
        },
      };
    }
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "P2002" || error.code === "P2034")
    ) {
      throw new AppError("Trip or financial state changed concurrently; refresh and retry", 409);
    }
    throw error;
  }
}
