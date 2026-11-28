import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import { InspectionType, PaymentStatus, Prisma, TripStatus, UserRole } from "@prisma/client";
import { CurrentUser, getDriverForCurrentUser, verifyTripParticipation } from "./authorizationService";
import { cancelTrip as cancelTripRequest } from "./cancellationService";
import { releaseDriverFundsForTripStatus } from "./walletService";
import { confirmTripCompletionTx } from "./completionService";
import { sendTripStatusEmail } from "./emailService";

const TRIP_PRESENTATION_INCLUDE: Prisma.TripInclude = {
  transportRequest: { include: { vehicleDetail: true } },
  customer: { select: { fullName: true } },
  dispute: true,
  driver: {
    select: {
      id: true,
      verified: true,
      verificationStatus: true,
      user: { select: { fullName: true } },
    },
  },
};

const DRIVER_CONTACT_VISIBLE_STATUSES = new Set<TripStatus>([
  TripStatus.BOOKED,
  TripStatus.PICKUP_PENDING,
  TripStatus.PICKUP_INSPECTION,
  TripStatus.TRIP_START_PENDING,
  TripStatus.TRIP_ACTIVE,
  TripStatus.IN_TRANSIT,
  TripStatus.DELIVERY_PENDING,
  TripStatus.DELIVERED,
  TripStatus.COMPLETED,
  TripStatus.DISPUTED,
]);

const TRIP_DETAIL_INCLUDE = {
  transportRequest: { include: { vehicleDetail: true } },
  customer: { select: { fullName: true } },
  dispute: true,
  driver: {
    select: {
      id: true,
      verified: true,
      verificationStatus: true,
      user: { select: { fullName: true, phoneNumber: true } },
    },
  },
  payment: { select: { status: true } },
} satisfies Prisma.TripInclude;

type TripTransitionDefinition = {
  from: TripStatus[];
  to: TripStatus;
  allowedRoles: UserRole[];
};

const TRANSITION_ACTIONS: Record<
  "beginPickup" | "completePickupInspection" | "requestTripStart" | "activateTrip" | "beginTransit" | "markDeliveryPending" | "confirmDelivery" | "completeTrip" | "cancelTrip" | "disputeTrip",
  TripTransitionDefinition
> = {
  beginPickup: {
    from: [TripStatus.BOOKED],
    to: TripStatus.PICKUP_PENDING,
    allowedRoles: [UserRole.DRIVER, UserRole.ADMIN],
  },
  completePickupInspection: {
    from: [TripStatus.PICKUP_PENDING],
    to: TripStatus.PICKUP_INSPECTION,
    allowedRoles: [UserRole.DRIVER, UserRole.ADMIN],
  },
  requestTripStart: {
    from: [TripStatus.PICKUP_INSPECTION],
    to: TripStatus.TRIP_START_PENDING,
    allowedRoles: [UserRole.DRIVER, UserRole.ADMIN],
  },
  activateTrip: {
    from: [TripStatus.TRIP_START_PENDING],
    to: TripStatus.TRIP_ACTIVE,
    allowedRoles: [UserRole.CUSTOMER, UserRole.AUTHORIZED_REPRESENTATIVE, UserRole.ADMIN],
  },
  beginTransit: {
    from: [TripStatus.TRIP_ACTIVE],
    to: TripStatus.IN_TRANSIT,
    allowedRoles: [UserRole.DRIVER, UserRole.ADMIN],
  },
  markDeliveryPending: {
    from: [TripStatus.IN_TRANSIT],
    to: TripStatus.DELIVERY_PENDING,
    allowedRoles: [UserRole.DRIVER, UserRole.ADMIN],
  },
  confirmDelivery: {
    from: [TripStatus.DELIVERY_PENDING],
    to: TripStatus.DELIVERED,
    allowedRoles: [UserRole.CUSTOMER, UserRole.AUTHORIZED_REPRESENTATIVE, UserRole.ADMIN],
  },
  completeTrip: {
    from: [TripStatus.DELIVERED],
    to: TripStatus.COMPLETED,
    allowedRoles: [UserRole.CUSTOMER, UserRole.AUTHORIZED_REPRESENTATIVE],
  },
  cancelTrip: {
    from: [
      TripStatus.PAYMENT_PENDING,
      TripStatus.BOOKED,
      TripStatus.PICKUP_PENDING,
      TripStatus.PICKUP_INSPECTION,
      TripStatus.TRIP_START_PENDING,
      TripStatus.TRIP_ACTIVE,
      TripStatus.IN_TRANSIT,
      TripStatus.DELIVERY_PENDING,
    ],
    to: TripStatus.CANCELLED,
    allowedRoles: [UserRole.CUSTOMER, UserRole.AUTHORIZED_REPRESENTATIVE, UserRole.DRIVER, UserRole.ADMIN],
  },
  disputeTrip: {
    from: [
      TripStatus.BOOKED,
      TripStatus.PICKUP_PENDING,
      TripStatus.PICKUP_INSPECTION,
      TripStatus.TRIP_START_PENDING,
      TripStatus.TRIP_ACTIVE,
      TripStatus.IN_TRANSIT,
      TripStatus.DELIVERY_PENDING,
      TripStatus.DELIVERED,
      TripStatus.COMPLETED,
    ],
    to: TripStatus.DISPUTED,
    allowedRoles: [UserRole.CUSTOMER, UserRole.AUTHORIZED_REPRESENTATIVE, UserRole.ADMIN],
  },
};

export type TripTransitionAction = keyof typeof TRANSITION_ACTIONS;

function isConcurrentDatabaseWrite(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "P2002" || error.code === "P2034")
  );
}

function withoutTripLicensePhoto<T extends { tripLicensePhotoUrl: string | null }>(trip: T): T {
  return { ...trip, tripLicensePhotoUrl: null };
}

export async function listTrips(currentUser: CurrentUser) {
  if (currentUser.role === UserRole.ADMIN) {
    const trips = await prisma.trip.findMany({ include: TRIP_PRESENTATION_INCLUDE });
    return trips.map(withoutTripLicensePhoto);
  }

  if (currentUser.role === UserRole.CUSTOMER) {
    const trips = await prisma.trip.findMany({
      where: { customerId: currentUser.userId },
      include: TRIP_PRESENTATION_INCLUDE,
    });
    return trips.map(withoutTripLicensePhoto);
  }

  if (currentUser.role === UserRole.AUTHORIZED_REPRESENTATIVE) {
    const links = await prisma.customerRepresentative.findMany({
      where: { representativeId: currentUser.userId, status: "ACTIVE", revokedAt: null },
      select: { customerId: true },
    });
    const customerIds = links.map((link) => link.customerId);
    if (customerIds.length === 0) {
      return [];
    }
    const trips = await prisma.trip.findMany({
      where: { customerId: { in: customerIds } },
      include: TRIP_PRESENTATION_INCLUDE,
    });
    return trips.map(withoutTripLicensePhoto);
  }

  if (currentUser.role === UserRole.DRIVER) {
    const driver = await getDriverForCurrentUser(currentUser);
    const trips = await prisma.trip.findMany({
      where: { driverId: driver.id },
      include: TRIP_PRESENTATION_INCLUDE,
    });
    return trips.map(withoutTripLicensePhoto);
  }

  throw new AppError("Unauthorized", 401);
}

export async function getTripById(tripId: string, currentUser: CurrentUser) {
  await verifyTripParticipation(tripId, currentUser);
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: TRIP_DETAIL_INCLUDE,
  });
  if (!trip) {
    throw new AppError("Trip not found", 404);
  }

  const { payment, driver, tripLicensePhotoUrl, ...tripDetails } = trip;
  const completedTrips = currentUser.role === UserRole.DRIVER
    ? await prisma.trip.count({
      where: { driverId: trip.driverId, status: TripStatus.COMPLETED },
    })
    : 3;
  const canViewDriverPhone = (
    currentUser.role === UserRole.CUSTOMER
    || currentUser.role === UserRole.AUTHORIZED_REPRESENTATIVE
  )
    && payment?.status === PaymentStatus.CONFIRMED
    && DRIVER_CONTACT_VISIBLE_STATUSES.has(trip.status);

  return {
    ...tripDetails,
    ...(currentUser.role === UserRole.DRIVER
      ? {
        tripLicensePhotoUrl,
        requiresTripLicensePhoto: completedTrips < 3,
      }
      : {}),
    driver: {
      id: driver.id,
      verified: driver.verified,
      verificationStatus: driver.verificationStatus,
      user: {
        fullName: driver.user.fullName,
        phoneNumber: canViewDriverPhone ? driver.user.phoneNumber : null,
      },
    },
  };
}

export async function transitionTripStatus(
  tripId: string,
  action: string,
  currentUser: CurrentUser,
  payload?: any,
  tx?: PrismaTransactionClient,
) {
  if (!Object.prototype.hasOwnProperty.call(TRANSITION_ACTIONS, action)) {
    throw new AppError("Invalid trip transition action", 400);
  }

  const transition = TRANSITION_ACTIONS[action as TripTransitionAction];
  const trip = await verifyTripParticipation(tripId, currentUser, tx);

  if (!transition.allowedRoles.includes(currentUser.role as UserRole)) {
    throw new AppError("Forbidden", 403);
  }

  if (!transition.from.includes(trip.status as TripStatus)) {
    throw new AppError(
      `Trip must be in one of the following statuses to perform this action: ${transition.from.join(", ")}`,
      400,
    );
  }

  if (action === "cancelTrip") {
    if (tx) {
      await cancelTripRequest(tripId, payload ?? {}, currentUser, tx);
      const unchangedTrip = await tx.trip.findUnique({ where: { id: tripId } });
      if (!unchangedTrip) throw new AppError("Trip not found", 404);
      return unchangedTrip;
    }

    try {
      return await prisma.$transaction(async (transaction) => {
        await cancelTripRequest(tripId, payload ?? {}, currentUser, transaction);
        const unchangedTrip = await transaction.trip.findUnique({ where: { id: tripId } });
        if (!unchangedTrip) throw new AppError("Trip not found", 404);
        return unchangedTrip;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (isConcurrentDatabaseWrite(error)) {
        throw new AppError("A cancellation request or trip update changed concurrently; retry", 409);
      }
      throw error;
    }
  }

  const executeTransition = async (executor: PrismaTransactionClient) => {
    const pendingCancellation = await executor.cancellation.findUnique({
      where: { pendingTripId: tripId },
      select: { id: true },
    });
    if (pendingCancellation) {
      throw new AppError("Trip is pending cancellation review", 409);
    }

    if (action === "completeTrip") {
      return confirmTripCompletionTx(executor, tripId, currentUser);
    }

    if (action === "completePickupInspection") {
      const existingPickupInspection = await executor.inspection.findUnique({
        where: {
          tripId_type: {
            tripId,
            type: InspectionType.PICKUP,
          },
        },
      });

      if (!existingPickupInspection) {
        throw new AppError("Pickup inspection must be completed before requesting trip start.", 400);
      }
    }

    if (action === "requestTripStart") {
      const existingPickupInspection = await executor.inspection.findUnique({
        where: {
          tripId_type: {
            tripId,
            type: InspectionType.PICKUP,
          },
        },
      });

      if (!existingPickupInspection) {
        throw new AppError("Pickup inspection must be completed before requesting trip start.", 400);
      }
    }

    if (action === "confirmDelivery") {
      const existingDeliveryInspection = await executor.inspection.findUnique({
        where: {
          tripId_type: {
            tripId,
            type: InspectionType.DELIVERY,
          },
        },
      });

      if (!existingDeliveryInspection) {
        throw new AppError("Delivery confirmation requires a delivery inspection record", 400);
      }

      const completedTrips = await executor.trip.count({
        where: {
          driverId: trip.driverId,
          status: TripStatus.COMPLETED,
        },
      });

      if (completedTrips < 3 && !trip.tripLicensePhotoUrl?.trim()) {
        throw new AppError(
          "Upload a current photo of your driver's license before delivery can be confirmed",
          400,
        );
      }
    }

    const tripUpdate = await executor.trip.updateMany({
      where: { id: tripId, status: trip.status },
      data: { status: transition.to },
    });
    if (tripUpdate.count !== 1) {
      throw new AppError("Trip status changed while applying this transition; retry the request", 409);
    }

    const updated = await executor.trip.findUnique({
      where: { id: tripId },
      include: TRIP_PRESENTATION_INCLUDE,
    });
    if (!updated) {
      throw new AppError("Trip not found", 404);
    }

    await executor.transportRequest.update({
      where: { id: trip.transportRequestId },
      data: { status: transition.to },
    });

    if (transition.to === TripStatus.TRIP_ACTIVE) {
      await releaseDriverFundsForTripStatus(executor, {
        id: updated.id,
        driverId: updated.driverId,
        status: updated.status,
        driverFee: updated.driverFee,
        bookingAmount: updated.bookingAmount,
        driverAmountReleased: updated.driverAmountReleased,
        driverAmountRemaining: updated.driverAmountRemaining,
      });
    }

    return currentUser.role === UserRole.DRIVER ? updated : withoutTripLicensePhoto(updated);
  };

  if (tx) {
    try {
      return await executeTransition(tx);
    } catch (error) {
      if (isConcurrentDatabaseWrite(error)) {
        throw new AppError("Trip or wallet state changed concurrently; retry the transition", 409);
      }
      throw error;
    }
  }

  let updatedTrip: Awaited<ReturnType<typeof executeTransition>>;
  try {
    updatedTrip = await prisma.$transaction(
      async (transaction) => executeTransition(transaction),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (isConcurrentDatabaseWrite(error)) {
      throw new AppError("Trip or wallet state changed concurrently; retry the transition", 409);
    }
    throw error;
  }

  if (
    (transition.to === TripStatus.IN_TRANSIT || transition.to === TripStatus.DELIVERED) &&
    trip.customerId
  ) {
    try {
      const customer = await prisma.user.findUnique({
        where: { id: trip.customerId },
        select: { email: true },
      });
      if (customer?.email) {
        await sendTripStatusEmail(customer.email, tripId, transition.to);
      }
    } catch (error) {
      console.error(
        "[Trip] Failed to notify customer of trip status:",
        error instanceof Error ? error.message : "unknown error",
      );
    }
  }

  return updatedTrip;
}

export function getAllowedTripTransitionActions() {
  return Object.keys(TRANSITION_ACTIONS) as TripTransitionAction[];
}
