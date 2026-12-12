"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listTrips = listTrips;
exports.getTripById = getTripById;
exports.transitionTripStatus = transitionTripStatus;
exports.getAllowedTripTransitionActions = getAllowedTripTransitionActions;
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const authorizationService_1 = require("./authorizationService");
const cancellationService_1 = require("./cancellationService");
const walletService_1 = require("./walletService");
const completionService_1 = require("./completionService");
const emailService_1 = require("./emailService");
const TRIP_PRESENTATION_INCLUDE = {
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
const DRIVER_CONTACT_VISIBLE_STATUSES = new Set([
    client_1.TripStatus.BOOKED,
    client_1.TripStatus.PICKUP_PENDING,
    client_1.TripStatus.PICKUP_INSPECTION,
    client_1.TripStatus.TRIP_START_PENDING,
    client_1.TripStatus.TRIP_ACTIVE,
    client_1.TripStatus.IN_TRANSIT,
    client_1.TripStatus.DELIVERY_PENDING,
    client_1.TripStatus.DELIVERED,
    client_1.TripStatus.COMPLETED,
    client_1.TripStatus.DISPUTED,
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
};
const TRANSITION_ACTIONS = {
    beginPickup: {
        from: [client_1.TripStatus.BOOKED],
        to: client_1.TripStatus.PICKUP_PENDING,
        allowedRoles: [client_1.UserRole.DRIVER, client_1.UserRole.ADMIN],
    },
    completePickupInspection: {
        from: [client_1.TripStatus.PICKUP_PENDING],
        to: client_1.TripStatus.PICKUP_INSPECTION,
        allowedRoles: [client_1.UserRole.DRIVER, client_1.UserRole.ADMIN],
    },
    requestTripStart: {
        from: [client_1.TripStatus.PICKUP_INSPECTION],
        to: client_1.TripStatus.TRIP_START_PENDING,
        allowedRoles: [client_1.UserRole.DRIVER, client_1.UserRole.ADMIN],
    },
    activateTrip: {
        from: [client_1.TripStatus.TRIP_START_PENDING],
        to: client_1.TripStatus.TRIP_ACTIVE,
        allowedRoles: [client_1.UserRole.CUSTOMER, client_1.UserRole.AUTHORIZED_REPRESENTATIVE, client_1.UserRole.ADMIN],
    },
    beginTransit: {
        from: [client_1.TripStatus.TRIP_ACTIVE],
        to: client_1.TripStatus.IN_TRANSIT,
        allowedRoles: [client_1.UserRole.DRIVER, client_1.UserRole.ADMIN],
    },
    markDeliveryPending: {
        from: [client_1.TripStatus.IN_TRANSIT],
        to: client_1.TripStatus.DELIVERY_PENDING,
        allowedRoles: [client_1.UserRole.DRIVER, client_1.UserRole.ADMIN],
    },
    confirmDelivery: {
        from: [client_1.TripStatus.DELIVERY_PENDING],
        to: client_1.TripStatus.DELIVERED,
        allowedRoles: [client_1.UserRole.CUSTOMER, client_1.UserRole.AUTHORIZED_REPRESENTATIVE, client_1.UserRole.ADMIN],
    },
    completeTrip: {
        from: [client_1.TripStatus.DELIVERED],
        to: client_1.TripStatus.COMPLETED,
        allowedRoles: [client_1.UserRole.CUSTOMER, client_1.UserRole.AUTHORIZED_REPRESENTATIVE],
    },
    cancelTrip: {
        from: [
            client_1.TripStatus.PAYMENT_PENDING,
            client_1.TripStatus.BOOKED,
            client_1.TripStatus.PICKUP_PENDING,
            client_1.TripStatus.PICKUP_INSPECTION,
            client_1.TripStatus.TRIP_START_PENDING,
            client_1.TripStatus.TRIP_ACTIVE,
            client_1.TripStatus.IN_TRANSIT,
            client_1.TripStatus.DELIVERY_PENDING,
        ],
        to: client_1.TripStatus.CANCELLED,
        allowedRoles: [client_1.UserRole.CUSTOMER, client_1.UserRole.AUTHORIZED_REPRESENTATIVE, client_1.UserRole.DRIVER, client_1.UserRole.ADMIN],
    },
    disputeTrip: {
        from: [
            client_1.TripStatus.BOOKED,
            client_1.TripStatus.PICKUP_PENDING,
            client_1.TripStatus.PICKUP_INSPECTION,
            client_1.TripStatus.TRIP_START_PENDING,
            client_1.TripStatus.TRIP_ACTIVE,
            client_1.TripStatus.IN_TRANSIT,
            client_1.TripStatus.DELIVERY_PENDING,
            client_1.TripStatus.DELIVERED,
            client_1.TripStatus.COMPLETED,
        ],
        to: client_1.TripStatus.DISPUTED,
        allowedRoles: [client_1.UserRole.CUSTOMER, client_1.UserRole.AUTHORIZED_REPRESENTATIVE, client_1.UserRole.ADMIN],
    },
};
function isConcurrentDatabaseWrite(error) {
    return (typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error.code === "P2002" || error.code === "P2034"));
}
function withoutTripLicensePhoto(trip) {
    return { ...trip, tripLicensePhotoUrl: null };
}
async function listTrips(currentUser) {
    if (currentUser.role === client_1.UserRole.ADMIN) {
        const trips = await db_1.prisma.trip.findMany({ include: TRIP_PRESENTATION_INCLUDE });
        return trips.map(withoutTripLicensePhoto);
    }
    if (currentUser.role === client_1.UserRole.CUSTOMER) {
        const trips = await db_1.prisma.trip.findMany({
            where: { customerId: currentUser.userId },
            include: TRIP_PRESENTATION_INCLUDE,
        });
        return trips.map(withoutTripLicensePhoto);
    }
    if (currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const links = await db_1.prisma.customerRepresentative.findMany({
            where: { representativeId: currentUser.userId, status: "ACTIVE", revokedAt: null },
            select: { customerId: true },
        });
        const customerIds = links.map((link) => link.customerId);
        if (customerIds.length === 0) {
            return [];
        }
        const trips = await db_1.prisma.trip.findMany({
            where: { customerId: { in: customerIds } },
            include: TRIP_PRESENTATION_INCLUDE,
        });
        return trips.map(withoutTripLicensePhoto);
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        const driver = await (0, authorizationService_1.getDriverForCurrentUser)(currentUser);
        const trips = await db_1.prisma.trip.findMany({
            where: { driverId: driver.id },
            include: TRIP_PRESENTATION_INCLUDE,
        });
        return trips.map(withoutTripLicensePhoto);
    }
    throw new AppError_1.AppError("Unauthorized", 401);
}
async function getTripById(tripId, currentUser) {
    await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    const trip = await db_1.prisma.trip.findUnique({
        where: { id: tripId },
        include: TRIP_DETAIL_INCLUDE,
    });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    const { payment, driver, tripLicensePhotoUrl, ...tripDetails } = trip;
    const completedTrips = currentUser.role === client_1.UserRole.DRIVER
        ? await db_1.prisma.trip.count({
            where: { driverId: trip.driverId, status: client_1.TripStatus.COMPLETED },
        })
        : 3;
    const canViewDriverPhone = (currentUser.role === client_1.UserRole.CUSTOMER
        || currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE)
        && payment?.status === client_1.PaymentStatus.CONFIRMED
        && DRIVER_CONTACT_VISIBLE_STATUSES.has(trip.status);
    return {
        ...tripDetails,
        ...(currentUser.role === client_1.UserRole.DRIVER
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
async function transitionTripStatus(tripId, action, currentUser, payload, tx) {
    if (!Object.prototype.hasOwnProperty.call(TRANSITION_ACTIONS, action)) {
        throw new AppError_1.AppError("Invalid trip transition action", 400);
    }
    const transition = TRANSITION_ACTIONS[action];
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser, tx);
    if (!transition.allowedRoles.includes(currentUser.role)) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    if (!transition.from.includes(trip.status)) {
        throw new AppError_1.AppError(`Trip must be in one of the following statuses to perform this action: ${transition.from.join(", ")}`, 400);
    }
    if (action === "cancelTrip") {
        if (tx) {
            await (0, cancellationService_1.cancelTrip)(tripId, payload ?? {}, currentUser, tx);
            const unchangedTrip = await tx.trip.findUnique({ where: { id: tripId } });
            if (!unchangedTrip)
                throw new AppError_1.AppError("Trip not found", 404);
            return unchangedTrip;
        }
        try {
            return await db_1.prisma.$transaction(async (transaction) => {
                await (0, cancellationService_1.cancelTrip)(tripId, payload ?? {}, currentUser, transaction);
                const unchangedTrip = await transaction.trip.findUnique({ where: { id: tripId } });
                if (!unchangedTrip)
                    throw new AppError_1.AppError("Trip not found", 404);
                return unchangedTrip;
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            if (isConcurrentDatabaseWrite(error)) {
                throw new AppError_1.AppError("A cancellation request or trip update changed concurrently; retry", 409);
            }
            throw error;
        }
    }
    const executeTransition = async (executor) => {
        const pendingCancellation = await executor.cancellation.findUnique({
            where: { pendingTripId: tripId },
            select: { id: true },
        });
        if (pendingCancellation) {
            throw new AppError_1.AppError("Trip is pending cancellation review", 409);
        }
        if (action === "completeTrip") {
            return (0, completionService_1.confirmTripCompletionTx)(executor, tripId, currentUser);
        }
        if (action === "completePickupInspection") {
            const existingPickupInspection = await executor.inspection.findUnique({
                where: {
                    tripId_type: {
                        tripId,
                        type: client_1.InspectionType.PICKUP,
                    },
                },
            });
            if (!existingPickupInspection) {
                throw new AppError_1.AppError("Pickup inspection must be completed before requesting trip start.", 400);
            }
        }
        if (action === "requestTripStart") {
            const existingPickupInspection = await executor.inspection.findUnique({
                where: {
                    tripId_type: {
                        tripId,
                        type: client_1.InspectionType.PICKUP,
                    },
                },
            });
            if (!existingPickupInspection) {
                throw new AppError_1.AppError("Pickup inspection must be completed before requesting trip start.", 400);
            }
        }
        if (action === "confirmDelivery") {
            const existingDeliveryInspection = await executor.inspection.findUnique({
                where: {
                    tripId_type: {
                        tripId,
                        type: client_1.InspectionType.DELIVERY,
                    },
                },
            });
            if (!existingDeliveryInspection) {
                throw new AppError_1.AppError("Delivery confirmation requires a delivery inspection record", 400);
            }
            const completedTrips = await executor.trip.count({
                where: {
                    driverId: trip.driverId,
                    status: client_1.TripStatus.COMPLETED,
                },
            });
            if (completedTrips < 3 && !trip.tripLicensePhotoUrl?.trim()) {
                throw new AppError_1.AppError("Upload a current photo of your driver's license before delivery can be confirmed", 400);
            }
        }
        const tripUpdate = await executor.trip.updateMany({
            where: { id: tripId, status: trip.status },
            data: { status: transition.to },
        });
        if (tripUpdate.count !== 1) {
            throw new AppError_1.AppError("Trip status changed while applying this transition; retry the request", 409);
        }
        const updated = await executor.trip.findUnique({
            where: { id: tripId },
            include: TRIP_PRESENTATION_INCLUDE,
        });
        if (!updated) {
            throw new AppError_1.AppError("Trip not found", 404);
        }
        await executor.transportRequest.update({
            where: { id: trip.transportRequestId },
            data: { status: transition.to },
        });
        if (transition.to === client_1.TripStatus.TRIP_ACTIVE) {
            await (0, walletService_1.releaseDriverFundsForTripStatus)(executor, {
                id: updated.id,
                driverId: updated.driverId,
                status: updated.status,
                driverFee: updated.driverFee,
                bookingAmount: updated.bookingAmount,
                driverAmountReleased: updated.driverAmountReleased,
                driverAmountRemaining: updated.driverAmountRemaining,
            });
        }
        return currentUser.role === client_1.UserRole.DRIVER ? updated : withoutTripLicensePhoto(updated);
    };
    if (tx) {
        try {
            return await executeTransition(tx);
        }
        catch (error) {
            if (isConcurrentDatabaseWrite(error)) {
                throw new AppError_1.AppError("Trip or wallet state changed concurrently; retry the transition", 409);
            }
            throw error;
        }
    }
    let updatedTrip;
    try {
        updatedTrip = await db_1.prisma.$transaction(async (transaction) => executeTransition(transaction), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    }
    catch (error) {
        if (isConcurrentDatabaseWrite(error)) {
            throw new AppError_1.AppError("Trip or wallet state changed concurrently; retry the transition", 409);
        }
        throw error;
    }
    if ((transition.to === client_1.TripStatus.IN_TRANSIT || transition.to === client_1.TripStatus.DELIVERED) &&
        trip.customerId) {
        try {
            const customer = await db_1.prisma.user.findUnique({
                where: { id: trip.customerId },
                select: { email: true },
            });
            if (customer?.email) {
                await (0, emailService_1.sendTripStatusEmail)(customer.email, tripId, transition.to);
            }
        }
        catch (error) {
            console.error("[Trip] Failed to notify customer of trip status:", error instanceof Error ? error.message : "unknown error");
        }
    }
    return updatedTrip;
}
function getAllowedTripTransitionActions() {
    return Object.keys(TRANSITION_ACTIONS);
}
