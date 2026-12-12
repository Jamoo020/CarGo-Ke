"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMyDriverVerification = getMyDriverVerification;
exports.submitDriverVerification = submitDriverVerification;
exports.getDriverVerificationPhoto = getDriverVerificationPhoto;
const client_1 = require("@prisma/client");
const path_1 = __importDefault(require("path"));
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const adminService_1 = require("./adminService");
const storageService_1 = require("./storageService");
const driverKycPhotos_1 = require("../lib/driverKycPhotos");
const DRIVER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRIVER_FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const MAX_IDENTIFIER_LENGTH = 100;
function getPhotoUrl(driverId, fileName) {
    return `/api/drivers/${driverId}/verification/photos/${fileName}`;
}
function getStoredDocumentPath(driverId, url) {
    const prefix = `/api/drivers/${driverId}/verification/photos/`;
    if (!url?.startsWith(prefix))
        return null;
    const fileName = url.slice(prefix.length);
    if (!DRIVER_FILE_NAME_PATTERN.test(fileName))
        return null;
    return path_1.default.join("uploads", "driver-verification", driverId, fileName);
}
async function storeDocumentPhotos(driverId, photos, storedFiles) {
    const photoUrls = [];
    for (const photo of photos) {
        const storedFile = await storageService_1.storageService.storeFile(photo.path, photo.mimetype, photo.originalname, path_1.default.join("driver-verification", driverId));
        storedFiles.push(storedFile);
        photoUrls.push(getPhotoUrl(driverId, storedFile.fileName));
    }
    return photoUrls;
}
async function getMyDriverVerification(currentUser) {
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers can access their verification status", 403);
    }
    const driver = await db_1.prisma.driver.findUnique({
        where: { userId: currentUser.userId },
        select: {
            verificationStatus: true,
            verified: true,
            verificationReason: true,
            nationalId: true,
            licenseNumber: true,
            licensePhotoUrl: true,
            idPhotoUrl: true,
        },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver profile not found", 404);
    }
    return {
        verificationStatus: driver.verificationStatus,
        verified: driver.verified,
        verificationReason: driver.verificationReason,
        hasSubmittedDocuments: Boolean(driver.nationalId?.trim() &&
            driver.licenseNumber?.trim() &&
            (0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.licensePhotoUrl).length > 0 &&
            (0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.idPhotoUrl).length > 0),
    };
}
async function submitDriverVerification(currentUser, payload, documents) {
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers can submit verification documents", 403);
    }
    const nationalId = payload.nationalId?.trim();
    const licenseNumber = payload.licenseNumber?.trim();
    if (!nationalId ||
        !licenseNumber ||
        nationalId.length > MAX_IDENTIFIER_LENGTH ||
        licenseNumber.length > MAX_IDENTIFIER_LENGTH) {
        throw new AppError_1.AppError("A valid national ID and license number are required", 400);
    }
    if (documents.licensePhotos?.length !== 2 || documents.idPhotos?.length !== 2) {
        throw new AppError_1.AppError("Two license photos and two ID photos are required", 400);
    }
    const driver = await db_1.prisma.driver.findUnique({
        where: { userId: currentUser.userId },
        select: {
            id: true,
            verificationStatus: true,
            licensePhotoUrl: true,
            idPhotoUrl: true,
        },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver profile not found", 404);
    }
    if (driver.verificationStatus === client_1.DriverVerificationStatus.APPROVED ||
        driver.verificationStatus === client_1.DriverVerificationStatus.SUSPENDED) {
        throw new AppError_1.AppError("Your driver verification status does not allow document resubmission", 409);
    }
    const oldFiles = [
        ...(0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.licensePhotoUrl),
        ...(0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.idPhotoUrl),
    ]
        .map((url) => getStoredDocumentPath(driver.id, url))
        .filter((filePath) => Boolean(filePath));
    const storedFiles = [];
    try {
        const licensePhotoUrls = await storeDocumentPhotos(driver.id, documents.licensePhotos, storedFiles);
        const idPhotoUrls = await storeDocumentPhotos(driver.id, documents.idPhotos, storedFiles);
        await db_1.prisma.driver.update({
            where: { id: driver.id },
            data: {
                nationalId,
                licenseNumber,
                licensePhotoUrl: JSON.stringify(licensePhotoUrls),
                idPhotoUrl: JSON.stringify(idPhotoUrls),
                verificationStatus: client_1.DriverVerificationStatus.PENDING,
                verified: false,
                verificationReason: null,
                verificationNotes: null,
                lastReviewedByUserId: null,
            },
        });
    }
    catch (error) {
        const cleanupResults = await Promise.allSettled(storedFiles.map((file) => storageService_1.storageService.deleteFile(file.filePath)));
        cleanupResults.forEach((result) => {
            if (result.status === "rejected") {
                console.error("[DriverVerification] Failed to remove an uncommitted document", result.reason);
            }
        });
        throw error;
    }
    const cleanupResults = await Promise.allSettled(oldFiles.map((filePath) => storageService_1.storageService.deleteFile(filePath)));
    cleanupResults.forEach((result) => {
        if (result.status === "rejected") {
            console.error("[DriverVerification] Failed to remove a replaced document", result.reason);
        }
    });
    return {
        verificationStatus: client_1.DriverVerificationStatus.PENDING,
        verified: false,
        verificationReason: null,
        hasSubmittedDocuments: true,
    };
}
async function getDriverVerificationPhoto(driverId, fileName, currentUser) {
    if (!DRIVER_ID_PATTERN.test(driverId) || !DRIVER_FILE_NAME_PATTERN.test(fileName)) {
        throw new AppError_1.AppError("Driver verification photo not found", 404);
    }
    const driver = await db_1.prisma.driver.findUnique({
        where: { id: driverId },
        select: {
            userId: true,
            licensePhotoUrl: true,
            idPhotoUrl: true,
        },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver verification photo not found", 404);
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        if (driver.userId !== currentUser.userId) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
    }
    else if (currentUser.role === client_1.UserRole.ADMIN) {
        await (0, adminService_1.assertAdminCapability)(currentUser, adminService_1.ADMIN_CAPABILITIES.DRIVER_VERIFICATION);
    }
    else {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    const photoUrl = getPhotoUrl(driverId, fileName);
    if (!(0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.licensePhotoUrl).includes(photoUrl) &&
        !(0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.idPhotoUrl).includes(photoUrl)) {
        throw new AppError_1.AppError("Driver verification photo not found", 404);
    }
    return storageService_1.storageService.retrieveFile(path_1.default.join("uploads", "driver-verification", driverId, fileName));
}
