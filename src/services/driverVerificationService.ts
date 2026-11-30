import { DriverVerificationStatus, UserRole } from "@prisma/client";
import path from "path";
import { prisma } from "../db";
import { AppError } from "../errors/AppError";
import { assertAdminCapability, ADMIN_CAPABILITIES, AdminActor } from "./adminService";
import { FileData, storageService, StoredFile } from "./storageService";
import { parseDriverKycPhotoUrls } from "../lib/driverKycPhotos";

const DRIVER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRIVER_FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const MAX_IDENTIFIER_LENGTH = 100;

export type DriverVerificationActor = AdminActor;

export interface DriverVerificationDocuments {
  licensePhotos: Express.Multer.File[];
  idPhotos: Express.Multer.File[];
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

async function storeDocumentPhotos(
  driverId: string,
  photos: Express.Multer.File[],
  storedFiles: StoredFile[],
): Promise<string[]> {
  const photoUrls: string[] = [];
  for (const photo of photos) {
    const storedFile = await storageService.storeFile(
      photo.path,
      photo.mimetype,
      photo.originalname,
      path.join("driver-verification", driverId),
    );
    storedFiles.push(storedFile);
    photoUrls.push(getPhotoUrl(driverId, storedFile.fileName));
  }
  return photoUrls;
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
      parseDriverKycPhotoUrls(driver.licensePhotoUrl).length > 0 &&
      parseDriverKycPhotoUrls(driver.idPhotoUrl).length > 0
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
  if (documents.licensePhotos?.length !== 2 || documents.idPhotos?.length !== 2) {
    throw new AppError("Two license photos and two ID photos are required", 400);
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

  const oldFiles = [
    ...parseDriverKycPhotoUrls(driver.licensePhotoUrl),
    ...parseDriverKycPhotoUrls(driver.idPhotoUrl),
  ]
    .map((url) => getStoredDocumentPath(driver.id, url))
    .filter((filePath): filePath is string => Boolean(filePath));

  const storedFiles: StoredFile[] = [];
  try {
    const licensePhotoUrls = await storeDocumentPhotos(driver.id, documents.licensePhotos, storedFiles);
    const idPhotoUrls = await storeDocumentPhotos(driver.id, documents.idPhotos, storedFiles);

    await prisma.driver.update({
      where: { id: driver.id },
      data: {
        nationalId,
        licenseNumber,
        licensePhotoUrl: JSON.stringify(licensePhotoUrls),
        idPhotoUrl: JSON.stringify(idPhotoUrls),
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
  if (
    !parseDriverKycPhotoUrls(driver.licensePhotoUrl).includes(photoUrl) &&
    !parseDriverKycPhotoUrls(driver.idPhotoUrl).includes(photoUrl)
  ) {
    throw new AppError("Driver verification photo not found", 404);
  }

  return storageService.retrieveFile(path.join("uploads", "driver-verification", driverId, fileName));
}
