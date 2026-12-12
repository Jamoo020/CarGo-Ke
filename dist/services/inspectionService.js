"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTripInspection = createTripInspection;
exports.listTripInspections = listTripInspections;
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const authorizationService_1 = require("./authorizationService");
function validateInspectionPhotoUrl(tripId, photoUrl) {
    const normalized = photoUrl.trim();
    const expectedPrefix = `/api/trips/${tripId}/inspections/photos/`;
    if (!normalized.startsWith("/")) {
        throw new AppError_1.AppError("Inspection photo URL must be a local trip-scoped path", 400);
    }
    if (!normalized.startsWith(expectedPrefix)) {
        throw new AppError_1.AppError("Inspection photo URL does not belong to this trip", 400);
    }
    const fileName = normalized.slice(expectedPrefix.length);
    if (!fileName || fileName.includes("/") || fileName.includes("\\") || fileName.includes("..")) {
        throw new AppError_1.AppError("Inspection photo URL contains an invalid file name", 400);
    }
    return normalized;
}
async function createTripInspection(tripId, payload, currentUser) {
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers may submit inspection records", 403);
    }
    const driver = await (0, authorizationService_1.getDriverForCurrentUser)(currentUser);
    if (trip.driverId !== driver.id) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    if (trip.status === client_1.TripStatus.CANCELLED || trip.status === client_1.TripStatus.DISPUTED || trip.status === client_1.TripStatus.COMPLETED) {
        throw new AppError_1.AppError("Cannot submit inspection for a trip in its current status", 400);
    }
    const existingInspection = await db_1.prisma.inspection.findUnique({
        where: {
            tripId_type: {
                tripId,
                type: payload.type,
            },
        },
    });
    if (existingInspection) {
        throw new AppError_1.AppError("Inspection has already been submitted for this trip", 409);
    }
    if (payload.type === client_1.InspectionType.PICKUP && trip.status !== client_1.TripStatus.PICKUP_PENDING) {
        throw new AppError_1.AppError("Pickup inspections may only be submitted when the trip is in PICKUP_PENDING status", 400);
    }
    if (payload.type === client_1.InspectionType.DELIVERY && trip.status !== client_1.TripStatus.DELIVERY_PENDING) {
        throw new AppError_1.AppError("Delivery inspections may only be submitted when the trip is in DELIVERY_PENDING status", 400);
    }
    const cleanedPhotoUrls = payload.photoUrls
        .filter((url) => typeof url === "string" && url.trim().length > 0)
        .map((url) => validateInspectionPhotoUrl(tripId, url));
    const odometerPhotoUrl = validateInspectionPhotoUrl(tripId, payload.odometerPhotoUrl);
    if (cleanedPhotoUrls.length === 0) {
        throw new AppError_1.AppError("At least one valid photo URL is required for an inspection", 400);
    }
    return db_1.prisma.$transaction(async (tx) => {
        const inspection = await tx.inspection.create({
            data: {
                tripId,
                driverId: driver.id,
                type: payload.type,
                photoUrls: cleanedPhotoUrls,
                odometer: payload.odometer,
                odometerPhotoUrl,
                fuelLevel: payload.fuelLevel,
                vehicleCondition: payload.vehicleCondition,
                damageNotes: payload.damageNotes,
                observations: payload.observations,
                handoverConfirmed: payload.handoverConfirmed,
            },
        });
        if (payload.type === client_1.InspectionType.PICKUP) {
            const { transitionTripStatus } = await Promise.resolve().then(() => __importStar(require("./tripService")));
            await transitionTripStatus(tripId, "completePickupInspection", currentUser, undefined, tx);
        }
        return inspection;
    });
}
async function listTripInspections(tripId, currentUser) {
    await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    return db_1.prisma.inspection.findMany({
        where: { tripId },
        orderBy: { createdAt: "asc" },
    });
}
