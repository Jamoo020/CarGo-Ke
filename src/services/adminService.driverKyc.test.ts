import { AccountStatus, DriverVerificationStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { approveDriverAdmin } from "./adminService";
import { sendKycApprovedEmail } from "./emailService";

jest.mock("../db", () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("./emailService", () => ({
  sendKycApprovedEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("./adminAuditService", () => ({
  createAdminAuditLog: jest.fn(),
}));

const mockUserFindUnique = prisma.user.findUnique as jest.Mock;
const mockDriverFindUnique = prisma.driver.findUnique as jest.Mock;
const mockDriverUpdate = prisma.driver.update as jest.Mock;
const mockTransaction = prisma.$transaction as jest.Mock;

describe("driver KYC approval guard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUserFindUnique.mockResolvedValue({
      id: "admin-1",
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
    });
    mockDriverFindUnique.mockResolvedValue({
      id: "driver-1",
      verificationStatus: DriverVerificationStatus.PENDING,
      nationalId: null,
      licenseNumber: null,
      licensePhotoUrl: null,
      idPhotoUrl: null,
      user: { id: "driver-user-1" },
    });
  });

  it("refuses approval until all required identity and license documents exist", async () => {
    await expect(
      approveDriverAdmin("driver-1", {}, { userId: "admin-1", role: UserRole.ADMIN }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("does not treat empty JSON photo arrays as submitted documents", async () => {
    mockDriverFindUnique.mockResolvedValue({
      id: "driver-1",
      verificationStatus: DriverVerificationStatus.PENDING,
      nationalId: "12345678",
      licenseNumber: "DL-123",
      licensePhotoUrl: "[]",
      idPhotoUrl: "[]",
      user: { id: "driver-user-1" },
    });

    await expect(
      approveDriverAdmin("driver-1", {}, { userId: "admin-1", role: UserRole.ADMIN }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("sends the KYC approval email only after the approval transaction commits", async () => {
    const driver = {
      id: "driver-1",
      verificationStatus: DriverVerificationStatus.PENDING,
      nationalId: "12345678",
      licenseNumber: "DL-123",
      licensePhotoUrl: "/license.jpg",
      idPhotoUrl: "/id.jpg",
      user: { id: "driver-user-1", email: "driver@example.test", fullName: "Alex Driver" },
    };
    const approvedDriver = {
      ...driver,
      verificationStatus: DriverVerificationStatus.APPROVED,
      verified: true,
    };
    let transactionCommitted = false;
    mockDriverFindUnique.mockResolvedValue(driver);
    mockDriverUpdate.mockResolvedValue(approvedDriver);
    mockTransaction.mockImplementation(async (callback: (tx: typeof prisma) => Promise<unknown>) => {
      const result = await callback(prisma);
      transactionCommitted = true;
      return result;
    });
    (sendKycApprovedEmail as jest.Mock).mockImplementation(async () => {
      expect(transactionCommitted).toBe(true);
    });

    await approveDriverAdmin("driver-1", {}, { userId: "admin-1", role: UserRole.ADMIN });

    expect(sendKycApprovedEmail).toHaveBeenCalledWith("driver@example.test", "Alex Driver");
  });
});
