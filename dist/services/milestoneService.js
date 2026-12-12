"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTripMilestone = createTripMilestone;
exports.listTripMilestones = listTripMilestones;
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const authorizationService_1 = require("./authorizationService");
async function createTripMilestone(tripId, payload, currentUser, ioEmit) {
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers may record trip milestones", 403);
    }
    const driver = await (0, authorizationService_1.getDriverForCurrentUser)(currentUser);
    if (trip.driverId !== driver.id) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    const disallowedStatuses = [client_1.TripStatus.CANCELLED, client_1.TripStatus.DISPUTED, client_1.TripStatus.COMPLETED];
    if (disallowedStatuses.includes(trip.status)) {
        throw new AppError_1.AppError("Cannot record milestones for a trip in its current status", 400);
    }
    const allowedMilestoneTypes = new Set(Object.values(client_1.MilestoneType));
    if (!allowedMilestoneTypes.has(payload.type)) {
        throw new AppError_1.AppError("type is required and must be a supported milestone type", 400);
    }
    if (payload.eventTime !== undefined) {
        const parsedEventTime = new Date(payload.eventTime);
        if (Number.isNaN(parsedEventTime.getTime())) {
            throw new AppError_1.AppError("eventTime must be a valid ISO date string", 400);
        }
    }
    if (payload.latitude !== undefined && (typeof payload.latitude !== "number" || Number.isNaN(payload.latitude) || payload.latitude < -90 || payload.latitude > 90)) {
        throw new AppError_1.AppError("latitude must be a number between -90 and 90", 400);
    }
    if (payload.longitude !== undefined && (typeof payload.longitude !== "number" || Number.isNaN(payload.longitude) || payload.longitude < -180 || payload.longitude > 180)) {
        throw new AppError_1.AppError("longitude must be a number between -180 and 180", 400);
    }
    if (payload.accuracy !== undefined && (typeof payload.accuracy !== "number" || Number.isNaN(payload.accuracy) || payload.accuracy < 0)) {
        throw new AppError_1.AppError("accuracy must be a non-negative number", 400);
    }
    if (payload.notes !== undefined && typeof payload.notes !== "string") {
        throw new AppError_1.AppError("notes must be a string", 400);
    }
    const eventTime = payload.eventTime ? new Date(payload.eventTime) : new Date();
    const milestone = await db_1.prisma.tripMilestone.create({
        data: {
            tripId,
            createdById: currentUser.userId,
            type: payload.type,
            eventTime,
            latitude: payload.latitude,
            longitude: payload.longitude,
            accuracy: payload.accuracy,
            notes: payload.notes,
        },
    });
    await ioEmit?.(`trip:${tripId}`, "trip:milestone", milestone);
    return milestone;
}
async function listTripMilestones(tripId, currentUser) {
    await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    return db_1.prisma.tripMilestone.findMany({
        where: { tripId },
        orderBy: { eventTime: "asc" },
    });
}
