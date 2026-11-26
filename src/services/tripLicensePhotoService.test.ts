import { TripStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { storageService } from "./storageService";
import {
  getTripLicensePhoto,
  uploadTripLicensePhoto,
} from "./tripLicensePhotoService";

jest.mock("../db", () => ({
  prisma: {
    trip: {
      findUnique: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    user: { findUnique: jest.fn() },
  },
}));

jest.mock("./storageService", () => ({
  storageService: {
    storeFile: jest.fn(),
    deleteFile: jest.fn(),
    retrieveFile: jest.fn(),
  },
}));

const mockTripFindUnique = prisma.trip.findUnique as jest.Mock;
const mockTripCount = prisma.trip.count as jest.Mock;
const mockTripUpdate = prisma.trip.update as jest.Mock;
const mockStoreFile = storageService.storeFile as jest.Mock;
const mockDeleteFile = storageService.deleteFile as jest.Mock;
const mockRetrieveFile = storageService.retrieveFile as jest.Mock;

const tripId = "11111111-1111-4111-8111-111111111111";
const driverUserId = "driver-user-1";
const driverActor = { userId: driverUserId, role: UserRole.DRIVER };
const photoFile = {
  path: "temp-upload",
  mimetype: "image/jpeg",
  originalname: "license.jpg",
} as Express.Multer.File;
const storedFileName = "0123456789abcdef0123456789abcdef.jpg";
const photoUrl = `/api/trips/${tripId}/license-photo/${storedFileName}`;

describe("trip license photo storage and access", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTripFindUnique.mockResolvedValue({
      id: tripId,
      driverId: "driver-profile",
      status: TripStatus.IN_TRANSIT,
      tripLicensePhotoUrl: null,
      driver: { userId: driverUserId },
    });
    mockTripCount.mockResolvedValue(0);
    mockTripUpdate.mockResolvedValue({});
    mockStoreFile.mockResolvedValue({
      fileName: storedFileName,
      filePath: `uploads/trip-license-photos/${tripId}/${storedFileName}`,
      mimeType: "image/jpeg",
      size: 20,
    });
    mockDeleteFile.mockResolvedValue(undefined);
    mockRetrieveFile.mockResolvedValue({
      fileData: Buffer.from("photo"),
      mimeType: "image/jpeg",
      fileName: storedFileName,
    });
  });

  it("stores the assigned driver's photo against their trip", async () => {
    await expect(uploadTripLicensePhoto(tripId, driverActor, photoFile)).resolves.toEqual({
      url: photoUrl,
    });

    expect(mockTripCount).toHaveBeenCalledWith({
      where: { driverId: "driver-profile", status: TripStatus.COMPLETED },
    });
    expect(mockTripUpdate).toHaveBeenCalledWith({
      where: { id: tripId },
      data: { tripLicensePhotoUrl: photoUrl },
    });
  });

  it("rejects uploads from a driver who is not assigned to the trip", async () => {
    mockTripFindUnique.mockResolvedValue({
      id: tripId,
      driverId: "other-profile",
      status: TripStatus.IN_TRANSIT,
      tripLicensePhotoUrl: null,
      driver: { userId: "other-driver-user" },
    });

    await expect(
      uploadTripLicensePhoto(tripId, driverActor, photoFile),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockStoreFile).not.toHaveBeenCalled();
  });

  it("does not accept an unnecessary photo after three completed trips", async () => {
    mockTripCount.mockResolvedValue(3);

    await expect(
      uploadTripLicensePhoto(tripId, driverActor, photoFile),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(mockStoreFile).not.toHaveBeenCalled();
  });

  it("serves the photo only to the assigned driver", async () => {
    mockTripFindUnique.mockResolvedValue({
      id: tripId,
      driverId: "driver-profile",
      status: TripStatus.IN_TRANSIT,
      tripLicensePhotoUrl: photoUrl,
      driver: { userId: driverUserId },
    });

    await expect(getTripLicensePhoto(tripId, storedFileName, driverActor)).resolves.toMatchObject({
      mimeType: "image/jpeg",
    });

    await expect(
      getTripLicensePhoto(tripId, storedFileName, { userId: "other-driver", role: UserRole.DRIVER }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockRetrieveFile).toHaveBeenCalledTimes(1);
  });
});
