import { DriverVerificationStatus, UserRole } from "@prisma/client";
import path from "path";
import type { Express } from "express";
import { prisma } from "../db";
import { AppError } from "../errors/AppError";
import { assertAdminCapability, ADMIN_CAPABILITIES, AdminActor } from "./adminService";
import { FileData, storageService, StoredFile } from "./storageService";

const DRIVER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRIVER_FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const MAX_IDENTIFIER_LENGTH = 100;

export type DriverVerificationActor = AdminActor;

export interface DriverVerificationDocuments {
  licensePhoto: Express.Multer.File;
  idPhoto: Express.Multer.File;
}

function getPhotoUrl(driverId: string, fileName: string) {
  return `/api/drivers/${driverId}/verification/photos/${fileName}`;
}

function getStoredDocumentPath(driverId: string, url?: string | null) {
  const prefix = `/api/drivers/${driverId}/verification/photos/`;
  if (!url?.startsWith(prefix)) return null;

  const fileName = url.slice(prefix.length);
  if (!DRIVER_FILE_NAME_PATTERN.test(fileName)) return null;

  return path.join("uploads", "driver-verification", driverId, fileName);
}

export async function getMyDriverVerification(currentUser: DriverVerificationActor) {
  if (currentUser.role !== UserRole.DRIVER) {
    throw new AppError("Only drivers can access their verification status", 403);
  }

  const driver = await prisma.driver.findUnique({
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
    throw new AppError("Driver profile not found", 404);
  }

  return {
    verificationStatus: driver.verificationStatus,
    verified: driver.verified,
    verificationReason: driver.verificationReason,
    hasSubmittedDocuments: Boolean(
      driver.nationalId?.trim() &&
      driver.licenseNumber?.trim() &&
      driver.licensePhotoUrl &&
      driver.idPhotoUrl
    ),
  };
}

export async function submitDriverVerification(
  currentUser: DriverVerificationActor,
  payload: { nationalId: string; licenseNumber: string },
  documents: DriverVerificationDocuments,
) {
  if (currentUser.role !== UserRole.DRIVER) {
    throw new AppError("Only drivers can submit verification documents", 403);
  }

  const nationalId = payload.nationalId?.trim();
  const licenseNumber = payload.licenseNumber?.trim();
  if (
    !nationalId ||
    !licenseNumber ||
    nationalId.length > MAX_IDENTIFIER_LENGTH ||
    licenseNumber.length > MAX_IDENTIFIER_LENGTH
  ) {
    throw new AppError("A valid national ID and license number are required", 400);
  }
  if (!documents.licensePhoto || !documents.idPhoto) {
    throw new AppError("Both license and ID photos are required", 400);
  }

  const driver = await prisma.driver.findUnique({
    where: { userId: currentUser.userId },
    select: {
      id: true,
      verificationStatus: true,
      licensePhotoUrl: true,
      idPhotoUrl: true,
    },
  });
  if (!driver) {
    throw new AppError("Driver profile not found", 404);
  }
  if (
    driver.verificationStatus === DriverVerificationStatus.APPROVED ||
    driver.verificationStatus === DriverVerificationStatus.SUSPENDED
  ) {
    throw new AppError("Your driver verification status does not allow document resubmission", 409);
  }

  const storedFiles: StoredFile[] = [];
  try {
    const licenseFile = await storageService.storeFile(
      documents.licensePhoto.path,
      documents.licensePhoto.mimetype,
      documents.licensePhoto.originalname,
      path.join("driver-verification", driver.id),
    );
    storedFiles.push(licenseFile);

    const idFile = await storageService.storeFile(
      documents.idPhoto.path,
      documents.idPhoto.mimetype,
      documents.idPhoto.originalname,
      path.join("driver-verification", driver.id),
    );
    storedFiles.push(idFile);

    await prisma.driver.update({
      where: { id: driver.id },
      data: {
        nationalId,
        licenseNumber,
        licensePhotoUrl: getPhotoUrl(driver.id, licenseFile.fileName),
        idPhotoUrl: getPhotoUrl(driver.id, idFile.fileName),
        verificationStatus: DriverVerificationStatus.PENDING,
        verified: false,
        verificationReason: null,
        verificationNotes: null,
        lastReviewedByUserId: null,
      },
    });
  } catch (error) {
    const cleanupResults = await Promise.allSettled(
      storedFiles.map((file) => storageService.deleteFile(file.filePath)),
    );
    cleanupResults.forEach((result) => {
      if (result.status === "rejected") {
        console.error("[DriverVerification] Failed to remove an uncommitted document", result.reason);
      }
    });
    throw error;
  }

  const oldFiles = [
    getStoredDocumentPath(driver.id, driver.licensePhotoUrl),
    getStoredDocumentPath(driver.id, driver.idPhotoUrl),
  ].filter((filePath): filePath is string => Boolean(filePath));
  const cleanupResults = await Promise.allSettled(oldFiles.map((filePath) => storageService.deleteFile(filePath)));
  cleanupResults.forEach((result) => {
    if (result.status === "rejected") {
      console.error("[DriverVerification] Failed to remove a replaced document", result.reason);
    }
  });

  return {
    verificationStatus: DriverVerificationStatus.PENDING,
    verified: false,
    verificationReason: null,
    hasSubmittedDocuments: true,
  };
}

export async function getDriverVerificationPhoto(
  driverId: string,
  fileName: string,
  currentUser: DriverVerificationActor,
): Promise<FileData> {
  if (!DRIVER_ID_PATTERN.test(driverId) || !DRIVER_FILE_NAME_PATTERN.test(fileName)) {
    throw new AppError("Driver verification photo not found", 404);
  }

  const driver = await prisma.driver.findUnique({
    where: { id: driverId },
    select: {
      userId: true,
      licensePhotoUrl: true,
      idPhotoUrl: true,
    },
  });
  if (!driver) {
    throw new AppError("Driver verification photo not found", 404);
  }

  if (currentUser.role === UserRole.DRIVER) {
    if (driver.userId !== currentUser.userId) {
      throw new AppError("Forbidden", 403);
    }
  } else if (currentUser.role === UserRole.ADMIN) {
    await assertAdminCapability(currentUser, ADMIN_CAPABILITIES.DRIVER_VERIFICATION);
  } else {
    throw new AppError("Forbidden", 403);
  }

  const photoUrl = getPhotoUrl(driverId, fileName);
  if (driver.licensePhotoUrl !== photoUrl && driver.idPhotoUrl !== photoUrl) {
    throw new AppError("Driver verification photo not found", 404);
  }

  return storageService.retrieveFile(path.join("uploads", "driver-verification", driverId, fileName));
}
