import { TripStatus, UserRole } from "@prisma/client";
import path from "path";
import type { Express } from "express";
import { prisma } from "../db";
import { AppError } from "../errors/AppError";
import { assertAdminCapability, ADMIN_CAPABILITIES, AdminActor } from "./adminService";
import { FileData, storageService, StoredFile } from "./storageService";

const TRIP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_NAME_PATTERN = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;
const LICENSE_UPLOAD_STATUSES = new Set<TripStatus>([
  TripStatus.BOOKED,
  TripStatus.PICKUP_PENDING,
  TripStatus.PICKUP_INSPECTION,
  TripStatus.TRIP_START_PENDING,
  TripStatus.TRIP_ACTIVE,
  TripStatus.IN_TRANSIT,
  TripStatus.DELIVERY_PENDING,
]);

type TripLicensePhotoActor = AdminActor;

function getPhotoUrl(tripId: string, fileName: string) {
  return `/api/trips/${tripId}/license-photo/${fileName}`;
}

function getStoredPhotoPath(tripId: string, photoUrl?: string | null) {
  const prefix = `/api/trips/${tripId}/license-photo/`;
  if (!photoUrl?.startsWith(prefix)) return null;

  const fileName = photoUrl.slice(prefix.length);
  if (!FILE_NAME_PATTERN.test(fileName)) return null;
  return path.join("uploads", "trip-license-photos", tripId, fileName);
}

async function getTripPhotoAccess(tripId: string, currentUser: TripLicensePhotoActor) {
  if (!TRIP_ID_PATTERN.test(tripId)) {
    throw new AppError("Trip not found", 404);
  }

  const trip = await prisma.trip.findUnique({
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
    throw new AppError("Trip not found", 404);
  }

  if (currentUser.role === UserRole.DRIVER) {
    if (trip.driver.userId !== currentUser.userId) {
      throw new AppError("Forbidden", 403);
    }
  } else if (currentUser.role === UserRole.ADMIN) {
    await assertAdminCapability(currentUser, ADMIN_CAPABILITIES.TRIP_OVERSIGHT);
  } else {
    throw new AppError("Forbidden", 403);
  }

  return trip;
}

export async function uploadTripLicensePhoto(
  tripId: string,
  currentUser: TripLicensePhotoActor,
  file: Express.Multer.File,
) {
  if (currentUser.role !== UserRole.DRIVER) {
    throw new AppError("Only the assigned driver can upload a trip license photo", 403);
  }

  const trip = await getTripPhotoAccess(tripId, currentUser);
  if (!LICENSE_UPLOAD_STATUSES.has(trip.status)) {
    throw new AppError("A license photo can only be uploaded before delivery is confirmed", 409);
  }

  const completedTrips = await prisma.trip.count({
    where: { driverId: trip.driverId, status: TripStatus.COMPLETED },
  });
  if (completedTrips >= 3) {
    throw new AppError("A trip license photo is only required for the driver's first three completed trips", 409);
  }

  const storedFiles: StoredFile[] = [];
  try {
    const storedFile = await storageService.storeFile(
      file.path,
      file.mimetype,
      file.originalname,
      path.join("trip-license-photos", trip.id),
    );
    storedFiles.push(storedFile);

    const photoUrl = getPhotoUrl(trip.id, storedFile.fileName);
    await prisma.trip.update({
      where: { id: trip.id },
      data: { tripLicensePhotoUrl: photoUrl },
    });

    const oldFilePath = getStoredPhotoPath(trip.id, trip.tripLicensePhotoUrl);
    if (oldFilePath) {
      try {
        await storageService.deleteFile(oldFilePath);
      } catch (error) {
        console.error("[TripLicensePhoto] Failed to remove a replaced license photo", error);
      }
    }

    return { url: photoUrl };
  } catch (error) {
    const cleanupResults = await Promise.allSettled(
      storedFiles.map((storedFile) => storageService.deleteFile(storedFile.filePath)),
    );
    cleanupResults.forEach((result) => {
      if (result.status === "rejected") {
        console.error("[TripLicensePhoto] Failed to remove an uncommitted license photo", result.reason);
      }
    });
    throw error;
  }
}

export async function getTripLicensePhoto(
  tripId: string,
  fileName: string,
  currentUser: TripLicensePhotoActor,
): Promise<FileData> {
  if (!FILE_NAME_PATTERN.test(fileName)) {
    throw new AppError("Trip license photo not found", 404);
  }

  const trip = await getTripPhotoAccess(tripId, currentUser);
  if (trip.tripLicensePhotoUrl !== getPhotoUrl(tripId, fileName)) {
    throw new AppError("Trip license photo not found", 404);
  }

  return storageService.retrieveFile(path.join("uploads", "trip-license-photos", tripId, fileName));
}
