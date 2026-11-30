import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import request from "supertest";
import { AccountStatus, DriverVerificationStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { errorHandler } from "../middleware/errorHandler";
import driverRoutes from "../routes/driverRoutes";
import { verifyJwtToken } from "./authService";
import { storageService } from "./storageService";

jest.mock("../db", () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn(), update: jest.fn() },
  },
}));

jest.mock("./authService", () => ({
  verifyJwtToken: jest.fn(),
}));

jest.mock("./storageService", () => ({
  storageService: {
    getInspectionTempDirectory: jest.fn(),
    cleanupTemporaryFiles: jest.fn(),
    storeFile: jest.fn(),
    deleteFile: jest.fn(),
    retrieveFile: jest.fn(),
  },
}));

const mockDriverFindUnique = prisma.driver.findUnique as jest.Mock;
const mockDriverUpdate = prisma.driver.update as jest.Mock;
const mockUserFindUnique = prisma.user.findUnique as jest.Mock;
const mockVerifyJwtToken = verifyJwtToken as jest.Mock;
const mockGetTempDirectory = storageService.getInspectionTempDirectory as jest.Mock;
const mockCleanupTemporaryFiles = storageService.cleanupTemporaryFiles as jest.Mock;
const mockStoreFile = storageService.storeFile as jest.Mock;
const mockDeleteFile = storageService.deleteFile as jest.Mock;
const mockRetrieveFile = storageService.retrieveFile as jest.Mock;

const driverId = "11111111-1111-4111-8111-111111111111";
const driverUserId = "driver-user-1";
const validFileName = "0123456789abcdef0123456789abcdef.jpg";
const app = express();
app.use("/api", driverRoutes);
app.use(errorHandler);

let tempDirectory: string;
let storedDirectory: string;

function jpegFile() {
  const buffer = Buffer.alloc(20);
  buffer.set([0xff, 0xd8, 0xff]);
  return buffer;
}

describe("driver verification workflow", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    tempDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cargo-driver-kyc-upload-"));
    storedDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cargo-driver-kyc-stored-"));
    mockGetTempDirectory.mockReturnValue(tempDirectory);
    mockVerifyJwtToken.mockReturnValue({ userId: driverUserId, role: UserRole.DRIVER });
    mockUserFindUnique.mockResolvedValue({
      id: driverUserId,
      role: UserRole.DRIVER,
      accountStatus: AccountStatus.ACTIVE,
    });
    mockDriverFindUnique.mockResolvedValue({
      id: driverId,
      userId: driverUserId,
      verificationStatus: DriverVerificationStatus.REJECTED,
      licensePhotoUrl: null,
      idPhotoUrl: null,
    });
    mockDriverUpdate.mockResolvedValue({});
    mockStoreFile.mockImplementation(async (
      tempFilePath: string,
      mimeType: string,
      _originalFileName: string,
      subdirectory: string,
    ) => {
      const fileName = `${path.basename(tempFilePath, ".upload")}.jpg`;
      const directory = path.join(storedDirectory, subdirectory);
      await fs.promises.mkdir(directory, { recursive: true });
      const filePath = path.join(directory, fileName);
      const stats = await fs.promises.stat(tempFilePath);
      await fs.promises.rename(tempFilePath, filePath);
      return { fileName, filePath, mimeType, size: stats.size };
    });
    mockDeleteFile.mockResolvedValue(undefined);
    mockCleanupTemporaryFiles.mockImplementation(async (filePaths: string[]) => {
      await Promise.all(filePaths.map((filePath) => fs.promises.rm(filePath, { force: true })));
    });
  });

  afterEach(async () => {
    await fs.promises.rm(tempDirectory, { recursive: true, force: true });
    await fs.promises.rm(storedDirectory, { recursive: true, force: true });
  });

  it("accepts front and back images for both documents and resets a rejected driver to pending", async () => {
    const response = await request(app)
      .post("/api/drivers/verify")
      .set("Authorization", "Bearer valid-token")
      .field("nationalId", "  12345678  ")
      .field("licenseNumber", "  DL-12345  ")
      .attach("licensePhoto", jpegFile(), { filename: "license-front.jpg", contentType: "image/jpeg" })
      .attach("licensePhoto", jpegFile(), { filename: "license-back.jpg", contentType: "image/jpeg" })
      .attach("idPhoto", jpegFile(), { filename: "national-id-front.jpg", contentType: "image/jpeg" })
      .attach("idPhoto", jpegFile(), { filename: "national-id-back.jpg", contentType: "image/jpeg" });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      verificationStatus: DriverVerificationStatus.PENDING,
      verified: false,
      hasSubmittedDocuments: true,
    });
    expect(mockDriverUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: driverId },
      data: expect.objectContaining({
        nationalId: "12345678",
        licenseNumber: "DL-12345",
        verificationStatus: DriverVerificationStatus.PENDING,
        verified: false,
        verificationReason: null,
        lastReviewedByUserId: null,
      }),
    }));
    const updatedData = mockDriverUpdate.mock.calls[0][0].data;
    expect(JSON.parse(updatedData.licensePhotoUrl)).toHaveLength(2);
    expect(JSON.parse(updatedData.idPhotoUrl)).toHaveLength(2);
    expect(mockStoreFile).toHaveBeenCalledTimes(4);
  });

  it("rejects a submission missing either document's back photo", async () => {
    const response = await request(app)
      .post("/api/drivers/verify")
      .set("Authorization", "Bearer valid-token")
      .field("nationalId", "12345678")
      .field("licenseNumber", "DL-12345")
      .attach("licensePhoto", jpegFile(), { filename: "license-front.jpg", contentType: "image/jpeg" })
      .attach("idPhoto", jpegFile(), { filename: "national-id-front.jpg", contentType: "image/jpeg" });

    expect(response.status).toBe(400);
    expect(mockStoreFile).not.toHaveBeenCalled();
    expect(mockDriverUpdate).not.toHaveBeenCalled();
  });

  it("rejects images whose content does not match the declared MIME type", async () => {
    const response = await request(app)
      .post("/api/drivers/verify")
      .set("Authorization", "Bearer valid-token")
      .field("nationalId", "12345678")
      .field("licenseNumber", "DL-12345")
      .attach("licensePhoto", jpegFile(), { filename: "license-front.jpg", contentType: "image/jpeg" })
      .attach("licensePhoto", jpegFile(), { filename: "license-back.jpg", contentType: "image/jpeg" })
      .attach("idPhoto", jpegFile(), { filename: "national-id-front.jpg", contentType: "image/jpeg" })
      .attach("idPhoto", Buffer.from("not an image"), { filename: "national-id-back.jpg", contentType: "image/jpeg" });

    expect(response.status).toBe(400);
    expect(mockDriverUpdate).not.toHaveBeenCalled();
    expect(mockStoreFile).not.toHaveBeenCalled();
  });

  it("authorizes retrieval of a back photo stored in a JSON URL list", async () => {
    mockDriverFindUnique.mockResolvedValue({
      userId: driverUserId,
      licensePhotoUrl: JSON.stringify([
        `/api/drivers/${driverId}/verification/photos/11111111111111111111111111111111.jpg`,
        `/api/drivers/${driverId}/verification/photos/${validFileName}`,
      ]),
      idPhotoUrl: null,
    });
    mockRetrieveFile.mockResolvedValue({
      fileData: Buffer.from("image"),
      mimeType: "image/jpeg",
      fileName: validFileName,
    });

    const response = await request(app)
      .get(`/api/drivers/${driverId}/verification/photos/${validFileName}`)
      .set("Authorization", "Bearer valid-token");

    expect(response.status).toBe(200);
    expect(mockRetrieveFile).toHaveBeenCalled();
  });

  it("does not reveal a driver's KYC photos to another driver", async () => {
    mockVerifyJwtToken.mockReturnValue({ userId: "other-driver", role: UserRole.DRIVER });
    mockUserFindUnique.mockResolvedValue({
      id: "other-driver",
      role: UserRole.DRIVER,
      accountStatus: AccountStatus.ACTIVE,
    });
    mockDriverFindUnique.mockResolvedValue({
      userId: driverUserId,
      licensePhotoUrl: `/api/drivers/${driverId}/verification/photos/${validFileName}`,
      idPhotoUrl: null,
    });

    const response = await request(app)
      .get(`/api/drivers/${driverId}/verification/photos/${validFileName}`)
      .set("Authorization", "Bearer valid-token");

    expect(response.status).toBe(403);
    expect(mockRetrieveFile).not.toHaveBeenCalled();
  });
});
