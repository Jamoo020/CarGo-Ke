"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.uploadTripLicensePhoto = uploadTripLicensePhoto;
exports.getTripLicensePhoto = getTripLicensePhoto;
const client_1 = require("@prisma/client");
const path_1 = __importDefault(require("path"));
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const adminService_1 = require("./adminService");
const storageService_1 = require("./storageService");
const TRIP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const LICENSE_UPLOAD_STATUSES = new Set([
    client_1.TripStatus.BOOKED,
    client_1.TripStatus.PICKUP_PENDING,
    client_1.TripStatus.PICKUP_INSPECTION,
    client_1.TripStatus.TRIP_START_PENDING,
    client_1.TripStatus.TRIP_ACTIVE,
    client_1.TripStatus.IN_TRANSIT,
    client_1.TripStatus.DELIVERY_PENDING,
]);
function getPhotoUrl(tripId, fileName) {
    return `/api/trips/${tripId}/license-photo/${fileName}`;
}
function getStoredPhotoPath(tripId, photoUrl) {
    const prefix = `/api/trips/${tripId}/license-photo/`;
    if (!photoUrl?.startsWith(prefix))
        return null;
    const fileName = photoUrl.slice(prefix.length);
    if (!FILE_NAME_PATTERN.test(fileName))
        return null;
    return path_1.default.join("uploads", "trip-license-photos", tripId, fileName);
}
async function getTripPhotoAccess(tripId, currentUser) {
    if (!TRIP_ID_PATTERN.test(tripId)) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    const trip = await db_1.prisma.trip.findUnique({
        where: { id: tripId },
        select: {
            id: true,
            driverId: true,
            status: true,
            tripLicensePhotoUrl: true,
            driver: { select: { userId: true } },
        },
    });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        if (trip.driver.userId !== currentUser.userId) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
    }
    else if (currentUser.role === client_1.UserRole.ADMIN) {
        await (0, adminService_1.assertAdminCapability)(currentUser, adminService_1.ADMIN_CAPABILITIES.TRIP_OVERSIGHT);
    }
    else {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    return trip;
}
async function uploadTripLicensePhoto(tripId, currentUser, file) {
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only the assigned driver can upload a trip license photo", 403);
    }
    const trip = await getTripPhotoAccess(tripId, currentUser);
    if (!LICENSE_UPLOAD_STATUSES.has(trip.status)) {
        throw new AppError_1.AppError("A license photo can only be uploaded before delivery is confirmed", 409);
    }
    const completedTrips = await db_1.prisma.trip.count({
        where: { driverId: trip.driverId, status: client_1.TripStatus.COMPLETED },
    });
    if (completedTrips >= 3) {
        throw new AppError_1.AppError("A trip license photo is only required for the driver's first three completed trips", 409);
    }
    const storedFiles = [];
    try {
        const storedFile = await storageService_1.storageService.storeFile(file.path, file.mimetype, file.originalname, path_1.default.join("trip-license-photos", trip.id));
        storedFiles.push(storedFile);
        const photoUrl = getPhotoUrl(trip.id, storedFile.fileName);
        await db_1.prisma.trip.update({
            where: { id: trip.id },
            data: { tripLicensePhotoUrl: photoUrl },
        });
        const oldFilePath = getStoredPhotoPath(trip.id, trip.tripLicensePhotoUrl);
        if (oldFilePath) {
            try {
                await storageService_1.storageService.deleteFile(oldFilePath);
            }
            catch (error) {
                console.error("[TripLicensePhoto] Failed to remove a replaced license photo", error);
            }
        }
        return { url: photoUrl };
    }
    catch (error) {
        const cleanupResults = await Promise.allSettled(storedFiles.map((storedFile) => storageService_1.storageService.deleteFile(storedFile.filePath)));
        cleanupResults.forEach((result) => {
            if (result.status === "rejected") {
                console.error("[TripLicensePhoto] Failed to remove an uncommitted license photo", result.reason);
            }
        });
        throw error;
    }
}
async function getTripLicensePhoto(tripId, fileName, currentUser) {
    if (!FILE_NAME_PATTERN.test(fileName)) {
        throw new AppError_1.AppError("Trip license photo not found", 404);
    }
    const trip = await getTripPhotoAccess(tripId, currentUser);
    if (trip.tripLicensePhotoUrl !== getPhotoUrl(tripId, fileName)) {
        throw new AppError_1.AppError("Trip license photo not found", 404);
    }
    return storageService_1.storageService.retrieveFile(path_1.default.join("uploads", "trip-license-photos", tripId, fileName));
}
