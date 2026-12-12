"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateMagicBytes = validateMagicBytes;
exports.uploadInspectionPhoto = uploadInspectionPhoto;
exports.getInspectionPhotoStream = getInspectionPhotoStream;
exports.deleteInspectionPhotos = deleteInspectionPhotos;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const client_1 = require("@prisma/client");
const storageService_1 = require("./storageService");
const AppError_1 = require("../errors/AppError");
const authorizationService_1 = require("./authorizationService");
const adminService_1 = require("./adminService");
const TRIP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSPECTION_FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const VALID_INSPECTION_PHOTO_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];
function hasSignatureAt(header, bytesRead, signature, offset) {
    return bytesRead >= offset + signature.length &&
        signature.every((byte, index) => header[offset + index] === byte);
}
async function validateMagicBytes(filePath, fileSize, declaredMimeType) {
    if (fileSize === 0) {
        throw new AppError_1.AppError("Uploaded file is empty", 400);
    }
    const fileHandle = await fs_1.default.promises.open(filePath, "r");
    const header = new Uint8Array(12);
    let bytesRead = 0;
    try {
        const result = await fileHandle.read(header, 0, header.length, 0);
        bytesRead = result.bytesRead;
    }
    finally {
        await fileHandle.close();
    }
    let detectedMimeType;
    if (hasSignatureAt(header, bytesRead, JPEG_SIGNATURE, 0)) {
        detectedMimeType = "image/jpeg";
    }
    else if (hasSignatureAt(header, bytesRead, PNG_SIGNATURE, 0)) {
        detectedMimeType = "image/png";
    }
    else if (hasSignatureAt(header, bytesRead, RIFF_SIGNATURE, 0) &&
        hasSignatureAt(header, bytesRead, WEBP_SIGNATURE, 8)) {
        detectedMimeType = "image/webp";
    }
    if (!detectedMimeType || detectedMimeType !== declaredMimeType) {
        throw new AppError_1.AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400);
    }
    return detectedMimeType;
}
/**
 * InspectionPhotoService handles the upload, retrieval, and deletion of inspection photos.
 * Photos are stored using the StorageService and referenced in the Inspection.photoUrls JSON field.
 */
async function uploadInspectionPhoto(tripId, file, currentUser) {
    // Verify user is authorized for this trip
    await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    // Validate file
    if (!file.path || file.size === 0) {
        throw new AppError_1.AppError("Uploaded file is empty", 400);
    }
    if (!VALID_INSPECTION_PHOTO_MIME_TYPES.has(file.mimetype)) {
        throw new AppError_1.AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400);
    }
    const maxFileSize = 5 * 1024 * 1024;
    if (file.size > maxFileSize) {
        throw new AppError_1.AppError("File size exceeds maximum allowed (5 MB)", 400);
    }
    // Store the file
    const subdirectory = `inspections/${tripId}`;
    const storedFile = await storageService_1.storageService.storeFile(file.path, file.mimetype, file.originalname, subdirectory);
    // Generate URL reference (can be internal API route or external URL)
    const photoId = storedFile.fileName.split(".")[0];
    const url = `/api/trips/${tripId}/inspections/photos/${storedFile.fileName}`;
    return {
        photoId,
        fileName: storedFile.fileName,
        url,
        mimeType: storedFile.mimeType,
        size: storedFile.size,
    };
}
async function getInspectionPhotoStream(tripId, fileName, currentUser) {
    if (!TRIP_ID_PATTERN.test(tripId)) {
        throw new AppError_1.AppError("Invalid trip ID", 400);
    }
    if (!INSPECTION_FILE_NAME_PATTERN.test(fileName)) {
        throw new AppError_1.AppError("Invalid file name", 400);
    }
    await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    if (currentUser.role === client_1.UserRole.ADMIN) {
        await (0, adminService_1.assertAdminCapability)(currentUser, adminService_1.ADMIN_CAPABILITIES.TRIP_OVERSIGHT);
    }
    const subdirectory = path_1.default.join("uploads", "inspections", tripId);
    const resolvedDir = path_1.default.resolve(subdirectory);
    const resolvedFilePath = path_1.default.resolve(subdirectory, fileName);
    const relativeFilePath = path_1.default.relative(resolvedDir, resolvedFilePath);
    if (!relativeFilePath || relativeFilePath.startsWith("..") || path_1.default.isAbsolute(relativeFilePath)) {
        throw new AppError_1.AppError("Invalid file path", 400);
    }
    let fileData;
    try {
        fileData = await storageService_1.storageService.retrieveFile(resolvedFilePath);
    }
    catch (error) {
        if (error instanceof AppError_1.AppError && error.statusCode < 500) {
            throw error;
        }
        console.error("[InspectionPhotoService] Photo retrieval failed");
        throw new AppError_1.AppError("Unable to retrieve inspection photo", 500);
    }
    return {
        fileData: fileData.fileData,
        mimeType: fileData.mimeType,
    };
}
async function deleteInspectionPhotos(tripId, urls) {
    for (const url of urls) {
        try {
            // Extract filename from URL (format: /api/trips/{tripId}/inspections/photos/{fileName})
            const match = url.match(/\/api\/trips\/[^/]+\/inspections\/photos\/(.+)$/);
            if (!match) {
                // URL is not a local storage reference (e.g., external HTTP/HTTPS), skip deletion
                continue;
            }
            const fileName = match[1];
            const subdirectory = `inspections/${tripId}`;
            const filePath = path_1.default.join("uploads", subdirectory, fileName);
            await storageService_1.storageService.deleteFile(filePath);
        }
        catch (error) {
            // Log but don't fail if we can't delete a photo
            console.error(`Failed to delete inspection photo: ${error instanceof Error ? error.message : "unknown error"}`);
        }
    }
}
