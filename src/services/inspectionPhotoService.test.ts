import express from "express";
import fs from "fs";
import path from "path";
import request from "supertest";
import { AccountStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { errorHandler } from "../middleware/errorHandler";
import { AuthRequest } from "../middleware/authMiddleware";
import { AppError } from "../errors/AppError";
import inspectionRoutes from "../routes/inspectionRoutes";
import { serveInspectionPhotoController } from "../controllers/inspectionController";
import { verifyJwtToken } from "./authService";
import { getInspectionPhotoStream, validateMagicBytes } from "./inspectionPhotoService";
import { storageService } from "./storageService";
import * as adminService from "./adminService";

jest.mock("../db", () => ({
  prisma: {
    trip: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn() },
    customerRepresentative: { findFirst: jest.fn() },
    user: { findUnique: jest.fn() },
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
    retrieveFile: jest.fn(),
  },
}));

const mockedPrisma = prisma as jest.Mocked<typeof prisma>;
const mockedVerifyJwtToken = verifyJwtToken as jest.Mock;
const mockedGetInspectionTempDirectory = storageService.getInspectionTempDirectory as jest.Mock;
const mockedCleanupTemporaryFiles = storageService.cleanupTemporaryFiles as jest.Mock;
const mockedStoreFile = storageService.storeFile as jest.Mock;
const mockedRetrieveFile = storageService.retrieveFile as jest.Mock;
const tripId = "11111111-1111-4111-8111-111111111111";
const fileName = "0123456789abcdef0123456789abcdef.jpg";
let testUploadTempDirectory: string;
let cleanupOperations: Promise<unknown>[];

function setTrip({
  customerId = "customer-1",
  driverId = "driver-profile-1",
  representativeId = null,
}: {
  customerId?: string;
  driverId?: string;
  representativeId?: string | null;
} = {}) {
  (mockedPrisma.trip.findUnique as jest.Mock).mockResolvedValue({
    id: tripId,
    customerId,
    driverId,
    transportRequest: {
      customerId,
      authorizedRepresentativeId: representativeId,
    },
  });
}

function currentUser(userId: string, role: UserRole) {
  return { userId, role };
}

const app = express();
app.use("/api", inspectionRoutes);
app.use(errorHandler);

function authenticateCustomerForUpload() {
  mockedVerifyJwtToken.mockReturnValue(currentUser("customer-1", UserRole.CUSTOMER));
  (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
    id: "customer-1",
    role: UserRole.CUSTOMER,
    accountStatus: AccountStatus.ACTIVE,
  });
}

function requestWithJpegFiles(fileCount: number, fileSize: number) {
  const jpegBuffer = Buffer.alloc(fileSize);
  jpegBuffer.set([0xff, 0xd8, 0xff]);

  let uploadRequest = request(app)
    .post(`/api/trips/${tripId}/inspections/photos`)
    .set("Authorization", "Bearer valid-token");

  for (let index = 0; index < fileCount; index += 1) {
    uploadRequest = uploadRequest.attach("files", jpegBuffer, {
      filename: `photo-${index}.jpg`,
      contentType: "image/jpeg",
    });
  }

  return uploadRequest;
}

describe("inspection photo access", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    cleanupOperations = [];
    const testTempRoot = path.resolve("uploads", "tmp", "inspection-photo-tests");
    await fs.promises.mkdir(testTempRoot, { recursive: true });
    testUploadTempDirectory = await fs.promises.mkdtemp(path.join(testTempRoot, "case-"));
    mockedGetInspectionTempDirectory.mockReturnValue(testUploadTempDirectory);
    mockedCleanupTemporaryFiles.mockImplementation(async (filePaths: string[]) => {
      const cleanup = Promise.all(filePaths.map(async (filePath) => {
        await fs.promises.rm(filePath, { force: true });
      })).then(() => undefined);
      cleanupOperations.push(cleanup);
      return cleanup;
    });
    mockedStoreFile.mockImplementation(async (
      tempFilePath: string,
      mimeType: string,
      _originalFileName: string,
      subdirectory: string,
    ) => {
      const stats = await fs.promises.stat(tempFilePath);
      const extension = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/png" ? "png" : "webp";
      const storedFileName = `${path.basename(tempFilePath, ".upload")}.${extension}`;
      const targetDir = path.join(testUploadTempDirectory, "final", subdirectory);
      await fs.promises.mkdir(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, storedFileName);
      await fs.promises.rename(tempFilePath, targetPath);
      return { fileName: storedFileName, filePath: targetPath, mimeType, size: stats.size };
    });
    setTrip();
    mockedRetrieveFile.mockResolvedValue({
      fileData: Buffer.from("photo"),
      mimeType: "image/jpeg",
      fileName,
    });
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "admin-1",
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
    });
  });

  afterEach(async () => {
    await Promise.all(cleanupOperations);
    await fs.promises.rm(testUploadTempDirectory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  it("detects JPEG, PNG, and WebP magic bytes and returns their MIME types", async () => {
    const signatures: Array<{ bytes: Uint8Array; mimeType: string }> = [
      { bytes: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: "image/jpeg" },
      {
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        mimeType: "image/png",
      },
      {
        bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
        mimeType: "image/webp",
      },
    ];

    for (const [index, signature] of signatures.entries()) {
      const filePath = path.join(testUploadTempDirectory, `signature-${index}.bin`);
      await fs.promises.writeFile(filePath, signature.bytes);
      await expect(
        validateMagicBytes(filePath, signature.bytes.length, signature.mimeType),
      ).resolves.toBe(signature.mimeType);
    }

    const jpegPath = path.join(testUploadTempDirectory, "signature-0.bin");
    await expect(validateMagicBytes(jpegPath, 3, "image/png")).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("detects JPEG when the full 12-byte header is available", async () => {
    const jpeg = new Uint8Array(20);
    jpeg.set([0xff, 0xd8, 0xff]);
    const filePath = path.join(testUploadTempDirectory, "jpeg-20.bin");
    await fs.promises.writeFile(filePath, jpeg);

    await expect(validateMagicBytes(filePath, jpeg.length, "image/jpeg")).resolves.toBe("image/jpeg");
  });

  it("detects PNG when the full 12-byte header is available", async () => {
    const png = new Uint8Array(20);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const filePath = path.join(testUploadTempDirectory, "png-20.bin");
    await fs.promises.writeFile(filePath, png);

    await expect(validateMagicBytes(filePath, png.length, "image/png")).resolves.toBe("image/png");
  });

  it("rejects a short RIFF file that cannot contain the WebP signature", async () => {
    const riff = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00]);
    const filePath = path.join(testUploadTempDirectory, "short-riff.bin");
    await fs.promises.writeFile(filePath, riff);

    await expect(validateMagicBytes(filePath, riff.length, "image/webp")).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("rejects anonymous photo requests at the route", async () => {
    const response = await request(app).get(`/api/trips/${tripId}/inspections/photos/${fileName}`);

    expect(response.status).toBe(401);
    expect(mockedRetrieveFile).not.toHaveBeenCalled();
  });

  it("independently rejects a missing user in the photo controller", async () => {
    const req = {
      params: { tripId, fileName },
      user: undefined,
    } as unknown as AuthRequest;
    const next = jest.fn();

    await serveInspectionPhotoController(req, {} as never, next);

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    expect(mockedRetrieveFile).not.toHaveBeenCalled();
  });

  it("allows the owning customer and rejects another customer", async () => {
    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("customer-1", UserRole.CUSTOMER)),
    ).resolves.toEqual({
      fileData: Buffer.from("photo"),
      mimeType: "image/jpeg",
    });

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("customer-2", UserRole.CUSTOMER)),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockedRetrieveFile).toHaveBeenCalledTimes(1);
  });

  it("does not read storage when a customer requests another customer's photo", async () => {
    setTrip({ customerId: "customer-2" });

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("customer-1", UserRole.CUSTOMER)),
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(mockedRetrieveFile).not.toHaveBeenCalled();
  });

  it("allows only the assigned approved driver", async () => {
    (mockedPrisma.driver.findUnique as jest.Mock).mockResolvedValue({
      id: "driver-profile-1",
      verified: true,
      verificationStatus: "APPROVED",
    });

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("driver-user-1", UserRole.DRIVER)),
    ).resolves.toMatchObject({ mimeType: "image/jpeg" });

    (mockedPrisma.driver.findUnique as jest.Mock).mockResolvedValue({
      id: "driver-profile-2",
      verified: true,
      verificationStatus: "APPROVED",
    });
    mockedRetrieveFile.mockClear();

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("driver-user-2", UserRole.DRIVER)),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockedRetrieveFile).not.toHaveBeenCalled();

    (mockedPrisma.driver.findUnique as jest.Mock).mockResolvedValue({
      id: "driver-profile-1",
      verified: false,
      verificationStatus: "PENDING",
    });
    mockedRetrieveFile.mockClear();

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("driver-user-1", UserRole.DRIVER)),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockedRetrieveFile).not.toHaveBeenCalled();
  });

  it("allows only representatives directly assigned or actively linked to the customer", async () => {
    setTrip({ representativeId: "representative-1" });
    await expect(
      getInspectionPhotoStream(
        tripId,
        fileName,
        currentUser("representative-1", UserRole.AUTHORIZED_REPRESENTATIVE),
      ),
    ).resolves.toMatchObject({ mimeType: "image/jpeg" });

    setTrip();
    (mockedPrisma.customerRepresentative.findFirst as jest.Mock).mockResolvedValue({
      customerId: "customer-1",
      representativeId: "representative-2",
      status: "ACTIVE",
      revokedAt: null,
    });
    await expect(
      getInspectionPhotoStream(
        tripId,
        fileName,
        currentUser("representative-2", UserRole.AUTHORIZED_REPRESENTATIVE),
      ),
    ).resolves.toMatchObject({ mimeType: "image/jpeg" });

    (mockedPrisma.customerRepresentative.findFirst as jest.Mock).mockResolvedValue(null);
    mockedRetrieveFile.mockClear();
    await expect(
      getInspectionPhotoStream(
        tripId,
        fileName,
        currentUser("representative-3", UserRole.AUTHORIZED_REPRESENTATIVE),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockedRetrieveFile).not.toHaveBeenCalled();
  });

  it("requires active administrator trip-oversight authorization", async () => {
    const capabilityCheck = jest.spyOn(adminService, "assertAdminCapability");
    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("admin-1", UserRole.ADMIN)),
    ).resolves.toMatchObject({ mimeType: "image/jpeg" });

    expect(mockedPrisma.user.findUnique).toHaveBeenCalledWith({ where: { id: "admin-1" } });
    expect(capabilityCheck).toHaveBeenCalledWith(
      currentUser("admin-1", UserRole.ADMIN),
      "TRIP_OVERSIGHT",
    );

    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "admin-1",
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.SUSPENDED,
    });
    mockedRetrieveFile.mockClear();

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("admin-1", UserRole.ADMIN)),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockedRetrieveFile).not.toHaveBeenCalled();
    capabilityCheck.mockRestore();
  });

  it("does not read storage when trip-oversight authorization is denied", async () => {
    const capabilityCheck = jest.spyOn(adminService, "assertAdminCapability")
      .mockRejectedValueOnce(new AppError("Forbidden", 403));

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("admin-1", UserRole.ADMIN)),
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(capabilityCheck).toHaveBeenCalledWith(
      currentUser("admin-1", UserRole.ADMIN),
      "TRIP_OVERSIGHT",
    );
    expect(mockedRetrieveFile).not.toHaveBeenCalled();
    capabilityCheck.mockRestore();
  });

  it("rejects invalid trip IDs and traversal-style or malformed filenames", async () => {
    const customer = currentUser("customer-1", UserRole.CUSTOMER);

    await expect(getInspectionPhotoStream("../outside", fileName, customer)).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(getInspectionPhotoStream("not-a-uuid", fileName, customer)).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(getInspectionPhotoStream(tripId, "../outside.jpg", customer)).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(getInspectionPhotoStream(tripId, "..\\outside.jpg", customer)).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(getInspectionPhotoStream(tripId, "other-file.txt", customer)).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(
      getInspectionPhotoStream(tripId, "0123456789abcdef0123456789abcdef.svg", customer),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mockedRetrieveFile).not.toHaveBeenCalled();
  });

  it("returns not found when the photo file is missing", async () => {
    mockedRetrieveFile.mockRejectedValue(new AppError("File not found", 404));

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("customer-1", UserRole.CUSTOMER)),
    ).rejects.toMatchObject({
      statusCode: 404,
      message: "File not found",
    });
    expect(mockedRetrieveFile).toHaveBeenCalledTimes(1);
  });

  it("does not expose storage failure details", async () => {
    mockedRetrieveFile.mockRejectedValue(new Error("storage backend unavailable"));
    const errorLog = jest.spyOn(console, "error").mockImplementation();

    await expect(
      getInspectionPhotoStream(tripId, fileName, currentUser("customer-1", UserRole.CUSTOMER)),
    ).rejects.toMatchObject({
      statusCode: 500,
      message: "Unable to retrieve inspection photo",
    });
    errorLog.mockRestore();
  });

  it("returns photo responses with private, non-cacheable headers", async () => {
    mockedVerifyJwtToken.mockReturnValue(currentUser("customer-1", UserRole.CUSTOMER));

    const response = await request(app)
      .get(`/api/trips/${tripId}/inspections/photos/${fileName}`)
      .set("Authorization", "Bearer valid-token");

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });

  it("stores a valid JPEG upload and returns its MIME type", async () => {
    const jpegBuffer = Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//9k=",
      "base64",
    );
    mockedVerifyJwtToken.mockReturnValue(currentUser("customer-1", UserRole.CUSTOMER));
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "customer-1",
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
    });
    const response = await request(app)
      .post(`/api/trips/${tripId}/inspections/photos`)
      .set("Authorization", "Bearer valid-token")
      .attach("files", jpegBuffer, { filename: "photo.jpg", contentType: "image/jpeg" });

    expect(response.status).toBe(200);
    expect(mockedStoreFile).toHaveBeenCalledWith(
      expect.stringContaining(testUploadTempDirectory),
      "image/jpeg",
      "photo.jpg",
      `inspections/${tripId}`,
    );
    expect(response.body.data[0].mimeType).toBe("image/jpeg");
  });

  it("rejects text content declared as JPEG before storing it", async () => {
    mockedVerifyJwtToken.mockReturnValue(currentUser("customer-1", UserRole.CUSTOMER));
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "customer-1",
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
    });

    const response = await request(app)
      .post(`/api/trips/${tripId}/inspections/photos`)
      .set("Authorization", "Bearer valid-token")
      .attach("files", Buffer.from("This is not an image"), {
        filename: "fake.jpg",
        contentType: "image/jpeg",
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain("Unsupported file type");
    expect(mockedStoreFile).not.toHaveBeenCalled();
    expect(mockedCleanupTemporaryFiles).toHaveBeenCalledTimes(1);
  });

  it("accepts three 4 MiB files under the 20 MiB aggregate limit", async () => {
    authenticateCustomerForUpload();
    const response = await requestWithJpegFiles(3, 4 * 1024 * 1024);

    expect(response.status).toBe(200);
    expect(mockedStoreFile).toHaveBeenCalledTimes(3);
  }, 30000);

  it("rejects six 4 MiB files over the 20 MiB aggregate limit", async () => {
    authenticateCustomerForUpload();

    const response = await requestWithJpegFiles(6, 4 * 1024 * 1024);

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Total upload size exceeds maximum allowed (20 MB)");
    expect(mockedStoreFile).not.toHaveBeenCalled();
    expect(mockedCleanupTemporaryFiles).toHaveBeenCalledTimes(1);
  }, 30000);

  it("returns 400 and cleans completed files when Multer rejects an oversized file", async () => {
    authenticateCustomerForUpload();
    const oversizedJpeg = Buffer.alloc(5 * 1024 * 1024 + 1);
    oversizedJpeg.set([0xff, 0xd8, 0xff]);

    const response = await request(app)
      .post(`/api/trips/${tripId}/inspections/photos`)
      .set("Authorization", "Bearer valid-token")
      .attach("files", Buffer.from([0xff, 0xd8, 0xff]), {
        filename: "first.jpg",
        contentType: "image/jpeg",
      })
      .attach("files", oversizedJpeg, {
        filename: "oversized.jpg",
        contentType: "image/jpeg",
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain("File too large");
    expect(mockedStoreFile).not.toHaveBeenCalled();
    expect(mockedCleanupTemporaryFiles).toHaveBeenCalledTimes(1);
  });

  it("rejects multipart array field indexes above the configured limit", async () => {
    authenticateCustomerForUpload();

    const response = await request(app)
      .post(`/api/trips/${tripId}/inspections/photos`)
      .set("Authorization", "Bearer valid-token")
      .field("items[11]", "value");

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Field name array index too large");
  });

  it("returns the upload error without waiting for temporary-file cleanup", async () => {
    authenticateCustomerForUpload();
    mockedCleanupTemporaryFiles.mockReturnValueOnce(new Promise<void>(() => {}));

    const response = await request(app)
      .post(`/api/trips/${tripId}/inspections/photos`)
      .set("Authorization", "Bearer valid-token")
      .attach("files", Buffer.from("not an image"), {
        filename: "fake.jpg",
        contentType: "image/jpeg",
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain("Unsupported file type");
  });
});
