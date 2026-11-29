import { Prisma, DisputeStatus, PaymentStatus, RefundStatus, TripStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import { CurrentUser, verifyTripParticipation } from "./authorizationService";
import {
  releaseDriverFundsForAdminForceCompletionTx,
  releaseDriverFundsForTripStatus,
} from "./walletService";
import { toCents, type MoneyValue } from "../lib/money";

const COMPLETION_TRIP_INCLUDE: Prisma.TripInclude = {
  transportRequest: { include: { vehicleDetail: true } },
  customer: { select: { fullName: true } },
  driver: {
    select: {
      id: true,
      verified: true,
      verificationStatus: true,
      user: { select: { fullName: true } },
    },
  },
};

function toMinorUnits(value: MoneyValue) {
  return toCents(value);
}

function getTripForCompletionResponse(tx: PrismaTransactionClient, tripId: string) {
  return tx.trip.findUnique({
    where: { id: tripId },
    include: COMPLETION_TRIP_INCLUDE,
  });
}

function hideTripLicensePhotoFromNonDriver<T extends { tripLicensePhotoUrl: string | null }>(
  trip: T,
  currentUser: CurrentUser,
): T {
  return currentUser.role === UserRole.DRIVER
    ? trip
    : { ...trip, tripLicensePhotoUrl: null };
}

function getConfirmationField(role: UserRole) {
  if (role === UserRole.DRIVER) {
    return {
      confirmedAt: "driverCompletionConfirmedAt" as const,
      confirmedById: "driverCompletionConfirmedById" as const,
    };
  }
  return {
    confirmedAt: "customerCompletionConfirmedAt" as const,
    confirmedById: "customerCompletionConfirmedById" as const,
  };
}

async function assertCompletionRequirements(
  tx: PrismaTransactionClient,
  trip: { id: string; bookingAmount: MoneyValue },
) {
  const deliveryInspection = await tx.inspection.findUnique({
    where: { tripId_type: { tripId: trip.id, type: "DELIVERY" } },
  });
  if (!deliveryInspection) {
    throw new AppError("Completion requires a delivery inspection record", 400);
  }

  const dispute = await tx.dispute.findUnique({ where: { tripId: trip.id } });
  if (
    dispute &&
    (dispute.status === DisputeStatus.OPEN || dispute.status === DisputeStatus.UNDER_REVIEW)
  ) {
    throw new AppError("Completion is held while this trip has an active dispute", 409);
  }

  const pendingRefund = await tx.refund.findFirst({
    where: {
      tripId: trip.id,
      status: { in: [RefundStatus.PENDING, RefundStatus.COMPLETED, RefundStatus.TIMEOUT] },
    },
  });
  if (pendingRefund) {
    throw new AppError("Completion is held while a refund is pending, timed out, or completed", 409);
  }

  const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
  if (
    !payment ||
    payment.status !== PaymentStatus.CONFIRMED ||
    toMinorUnits(payment.amount) !== toMinorUnits(trip.bookingAmount)
  ) {
    throw new AppError("Completion requires a fully confirmed customer payment", 400);
  }

  const wallet = await tx.tripWallet.findUnique({ where: { tripId: trip.id } });
  if (!wallet || wallet.releaseAccountingVersion !== 2) {
    throw new AppError("This trip has legacy wallet accounting and requires reconciliation before completion", 409);
  }
  if (wallet.fuelAccountingStatus !== "RESTRICTED") {
    throw new AppError("Fuel allocation accounting requires reconciliation before completion", 409);
  }
}

export async function confirmTripCompletionTx(
  tx: PrismaTransactionClient,
  tripId: string,
  currentUser: CurrentUser,
) {
  if (
    currentUser.role !== UserRole.DRIVER &&
    currentUser.role !== UserRole.CUSTOMER &&
    currentUser.role !== UserRole.AUTHORIZED_REPRESENTATIVE
  ) {
    throw new AppError("Only the assigned driver or authorized customer may confirm completion", 403);
  }

  const trip = await verifyTripParticipation(tripId, currentUser, tx);
  const pendingCancellation = await tx.cancellation.findUnique({
    where: { pendingTripId: tripId },
    select: { id: true },
  });
  if (pendingCancellation) {
    throw new AppError("Trip is pending cancellation review", 409);
  }

  const confirmationField = getConfirmationField(currentUser.role);
  const alreadyConfirmedByCurrentUser = trip[confirmationField.confirmedById] === currentUser.userId;

  if (trip.status === TripStatus.COMPLETED) {
    if (alreadyConfirmedByCurrentUser) {
      const completedTrip = await getTripForCompletionResponse(tx, tripId);
      if (!completedTrip) throw new AppError("Trip not found", 404);
      return hideTripLicensePhotoFromNonDriver(completedTrip, currentUser);
    }
    throw new AppError("Trip completion has already been confirmed", 409);
  }

  if (trip.status !== TripStatus.DELIVERED) {
    throw new AppError("Completion can only be confirmed after delivery is confirmed", 400);
  }

  if (currentUser.role === UserRole.DRIVER && trip.customerCompletionConfirmedById === currentUser.userId) {
    throw new AppError("The customer confirmation must be made by a different authorized user", 403);
  }
  if (currentUser.role !== UserRole.DRIVER && trip.driverCompletionConfirmedById === currentUser.userId) {
    throw new AppError("The driver confirmation must be made by the assigned driver", 403);
  }

  await assertCompletionRequirements(tx, trip);

  if (!alreadyConfirmedByCurrentUser) {
    const update = await tx.trip.updateMany({
      where: {
        id: tripId,
        status: TripStatus.DELIVERED,
        [confirmationField.confirmedById]: null,
      },
      data: {
        [confirmationField.confirmedAt]: new Date(),
        [confirmationField.confirmedById]: currentUser.userId,
      },
    });
    if (update.count !== 1) {
      const latest = await tx.trip.findUnique({ where: { id: tripId } });
      if (latest?.[confirmationField.confirmedById] !== currentUser.userId) {
        throw new AppError("A completion confirmation was recorded concurrently; refresh and retry", 409);
      }
    }
  }

  const confirmedTrip = await getTripForCompletionResponse(tx, tripId);
  if (!confirmedTrip) {
    throw new AppError("Trip not found", 404);
  }

  if (!confirmedTrip.driverCompletionConfirmedById || !confirmedTrip.customerCompletionConfirmedById) {
    return hideTripLicensePhotoFromNonDriver(confirmedTrip, currentUser);
  }
  if (confirmedTrip.driverCompletionConfirmedById === confirmedTrip.customerCompletionConfirmedById) {
    throw new AppError("Driver and customer confirmations must come from different users", 409);
  }

  const completionUpdate = await tx.trip.updateMany({
    where: {
      id: tripId,
      status: TripStatus.DELIVERED,
      driverCompletionConfirmedById: { not: null },
      customerCompletionConfirmedById: { not: null },
    },
    data: { status: TripStatus.COMPLETED },
  });
  if (completionUpdate.count !== 1) {
    const latest = await tx.trip.findUnique({ where: { id: tripId } });
    if (latest?.status !== TripStatus.COMPLETED) {
      throw new AppError("Trip changed while applying completion confirmations; refresh and retry", 409);
    }
  }

  await tx.transportRequest.update({
    where: { id: confirmedTrip.transportRequestId },
    data: { status: TripStatus.COMPLETED },
  });

  const completedTrip = await getTripForCompletionResponse(tx, tripId);
  if (!completedTrip) {
    throw new AppError("Trip not found", 404);
  }

  await releaseDriverFundsForTripStatus(tx, completedTrip);
  return hideTripLicensePhotoFromNonDriver(completedTrip, currentUser);
}

export async function forceCompleteTripTx(
  tx: PrismaTransactionClient,
  tripId: string,
  currentUser: CurrentUser,
) {
  if (currentUser.role !== UserRole.ADMIN) {
    throw new AppError("Only admins may force-complete a trip", 403);
  }

  const trip = await tx.trip.findUnique({ where: { id: tripId } });
  if (!trip) {
    throw new AppError("Trip not found", 404);
  }
  if (trip.status !== TripStatus.DELIVERED) {
    throw new AppError("Force completion is only allowed for delivered trips", 409);
  }

  const pendingCancellation = await tx.cancellation.findUnique({
    where: { pendingTripId: tripId },
    select: { id: true },
  });
  if (pendingCancellation) {
    throw new AppError("Trip is pending cancellation review", 409);
  }

  await assertCompletionRequirements(tx, trip);

  const completionUpdate = await tx.trip.updateMany({
    where: { id: tripId, status: TripStatus.DELIVERED },
    data: { status: TripStatus.COMPLETED },
  });
  if (completionUpdate.count !== 1) {
    throw new AppError("Trip changed while applying force completion; refresh and retry", 409);
  }

  await tx.transportRequest.update({
    where: { id: trip.transportRequestId },
    data: { status: TripStatus.COMPLETED },
  });

  const completedTrip = await getTripForCompletionResponse(tx, tripId);
  if (!completedTrip) {
    throw new AppError("Trip not found after force completion", 404);
  }

  const driverRelease = await releaseDriverFundsForAdminForceCompletionTx(tx, completedTrip, currentUser);
  return { trip: completedTrip, driverRelease };
}

export async function confirmTripCompletion(tripId: string, currentUser: CurrentUser) {
  try {
    return await prisma.$transaction(
      (tx) => confirmTripCompletionTx(tx, tripId, currentUser),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "P2002" || error.code === "P2034")
    ) {
      throw new AppError("Completion confirmation changed concurrently; refresh and retry", 409);
    }
    throw error;
  }
}
