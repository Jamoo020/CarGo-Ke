import {
  CancellationStatus,
  LedgerDirection,
  LedgerEventType,
  PaymentStatus,
  RefundStatus,
  Prisma,
  TripStatus,
  UserRole,
  WalletTransactionType,
} from "@prisma/client";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import { calculateDriverRelease, fromCents, toCents, type MoneyValue } from "../lib/money";
import { createAdminAuditLog } from "./adminAuditService";
import { CurrentUser, verifyTripParticipation } from "./authorizationService";
import { createRefundTx } from "./refundService";
import { initiateApprovedMpesaRefund } from "./mpesaRefundService";

export interface CancellationPayload {
  reason: string;
}

export interface CancellationDecisionPayload {
  decision: "APPROVE" | "REJECT";
  reason?: string;
}

const CANCELLABLE_STATUSES: TripStatus[] = [
  TripStatus.PAYMENT_PENDING,
  TripStatus.BOOKED,
  TripStatus.PICKUP_PENDING,
  TripStatus.PICKUP_INSPECTION,
  TripStatus.TRIP_START_PENDING,
  TripStatus.TRIP_ACTIVE,
  TripStatus.IN_TRANSIT,
  TripStatus.DELIVERY_PENDING,
];

export async function cancelTrip(
  tripId: string,
  payload: CancellationPayload,
  currentUser: CurrentUser,
  tx: PrismaTransactionClient,
) {
  const trip = await verifyTripParticipation(tripId, currentUser, tx);

  if (trip.status === TripStatus.DELIVERED || trip.status === TripStatus.COMPLETED) {
    throw new AppError("Delivered or completed trips cannot be cancelled", 400);
  }
  if (!CANCELLABLE_STATUSES.includes(trip.status)) {
    throw new AppError("Trip cannot be cancelled in its current status", 400);
  }

  const isRestrictedStatus =
    trip.status === TripStatus.TRIP_ACTIVE ||
    trip.status === TripStatus.IN_TRANSIT ||
    trip.status === TripStatus.DELIVERY_PENDING;
  if (
    isRestrictedStatus &&
    (currentUser.role === UserRole.CUSTOMER || currentUser.role === UserRole.AUTHORIZED_REPRESENTATIVE)
  ) {
    throw new AppError(
      "Cancellation at the current trip stage is restricted. Please use the dispute workflow if appropriate.",
      400,
    );
  }

  const reason = payload.reason?.trim();
  if (!reason) {
    throw new AppError("Cancellation reason is required", 400);
  }
  if (reason.length > 500) {
    throw new AppError("Cancellation reason must not exceed 500 characters", 400);
  }

  const pendingCancellation = await tx.cancellation.findUnique({
    where: { pendingTripId: tripId },
    select: { id: true },
  });
  if (pendingCancellation) {
    throw new AppError("Trip already has a cancellation pending review", 409);
  }

  return tx.cancellation.create({
    data: {
      tripId,
      pendingTripId: tripId,
      initiatedById: currentUser.userId,
      initiatorRole: currentUser.role,
      reason,
      statusBefore: trip.status,
      statusAfter: TripStatus.CANCELLED,
      status: CancellationStatus.REQUESTED,
      refundAmount: 0,
    },
  });
}

type CancellationTrip = {
  id: string;
  transportRequestId: string;
  driverId: string;
  status: TripStatus;
  bookingAmount: MoneyValue;
  driverFee: MoneyValue;
  fuelBudget: MoneyValue | null;
  driverAmountReleased: MoneyValue;
};

async function getCancellationFinancials(
  tx: PrismaTransactionClient,
  trip: CancellationTrip,
) {
  if (trip.status === TripStatus.PAYMENT_PENDING) {
    const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
    if (payment?.status !== PaymentStatus.CONFIRMED) {
      return { refundCents: 0, driverCompensationCents: 0 };
    }
    return { refundCents: toCents(trip.bookingAmount), driverCompensationCents: 0 };
  }

  if (trip.status === TripStatus.BOOKED) {
    const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
    if (payment?.status !== PaymentStatus.CONFIRMED) {
      throw new AppError("A booked trip must have a confirmed payment before cancellation", 409);
    }
    return { refundCents: toCents(trip.bookingAmount), driverCompensationCents: 0 };
  }

  if (
    trip.status === TripStatus.PICKUP_PENDING ||
    trip.status === TripStatus.PICKUP_INSPECTION ||
    trip.status === TripStatus.TRIP_START_PENDING
  ) {
    const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
    if (payment?.status !== PaymentStatus.CONFIRMED) {
      throw new AppError("A trip in pickup review must have a confirmed payment", 409);
    }
    if (trip.fuelBudget === null) {
      throw new AppError("Trip fuel budget is unavailable for cancellation", 409);
    }

    const driverRelease = calculateDriverRelease(trip.driverFee);
    return {
      refundCents: toCents(trip.fuelBudget) + driverRelease.finalReleaseCents,
      driverCompensationCents: driverRelease.firstReleaseCents,
    };
  }

  if (
    trip.status === TripStatus.TRIP_ACTIVE ||
    trip.status === TripStatus.IN_TRANSIT ||
    trip.status === TripStatus.DELIVERY_PENDING
  ) {
    return { refundCents: 0, driverCompensationCents: 0 };
  }

  throw new AppError("Trip cannot be cancelled in its current status", 400);
}

async function settleDriverWalletForCancellation(
  tx: PrismaTransactionClient,
  trip: CancellationTrip,
  cancellationId: string,
  driverCompensationCents: number,
) {
  const tripWallet = await tx.tripWallet.findUnique({ where: { tripId: trip.id } });
  if (!tripWallet) {
    if (trip.status === TripStatus.PAYMENT_PENDING && driverCompensationCents === 0) {
      return { released: trip.driverAmountReleased ?? 0, remaining: 0 };
    }
    throw new AppError("Trip wallet not found for cancellation settlement", 409);
  }

  const previouslyReleasedCents = toCents(tripWallet.driverCompensationReleased);
  if (driverCompensationCents > 0 && previouslyReleasedCents !== 0) {
    throw new AppError("Driver funds were already released before this cancellation tier", 409);
  }
  const releasedCents = previouslyReleasedCents + driverCompensationCents;
  const releasedAmount = fromCents(releasedCents);

  const walletUpdate = await tx.tripWallet.updateMany({
    where: {
      id: tripWallet.id,
      driverCompensationReleased: tripWallet.driverCompensationReleased,
    },
    data: {
      driverCompensationReleased: releasedAmount,
      driverCompensationRemaining: 0,
      driverAmountReleased: releasedAmount,
      driverAmountRemaining: 0,
    },
  });
  if (walletUpdate.count !== 1) {
    throw new AppError("Trip wallet changed during cancellation; retry the decision", 409);
  }

  if (driverCompensationCents > 0) {
    const amount = fromCents(driverCompensationCents);
    const driverWallet = await tx.driverWallet.upsert({
      where: { driverId: trip.driverId },
      create: {
        driverId: trip.driverId,
        availableBalance: amount,
        pendingBalance: 0,
        totalEarned: amount,
      },
      update: {
        availableBalance: { increment: amount },
        totalEarned: { increment: amount },
      },
    });

    const walletTransaction = await tx.walletTransaction.create({
      data: {
        tripWalletId: tripWallet.id,
        driverWalletId: driverWallet.id,
        type: WalletTransactionType.DRIVER_ADJUSTMENT,
        amount,
        idempotencyKey: `cancellation-driver-compensation:${cancellationId}`,
        note: "Cancellation compensation (30% of driver fee)",
      },
    });
    await tx.ledgerEntry.create({
      data: {
        tripId: trip.id,
        eventType: LedgerEventType.DRIVER_CANCELLATION_COMP,
        amountCents: driverCompensationCents,
        direction: LedgerDirection.OUTFLOW,
        description: "Cancellation compensation (30% of driver fee)",
        referenceId: walletTransaction.id,
        idempotencyKey: `wallet-transaction:${walletTransaction.id}`,
      },
    });
  }

  return { released: releasedAmount, remaining: 0 };
}

export async function decideTripCancellationTx(
  tx: PrismaTransactionClient,
  tripId: string,
  payload: CancellationDecisionPayload,
  currentUser: CurrentUser,
  refundIds: string[] = [],
) {
  if (currentUser.role !== UserRole.ADMIN) {
    throw new AppError("Only admins may decide trip cancellations", 403);
  }
  if (payload?.decision !== "APPROVE" && payload?.decision !== "REJECT") {
    throw new AppError("decision must be APPROVE or REJECT", 400);
  }

  const decisionReason = payload.reason?.trim() || null;
  if (payload.reason !== undefined && (!decisionReason || decisionReason.length > 500)) {
    throw new AppError("Decision reason must be a non-empty string of at most 500 characters", 400);
  }

  const cancellation = await tx.cancellation.findUnique({
    where: { pendingTripId: tripId },
  });
  if (!cancellation || cancellation.status !== CancellationStatus.REQUESTED) {
    throw new AppError("No cancellation is pending review for this trip", 404);
  }

  const trip = await verifyTripParticipation(tripId, currentUser, tx);
  if (trip.status !== cancellation.statusBefore) {
    throw new AppError("Trip status changed while cancellation was pending; refresh and retry", 409);
  }

  const reviewedAt = new Date();
  if (payload.decision === "REJECT") {
    const rejected = await tx.cancellation.updateMany({
      where: { id: cancellation.id, status: CancellationStatus.REQUESTED },
      data: {
        status: CancellationStatus.REJECTED,
        statusAfter: trip.status,
        pendingTripId: null,
        reviewedById: currentUser.userId,
        reviewedAt,
        decisionReason,
      },
    });
    if (rejected.count !== 1) {
      throw new AppError("Cancellation decision changed concurrently; refresh and retry", 409);
    }

    await createAdminAuditLog({
      actorId: currentUser.userId,
      entity: "Cancellation",
      entityId: cancellation.id,
      action: "CANCELLATION_REJECTED",
      capability: "TRIP_OVERSIGHT",
      previousState: CancellationStatus.REQUESTED,
      newState: CancellationStatus.REJECTED,
      reason: decisionReason,
      result: "SUCCESS",
      tx,
    });
    return tx.cancellation.findUnique({ where: { id: cancellation.id } });
  }

  const financials = await getCancellationFinancials(tx, trip);
  const refundAmount = fromCents(financials.refundCents);
  if (financials.refundCents > 0) {
    const refund = await createRefundTx(
      tx,
      tripId,
      {
        amount: refundAmount,
        reason: `Cancellation refund ${cancellation.id}`,
      },
      currentUser,
    );
    if (refund.status === RefundStatus.PENDING) {
      refundIds.push(refund.id);
    }
  }

  const driverSettlement = await settleDriverWalletForCancellation(
    tx,
    trip,
    cancellation.id,
    financials.driverCompensationCents,
  );
  const tripUpdate = await tx.trip.updateMany({
    where: { id: tripId, status: trip.status },
    data: {
      status: TripStatus.CANCELLED,
      refundAmount,
      driverAmountReleased: driverSettlement.released,
      driverAmountRemaining: driverSettlement.remaining,
    },
  });
  if (tripUpdate.count !== 1) {
    throw new AppError("Trip status changed while approving cancellation; refresh and retry", 409);
  }

  await tx.transportRequest.update({
    where: { id: trip.transportRequestId },
    data: { status: TripStatus.CANCELLED },
  });

  const approved = await tx.cancellation.updateMany({
    where: { id: cancellation.id, status: CancellationStatus.REQUESTED },
    data: {
      status: CancellationStatus.APPROVED,
      statusAfter: TripStatus.CANCELLED,
      refundAmount,
      pendingTripId: null,
      reviewedById: currentUser.userId,
      reviewedAt,
      decisionReason,
    },
  });
  if (approved.count !== 1) {
    throw new AppError("Cancellation decision changed concurrently; refresh and retry", 409);
  }

  await createAdminAuditLog({
    actorId: currentUser.userId,
    entity: "Cancellation",
    entityId: cancellation.id,
    action: "CANCELLATION_APPROVED",
    capability: "TRIP_OVERSIGHT",
    previousState: CancellationStatus.REQUESTED,
    newState: CancellationStatus.APPROVED,
    reason: decisionReason,
    result: "SUCCESS",
    metadata: {
      tripId,
      refundAmount,
      driverCompensation: fromCents(financials.driverCompensationCents),
    },
    tx,
  });
  return tx.cancellation.findUnique({ where: { id: cancellation.id } });
}

export async function decideTripCancellation(
  tripId: string,
  payload: CancellationDecisionPayload,
  currentUser: CurrentUser,
) {
  const refundIds: string[] = [];
  const cancellation = await prisma.$transaction(
    (tx) => decideTripCancellationTx(tx, tripId, payload, currentUser, refundIds),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  for (const refundId of refundIds) {
    await initiateApprovedMpesaRefund(refundId);
  }
  return cancellation;
}

export async function getPendingCancellation(tripId: string) {
  return prisma.cancellation.findUnique({
    where: { pendingTripId: tripId },
  });
}
