"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isActiveRepresentativeForCustomer = isActiveRepresentativeForCustomer;
exports.getDriverProfileForCurrentUser = getDriverProfileForCurrentUser;
exports.getDriverForCurrentUser = getDriverForCurrentUser;
exports.verifyTripParticipation = verifyTripParticipation;
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
async function isActiveRepresentativeForCustomer(customerId, representativeId, tx) {
    const client = tx ?? db_1.prisma;
    const link = await client.customerRepresentative.findFirst({
        where: {
            customerId,
            representativeId,
            status: "ACTIVE",
            revokedAt: null,
        },
    });
    return Boolean(link);
}
async function getDriverProfileForCurrentUser(currentUser, tx) {
    const client = tx ?? db_1.prisma;
    const driver = await client.driver.findUnique({ where: { userId: currentUser.userId } });
    if (!driver) {
        throw new AppError_1.AppError("Driver profile not found", 404);
    }
    return driver;
}
async function getDriverForCurrentUser(currentUser, tx) {
    const driver = await getDriverProfileForCurrentUser(currentUser, tx);
    if (!driver.verified || driver.verificationStatus !== "APPROVED") {
        throw new AppError_1.AppError("Driver is not authorized for trip actions", 403);
    }
    return driver;
}
async function verifyTripParticipation(tripId, currentUser, tx) {
    const client = tx ?? db_1.prisma;
    const trip = await client.trip.findUnique({
        where: { id: tripId },
        include: { transportRequest: true },
    });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    if (currentUser.role === client_1.UserRole.ADMIN) {
        return trip;
    }
    if (currentUser.role === client_1.UserRole.CUSTOMER) {
        if (trip.customerId !== currentUser.userId) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return trip;
    }
    if (currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const transportRequest = trip.transportRequest;
        const authorized = transportRequest.authorizedRepresentativeId === currentUser.userId ||
            (await isActiveRepresentativeForCustomer(transportRequest.customerId, currentUser.userId, tx));
        if (!authorized) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return trip;
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        const driver = await getDriverForCurrentUser(currentUser, tx);
        if (trip.driverId !== driver.id) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return trip;
    }
    throw new AppError_1.AppError("Unauthorized", 401);
}
