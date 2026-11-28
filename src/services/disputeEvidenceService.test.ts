import { DisputeStatus, Prisma, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { ADMIN_CAPABILITIES, assertAdminCapability } from "./adminService";
import { storageService } from "./storageService";
import {
  getDisputeEvidenceStream,
  uploadDisputeEvidence,
} from "./disputeEvidenceService";

jest.mock("../db", () => ({
  prisma: {
    dispute: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock("./authorizationService", () => ({
  verifyTripParticipation: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("./adminService", () => ({
  ADMIN_CAPABILITIES: { DISPUTE_MANAGEMENT: "DISPUTE_MANAGEMENT" },
  assertAdminCapability: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("./storageService", () => ({
  storageService: {
    storeFile: jest.fn(),
    deleteFile: jest.fn(),
    retrieveFile: jest.fn(),
    cleanupTemporaryFiles: jest.fn(),
  },
}));

const disputeId = "dispute-1";
const tripId = "trip-1";
const fileName = "0123456789abcdef0123456789abcdef.jpg";
const customer = { userId: "customer-1", role: UserRole.CUSTOMER };
const uploadedFile = {
  path: "uploads/tmp/photo.upload",
  size: 1024,
  mimetype: "image/jpeg",
  originalname: "evidence.jpg",
} as Express.Multer.File;
const findDispute = prisma.dispute.findUnique as jest.Mock;
const transaction = prisma.$transaction as jest.Mock;
const storeFile = storageService.storeFile as jest.Mock;
const deleteFile = storageService.deleteFile as jest.Mock;
const retrieveFile = storageService.retrieveFile as jest.Mock;

describe("dispute evidence", () => {
  const baseDispute = {
    id: disputeId,
    tripId,
    status: DisputeStatus.OPEN,
    evidenceUrls: ["https://legacy.example/evidence.jpg"],
  };
  const tx = {
    dispute: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    findDispute.mockResolvedValue(baseDispute);
    tx.dispute.findUnique.mockResolvedValue(baseDispute);
    tx.dispute.update.mockImplementation(async ({ data }) => ({ ...baseDispute, ...data }));
    transaction.mockImplementation(async (callback) => callback(tx));
    storeFile.mockResolvedValue({
      fileName,
      filePath: `uploads/disputes/${disputeId}/${fileName}`,
      mimeType: "image/jpeg",
      size: 1024,
    });
    retrieveFile.mockResolvedValue({
      fileData: Buffer.from("image"),
      mimeType: "image/jpeg",
      fileName,
    });
  });

  it("appends an uploaded image in a serializable transaction", async () => {
    const result = await uploadDisputeEvidence(disputeId, uploadedFile, customer);

    expect(storeFile).toHaveBeenCalledWith(
      uploadedFile.path,
      uploadedFile.mimetype,
      uploadedFile.originalname,
      `disputes/${disputeId}`,
    );
    expect(tx.dispute.update).toHaveBeenCalledWith({
      where: { id: disputeId },
      data: {
        evidenceUrls: [
          "https://legacy.example/evidence.jpg",
          `/api/disputes/${disputeId}/evidence/${fileName}`,
        ],
      },
    });
    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    expect(result.evidenceUrls).toEqual([
      "https://legacy.example/evidence.jpg",
      `/api/disputes/${disputeId}/evidence/${fileName}`,
    ]);
  });

  it("rejects uploads after the dispute has been resolved", async () => {
    findDispute.mockResolvedValue({ ...baseDispute, status: DisputeStatus.RESOLVED });

    await expect(uploadDisputeEvidence(disputeId, uploadedFile, customer))
      .rejects.toMatchObject({ statusCode: 409 });

    expect(storeFile).not.toHaveBeenCalled();
  });

  it("does not serve a filename that is not listed as dispute evidence", async () => {
    await expect(getDisputeEvidenceStream(disputeId, fileName, customer))
      .rejects.toMatchObject({ statusCode: 404 });

    expect(retrieveFile).not.toHaveBeenCalled();
  });

  it("requires dispute management capability before serving evidence to admins", async () => {
    findDispute.mockResolvedValue({
      ...baseDispute,
      evidenceUrls: [`/api/disputes/${disputeId}/evidence/${fileName}`],
    });
    const admin = { userId: "admin-1", role: UserRole.ADMIN };

    const result = await getDisputeEvidenceStream(disputeId, fileName, admin);

    expect(assertAdminCapability).toHaveBeenCalledWith(admin, ADMIN_CAPABILITIES.DISPUTE_MANAGEMENT);
    expect(result.fileName).toBe(fileName);
  });

  it("cleans up a stored file if the database append fails", async () => {
    tx.dispute.update.mockRejectedValue(new Error("database write failed"));

    await expect(uploadDisputeEvidence(disputeId, uploadedFile, customer))
      .rejects.toThrow("database write failed");

    expect(deleteFile).toHaveBeenCalledWith(`uploads/disputes/${disputeId}/${fileName}`);
  });
});
