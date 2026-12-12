"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.confirmTripCompletionTx = confirmTripCompletionTx;
exports.forceCompleteTripTx = forceCompleteTripTx;
exports.confirmTripCompletion = confirmTripCompletion;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const authorizationService_1 = require("./authorizationService");
const walletService_1 = require("./walletService");
const money_1 = require("../lib/money");
const COMPLETION_TRIP_INCLUDE = {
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
function toMinorUnits(value) {
    return (0, money_1.toCents)(value);
}
function getTripForCompletionResponse(tx, tripId) {
    return tx.trip.findUnique({
        where: { id: tripId },
        include: COMPLETION_TRIP_INCLUDE,
    });
}
function hideTripLicensePhotoFromNonDriver(trip, currentUser) {
    return currentUser.role === client_1.UserRole.DRIVER
        ? trip
        : { ...trip, tripLicensePhotoUrl: null };
}
function getConfirmationField(role) {
    if (role === client_1.UserRole.DRIVER) {
        return {
            confirmedAt: "driverCompletionConfirmedAt",
            confirmedById: "driverCompletionConfirmedById",
        };
    }
    return {
        confirmedAt: "customerCompletionConfirmedAt",
        confirmedById: "customerCompletionConfirmedById",
    };
}
async function assertCompletionRequirements(tx, trip) {
    const deliveryInspection = await tx.inspection.findUnique({
        where: { tripId_type: { tripId: trip.id, type: "DELIVERY" } },
    });
    if (!deliveryInspection) {
        throw new AppError_1.AppError("Completion requires a delivery inspection record", 400);
    }
    const dispute = await tx.dispute.findUnique({ where: { tripId: trip.id } });
    if (dispute &&
        (dispute.status === client_1.DisputeStatus.OPEN || dispute.status === client_1.DisputeStatus.UNDER_REVIEW)) {
        throw new AppError_1.AppError("Completion is held while this trip has an active dispute", 409);
    }
    const pendingRefund = await tx.refund.findFirst({
        where: {
            tripId: trip.id,
            status: { in: [client_1.RefundStatus.PENDING, client_1.RefundStatus.COMPLETED, client_1.RefundStatus.TIMEOUT] },
        },
    });
    if (pendingRefund) {
        throw new AppError_1.AppError("Completion is held while a refund is pending, timed out, or completed", 409);
    }
    const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
    if (!payment ||
        payment.status !== client_1.PaymentStatus.CONFIRMED ||
        toMinorUnits(payment.amount) !== toMinorUnits(trip.bookingAmount)) {
        throw new AppError_1.AppError("Completion requires a fully confirmed customer payment", 400);
    }
    const wallet = await tx.tripWallet.findUnique({ where: { tripId: trip.id } });
    if (!wallet || wallet.releaseAccountingVersion !== 2) {
        throw new AppError_1.AppError("This trip has legacy wallet accounting and requires reconciliation before completion", 409);
    }
    if (wallet.fuelAccountingStatus !== "RESTRICTED") {
        throw new AppError_1.AppError("Fuel allocation accounting requires reconciliation before completion", 409);
    }
}
async function confirmTripCompletionTx(tx, tripId, currentUser) {
    if (currentUser.role !== client_1.UserRole.DRIVER &&
        currentUser.role !== client_1.UserRole.CUSTOMER &&
        currentUser.role !== client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        throw new AppError_1.AppError("Only the assigned driver or authorized customer may confirm completion", 403);
    }
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser, tx);
    const pendingCancellation = await tx.cancellation.findUnique({
        where: { pendingTripId: tripId },
        select: { id: true },
    });
    if (pendingCancellation) {
        throw new AppError_1.AppError("Trip is pending cancellation review", 409);
    }
    const confirmationField = getConfirmationField(currentUser.role);
    const alreadyConfirmedByCurrentUser = trip[confirmationField.confirmedById] === currentUser.userId;
    if (trip.status === client_1.TripStatus.COMPLETED) {
        if (alreadyConfirmedByCurrentUser) {
            const completedTrip = await getTripForCompletionResponse(tx, tripId);
            if (!completedTrip)
                throw new AppError_1.AppError("Trip not found", 404);
            return hideTripLicensePhotoFromNonDriver(completedTrip, currentUser);
        }
        throw new AppError_1.AppError("Trip completion has already been confirmed", 409);
    }
    if (trip.status !== client_1.TripStatus.DELIVERED) {
        throw new AppError_1.AppError("Completion can only be confirmed after delivery is confirmed", 400);
    }
    if (currentUser.role === client_1.UserRole.DRIVER && trip.customerCompletionConfirmedById === currentUser.userId) {
        throw new AppError_1.AppError("The customer confirmation must be made by a different authorized user", 403);
    }
    if (currentUser.role !== client_1.UserRole.DRIVER && trip.driverCompletionConfirmedById === currentUser.userId) {
        throw new AppError_1.AppError("The driver confirmation must be made by the assigned driver", 403);
    }
    await assertCompletionRequirements(tx, trip);
    if (!alreadyConfirmedByCurrentUser) {
        const update = await tx.trip.updateMany({
            where: {
                id: tripId,
                status: client_1.TripStatus.DELIVERED,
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
                throw new AppError_1.AppError("A completion confirmation was recorded concurrently; refresh and retry", 409);
            }
        }
    }
    const confirmedTrip = await getTripForCompletionResponse(tx, tripId);
    if (!confirmedTrip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    if (!confirmedTrip.driverCompletionConfirmedById || !confirmedTrip.customerCompletionConfirmedById) {
        return hideTripLicensePhotoFromNonDriver(confirmedTrip, currentUser);
    }
    if (confirmedTrip.driverCompletionConfirmedById === confirmedTrip.customerCompletionConfirmedById) {
        throw new AppError_1.AppError("Driver and customer confirmations must come from different users", 409);
    }
    const completionUpdate = await tx.trip.updateMany({
        where: {
            id: tripId,
            status: client_1.TripStatus.DELIVERED,
            driverCompletionConfirmedById: { not: null },
            customerCompletionConfirmedById: { not: null },
        },
        data: { status: client_1.TripStatus.COMPLETED },
    });
    if (completionUpdate.count !== 1) {
        const latest = await tx.trip.findUnique({ where: { id: tripId } });
        if (latest?.status !== client_1.TripStatus.COMPLETED) {
            throw new AppError_1.AppError("Trip changed while applying completion confirmations; refresh and retry", 409);
        }
    }
    await tx.transportRequest.update({
        where: { id: confirmedTrip.transportRequestId },
        data: { status: client_1.TripStatus.COMPLETED },
    });
    const completedTrip = await getTripForCompletionResponse(tx, tripId);
    if (!completedTrip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    await (0, walletService_1.releaseDriverFundsForTripStatus)(tx, completedTrip);
    return hideTripLicensePhotoFromNonDriver(completedTrip, currentUser);
}
async function forceCompleteTripTx(tx, tripId, currentUser) {
    if (currentUser.role !== client_1.UserRole.ADMIN) {
        throw new AppError_1.AppError("Only admins may force-complete a trip", 403);
    }
    const trip = await tx.trip.findUnique({ where: { id: tripId } });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    if (trip.status !== client_1.TripStatus.DELIVERED) {
        throw new AppError_1.AppError("Force completion is only allowed for delivered trips", 409);
    }
    const pendingCancellation = await tx.cancellation.findUnique({
        where: { pendingTripId: tripId },
        select: { id: true },
    });
    if (pendingCancellation) {
        throw new AppError_1.AppError("Trip is pending cancellation review", 409);
    }
    await assertCompletionRequirements(tx, trip);
    const completionUpdate = await tx.trip.updateMany({
        where: { id: tripId, status: client_1.TripStatus.DELIVERED },
        data: { status: client_1.TripStatus.COMPLETED },
    });
    if (completionUpdate.count !== 1) {
        throw new AppError_1.AppError("Trip changed while applying force completion; refresh and retry", 409);
    }
    await tx.transportRequest.update({
        where: { id: trip.transportRequestId },
        data: { status: client_1.TripStatus.COMPLETED },
    });
    const completedTrip = await getTripForCompletionResponse(tx, tripId);
    if (!completedTrip) {
        throw new AppError_1.AppError("Trip not found after force completion", 404);
    }
    const driverRelease = await (0, walletService_1.releaseDriverFundsForAdminForceCompletionTx)(tx, completedTrip, currentUser);
    return { trip: completedTrip, driverRelease };
}
async function confirmTripCompletion(tripId, currentUser) {
    try {
        return await db_1.prisma.$transaction((tx) => confirmTripCompletionTx(tx, tripId, currentUser), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    }
    catch (error) {
        if (typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error.code === "P2002" || error.code === "P2034")) {
            throw new AppError_1.AppError("Completion confirmation changed concurrently; refresh and retry", 409);
        }
        throw error;
    }
}
