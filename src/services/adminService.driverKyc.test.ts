import { AccountStatus, DriverVerificationStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { approveDriverAdmin } from "./adminService";

jest.mock("../db", () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("./adminAuditService", () => ({
  createAdminAuditLog: jest.fn(),
}));

const mockUserFindUnique = prisma.user.findUnique as jest.Mock;
const mockDriverFindUnique = prisma.driver.findUnique as jest.Mock;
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
});
