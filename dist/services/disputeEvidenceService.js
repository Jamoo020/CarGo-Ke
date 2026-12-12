"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.uploadDisputeEvidence = uploadDisputeEvidence;
exports.getDisputeEvidenceStream = getDisputeEvidenceStream;
exports.cleanupDisputeEvidenceTempFile = cleanupDisputeEvidenceTempFile;
const client_1 = require("@prisma/client");
const path_1 = __importDefault(require("path"));
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const authorizationService_1 = require("./authorizationService");
const adminService_1 = require("./adminService");
const storageService_1 = require("./storageService");
const VALID_EVIDENCE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const DISPUTE_EVIDENCE_FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const OPEN_DISPUTE_STATUSES = new Set([client_1.DisputeStatus.OPEN, client_1.DisputeStatus.UNDER_REVIEW]);
function assertCanUploadEvidence(currentUser) {
    if (currentUser.role !== client_1.UserRole.CUSTOMER &&
        currentUser.role !== client_1.UserRole.AUTHORIZED_REPRESENTATIVE &&
        currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only trip participants can upload dispute evidence", 403);
    }
}
function parseEvidenceUrls(value) {
    if (!Array.isArray(value)) {
        throw new AppError_1.AppError("Dispute evidence data is invalid", 500);
    }
    const urls = [];
    for (const entry of value) {
        if (typeof entry !== "string") {
            throw new AppError_1.AppError("Dispute evidence data is invalid", 500);
        }
        urls.push(entry);
    }
    return urls;
}
function assertEvidenceCanBeUploaded(status) {
    if (!OPEN_DISPUTE_STATUSES.has(status)) {
        throw new AppError_1.AppError("Evidence can only be uploaded while the dispute is open or under review", 409);
    }
}
function getEvidenceUrl(disputeId, fileName) {
    return `/api/disputes/${disputeId}/evidence/${fileName}`;
}
async function uploadDisputeEvidence(disputeId, file, currentUser) {
    assertCanUploadEvidence(currentUser);
    const dispute = await db_1.prisma.dispute.findUnique({ where: { id: disputeId } });
    if (!dispute) {
        throw new AppError_1.AppError("Dispute not found", 404);
    }
    await (0, authorizationService_1.verifyTripParticipation)(dispute.tripId, currentUser);
    assertEvidenceCanBeUploaded(dispute.status);
    if (!file.path || file.size === 0) {
        throw new AppError_1.AppError("Uploaded file is empty", 400);
    }
    if (!VALID_EVIDENCE_MIME_TYPES.has(file.mimetype)) {
        throw new AppError_1.AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400);
    }
    if (file.size > MAX_FILE_SIZE) {
        throw new AppError_1.AppError("File size exceeds maximum allowed (5 MB)", 400);
    }
    const storedFile = await storageService_1.storageService.storeFile(file.path, file.mimetype, file.originalname, `disputes/${dispute.id}`);
    const url = getEvidenceUrl(dispute.id, storedFile.fileName);
    try {
        return await db_1.prisma.$transaction(async (tx) => {
            const latestDispute = await tx.dispute.findUnique({ where: { id: dispute.id } });
            if (!latestDispute) {
                throw new AppError_1.AppError("Dispute not found", 404);
            }
            await (0, authorizationService_1.verifyTripParticipation)(latestDispute.tripId, currentUser, tx);
            assertEvidenceCanBeUploaded(latestDispute.status);
            const evidenceUrls = [...parseEvidenceUrls(latestDispute.evidenceUrls), url];
            return tx.dispute.update({
                where: { id: latestDispute.id },
                data: { evidenceUrls },
            });
        }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    }
    catch (error) {
        try {
            await storageService_1.storageService.deleteFile(storedFile.filePath);
        }
        catch (cleanupError) {
            console.error("[DisputeEvidence] Failed to remove an unreferenced evidence file", cleanupError);
        }
        throw error;
    }
}
async function getDisputeEvidenceStream(disputeId, fileName, currentUser) {
    if (!DISPUTE_EVIDENCE_FILE_NAME_PATTERN.test(fileName)) {
        throw new AppError_1.AppError("Invalid file name", 400);
    }
    if (currentUser.role !== client_1.UserRole.ADMIN &&
        currentUser.role !== client_1.UserRole.CUSTOMER &&
        currentUser.role !== client_1.UserRole.AUTHORIZED_REPRESENTATIVE &&
        currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    if (currentUser.role === client_1.UserRole.ADMIN) {
        await (0, adminService_1.assertAdminCapability)(currentUser, adminService_1.ADMIN_CAPABILITIES.DISPUTE_MANAGEMENT);
    }
    const dispute = await db_1.prisma.dispute.findUnique({ where: { id: disputeId } });
    if (!dispute) {
        throw new AppError_1.AppError("Dispute not found", 404);
    }
    await (0, authorizationService_1.verifyTripParticipation)(dispute.tripId, currentUser);
    if (!parseEvidenceUrls(dispute.evidenceUrls).includes(getEvidenceUrl(dispute.id, fileName))) {
        throw new AppError_1.AppError("Dispute evidence not found", 404);
    }
    const subdirectory = path_1.default.join("uploads", "disputes", dispute.id);
    const resolvedDir = path_1.default.resolve(subdirectory);
    const resolvedFilePath = path_1.default.resolve(subdirectory, fileName);
    const relativeFilePath = path_1.default.relative(resolvedDir, resolvedFilePath);
    if (!relativeFilePath || relativeFilePath.startsWith("..") || path_1.default.isAbsolute(relativeFilePath)) {
        throw new AppError_1.AppError("Invalid file path", 400);
    }
    try {
        return await storageService_1.storageService.retrieveFile(resolvedFilePath);
    }
    catch (error) {
        if (error instanceof AppError_1.AppError && error.statusCode < 500) {
            throw error;
        }
        console.error("[DisputeEvidence] Evidence retrieval failed");
        throw new AppError_1.AppError("Unable to retrieve dispute evidence", 500);
    }
}
async function cleanupDisputeEvidenceTempFile(filePath) {
    if (!filePath) {
        return;
    }
    await storageService_1.storageService.cleanupTemporaryFiles([filePath]);
}
