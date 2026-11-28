import { DisputeStatus, Prisma, UserRole } from "@prisma/client";
import path from "path";
import { Express } from "express";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import { CurrentUser, verifyTripParticipation } from "./authorizationService";
import { ADMIN_CAPABILITIES, assertAdminCapability } from "./adminService";
import { FileData, storageService, StoredFile } from "./storageService";

const VALID_EVIDENCE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const DISPUTE_EVIDENCE_FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const OPEN_DISPUTE_STATUSES = new Set<DisputeStatus>([DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW]);

function assertCanUploadEvidence(currentUser: CurrentUser) {
  if (
    currentUser.role !== UserRole.CUSTOMER &&
    currentUser.role !== UserRole.AUTHORIZED_REPRESENTATIVE &&
    currentUser.role !== UserRole.DRIVER
  ) {
    throw new AppError("Only trip participants can upload dispute evidence", 403);
  }
}

function parseEvidenceUrls(value: Prisma.JsonValue): string[] {
  if (!Array.isArray(value)) {
    throw new AppError("Dispute evidence data is invalid", 500);
  }

  const urls: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new AppError("Dispute evidence data is invalid", 500);
    }
    urls.push(entry);
  }
  return urls;
}

function assertEvidenceCanBeUploaded(status: DisputeStatus) {
  if (!OPEN_DISPUTE_STATUSES.has(status)) {
    throw new AppError("Evidence can only be uploaded while the dispute is open or under review", 409);
  }
}

function getEvidenceUrl(disputeId: string, fileName: string) {
  return `/api/disputes/${disputeId}/evidence/${fileName}`;
}

export async function uploadDisputeEvidence(
  disputeId: string,
  file: Express.Multer.File,
  currentUser: CurrentUser,
) {
  assertCanUploadEvidence(currentUser);

  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId } });
  if (!dispute) {
    throw new AppError("Dispute not found", 404);
  }

  await verifyTripParticipation(dispute.tripId, currentUser);
  assertEvidenceCanBeUploaded(dispute.status);

  if (!file.path || file.size === 0) {
    throw new AppError("Uploaded file is empty", 400);
  }
  if (!VALID_EVIDENCE_MIME_TYPES.has(file.mimetype)) {
    throw new AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400);
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new AppError("File size exceeds maximum allowed (5 MB)", 400);
  }

  const storedFile: StoredFile = await storageService.storeFile(
    file.path,
    file.mimetype,
    file.originalname,
    `disputes/${dispute.id}`,
  );
  const url = getEvidenceUrl(dispute.id, storedFile.fileName);

  try {
    return await prisma.$transaction(
      async (tx) => {
        const latestDispute = await tx.dispute.findUnique({ where: { id: dispute.id } });
        if (!latestDispute) {
          throw new AppError("Dispute not found", 404);
        }

        await verifyTripParticipation(latestDispute.tripId, currentUser, tx);
        assertEvidenceCanBeUploaded(latestDispute.status);

        const evidenceUrls = [...parseEvidenceUrls(latestDispute.evidenceUrls), url];
        return tx.dispute.update({
          where: { id: latestDispute.id },
          data: { evidenceUrls },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    try {
      await storageService.deleteFile(storedFile.filePath);
    } catch (cleanupError) {
      console.error("[DisputeEvidence] Failed to remove an unreferenced evidence file", cleanupError);
    }
    throw error;
  }
}

export async function getDisputeEvidenceStream(
  disputeId: string,
  fileName: string,
  currentUser: CurrentUser,
): Promise<FileData> {
  if (!DISPUTE_EVIDENCE_FILE_NAME_PATTERN.test(fileName)) {
    throw new AppError("Invalid file name", 400);
  }
  if (
    currentUser.role !== UserRole.ADMIN &&
    currentUser.role !== UserRole.CUSTOMER &&
    currentUser.role !== UserRole.AUTHORIZED_REPRESENTATIVE &&
    currentUser.role !== UserRole.DRIVER
  ) {
    throw new AppError("Forbidden", 403);
  }
  if (currentUser.role === UserRole.ADMIN) {
    await assertAdminCapability(currentUser, ADMIN_CAPABILITIES.DISPUTE_MANAGEMENT);
  }

  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId } });
  if (!dispute) {
    throw new AppError("Dispute not found", 404);
  }

  await verifyTripParticipation(dispute.tripId, currentUser);
  if (!parseEvidenceUrls(dispute.evidenceUrls).includes(getEvidenceUrl(dispute.id, fileName))) {
    throw new AppError("Dispute evidence not found", 404);
  }

  const subdirectory = path.join("uploads", "disputes", dispute.id);
  const resolvedDir = path.resolve(subdirectory);
  const resolvedFilePath = path.resolve(subdirectory, fileName);
  const relativeFilePath = path.relative(resolvedDir, resolvedFilePath);
  if (!relativeFilePath || relativeFilePath.startsWith("..") || path.isAbsolute(relativeFilePath)) {
    throw new AppError("Invalid file path", 400);
  }

  try {
    return await storageService.retrieveFile(resolvedFilePath);
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) {
      throw error;
    }
    console.error("[DisputeEvidence] Evidence retrieval failed");
    throw new AppError("Unable to retrieve dispute evidence", 500);
  }
}

export async function cleanupDisputeEvidenceTempFile(filePath: string): Promise<void> {
  if (!filePath) {
    return;
  }
  await storageService.cleanupTemporaryFiles([filePath]);
}
