"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTripGpsLocation = createTripGpsLocation;
exports.listTripGpsLocations = listTripGpsLocations;
exports.getLastTripGpsLocation = getLastTripGpsLocation;
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const authorizationService_1 = require("./authorizationService");
async function createTripGpsLocation(tripId, payload, currentUser, ioEmit) {
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers may submit GPS location records", 403);
    }
    const driver = await (0, authorizationService_1.getDriverForCurrentUser)(currentUser);
    if (trip.driverId !== driver.id) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    const allowedStatuses = [client_1.TripStatus.TRIP_ACTIVE, client_1.TripStatus.IN_TRANSIT];
    if (!allowedStatuses.includes(trip.status)) {
        throw new AppError_1.AppError("GPS updates may only be submitted while a trip is active or in transit", 400);
    }
    if (typeof payload.latitude !== "number" || Number.isNaN(payload.latitude) || payload.latitude < -90 || payload.latitude > 90) {
        throw new AppError_1.AppError("latitude is required and must be a number between -90 and 90", 400);
    }
    if (typeof payload.longitude !== "number" || Number.isNaN(payload.longitude) || payload.longitude < -180 || payload.longitude > 180) {
        throw new AppError_1.AppError("longitude is required and must be a number between -180 and 180", 400);
    }
    if (payload.accuracy !== undefined && (typeof payload.accuracy !== "number" || Number.isNaN(payload.accuracy) || payload.accuracy < 0)) {
        throw new AppError_1.AppError("accuracy must be a non-negative number", 400);
    }
    const timestamp = payload.timestamp !== undefined ? new Date(payload.timestamp) : new Date();
    if (payload.timestamp !== undefined && Number.isNaN(timestamp.getTime())) {
        throw new AppError_1.AppError("timestamp must be a valid ISO date string", 400);
    }
    const gpsLocation = await db_1.prisma.gpsLocation.create({
        data: {
            tripId,
            driverId: driver.id,
            latitude: payload.latitude,
            longitude: payload.longitude,
            timestamp,
            accuracy: payload.accuracy,
        },
    });
    // Emit socket event to trip room
    if (ioEmit) {
        await ioEmit(`trip:${tripId}`, "driver:location", {
            latitude: payload.latitude,
            longitude: payload.longitude,
            timestamp: timestamp.toISOString(),
            accuracy: payload.accuracy,
            driverId: driver.id,
        });
    }
    return gpsLocation;
}
async function listTripGpsLocations(tripId, currentUser) {
    await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    return db_1.prisma.gpsLocation.findMany({
        where: { tripId },
        orderBy: { timestamp: "asc" },
    });
}
async function getLastTripGpsLocation(tripId, currentUser) {
    await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    return db_1.prisma.gpsLocation.findFirst({
        where: { tripId },
        orderBy: { timestamp: "desc" },
    });
}
