import fs from "fs";
import path from "path";
import { prisma } from "../db";
import { UserRole } from "@prisma/client";
import { FileData, storageService, StoredFile } from "./storageService";
import { AppError } from "../errors/AppError";
import { CurrentUser, verifyTripParticipation } from "./authorizationService";
import { assertAdminCapability, ADMIN_CAPABILITIES } from "./adminService";
import { Express } from "express";

const TRIP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSPECTION_FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const VALID_INSPECTION_PHOTO_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];

function hasSignatureAt(
  header: Uint8Array,
  bytesRead: number,
  signature: readonly number[],
  offset: number,
): boolean {
  return bytesRead >= offset + signature.length &&
    signature.every((byte, index) => header[offset + index] === byte);
}

export interface InspectionPhotoUpload {
  photoId: string;
  fileName: string;
  url: string;
  mimeType: string;
  size: number;
}

export async function validateMagicBytes(
  filePath: string,
  fileSize: number,
  declaredMimeType: string,
): Promise<string> {
  if (fileSize === 0) {
    throw new AppError("Uploaded file is empty", 400);
  }

  const fileHandle = await fs.promises.open(filePath, "r");
  const header = new Uint8Array(12);
  let bytesRead = 0;
  try {
    const result = await fileHandle.read(header, 0, header.length, 0);
    bytesRead = result.bytesRead;
  } finally {
    await fileHandle.close();
  }

  let detectedMimeType: string | undefined;
  if (
    hasSignatureAt(header, bytesRead, JPEG_SIGNATURE, 0)
  ) {
    detectedMimeType = "image/jpeg";
  } else if (
    hasSignatureAt(header, bytesRead, PNG_SIGNATURE, 0)
  ) {
    detectedMimeType = "image/png";
  } else if (
    hasSignatureAt(header, bytesRead, RIFF_SIGNATURE, 0) &&
    hasSignatureAt(header, bytesRead, WEBP_SIGNATURE, 8)
  ) {
    detectedMimeType = "image/webp";
  }

  if (!detectedMimeType || detectedMimeType !== declaredMimeType) {
    throw new AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400);
  }

  return detectedMimeType;
}

/**
 * InspectionPhotoService handles the upload, retrieval, and deletion of inspection photos.
 * Photos are stored using the StorageService and referenced in the Inspection.photoUrls JSON field.
 */

export async function uploadInspectionPhoto(
  tripId: string,
  file: Express.Multer.File,
  currentUser: CurrentUser,
): Promise<InspectionPhotoUpload> {
  // Verify user is authorized for this trip
  await verifyTripParticipation(tripId, currentUser);

  // Validate file
  if (!file.path || file.size === 0) {
    throw new AppError("Uploaded file is empty", 400);
  }

  if (!VALID_INSPECTION_PHOTO_MIME_TYPES.has(file.mimetype)) {
    throw new AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400);
  }

  const maxFileSize = 5 * 1024 * 1024;
  if (file.size > maxFileSize) {
    throw new AppError("File size exceeds maximum allowed (5 MB)", 400);
  }

  // Store the file
  const subdirectory = `inspections/${tripId}`;
  const storedFile: StoredFile = await storageService.storeFile(
    file.path,
    file.mimetype,
    file.originalname,
    subdirectory,
  );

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

export async function getInspectionPhotoStream(
  tripId: string,
  fileName: string,
  currentUser: CurrentUser,
): Promise<{ fileData: Buffer; mimeType: string }> {
  if (!TRIP_ID_PATTERN.test(tripId)) {
    throw new AppError("Invalid trip ID", 400);
  }

  if (!INSPECTION_FILE_NAME_PATTERN.test(fileName)) {
    throw new AppError("Invalid file name", 400);
  }

  await verifyTripParticipation(tripId, currentUser);
  if (currentUser.role === UserRole.ADMIN) {
    await assertAdminCapability(currentUser, ADMIN_CAPABILITIES.TRIP_OVERSIGHT);
  }

  const subdirectory = path.join("uploads", "inspections", tripId);
  const resolvedDir = path.resolve(subdirectory);
  const resolvedFilePath = path.resolve(subdirectory, fileName);
  const relativeFilePath = path.relative(resolvedDir, resolvedFilePath);

  if (!relativeFilePath || relativeFilePath.startsWith("..") || path.isAbsolute(relativeFilePath)) {
    throw new AppError("Invalid file path", 400);
  }

  let fileData: FileData;
  try {
    fileData = await storageService.retrieveFile(resolvedFilePath);
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) {
      throw error;
    }
    console.error("[InspectionPhotoService] Photo retrieval failed");
    throw new AppError("Unable to retrieve inspection photo", 500);
  }

  return {
    fileData: fileData.fileData,
    mimeType: fileData.mimeType,
  };
}

export async function deleteInspectionPhotos(tripId: string, urls: string[]): Promise<void> {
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
      const filePath = path.join("uploads", subdirectory, fileName);

      await storageService.deleteFile(filePath);
    } catch (error) {
      // Log but don't fail if we can't delete a photo
      console.error(`Failed to delete inspection photo: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
}
