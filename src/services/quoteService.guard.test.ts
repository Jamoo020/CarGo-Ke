import { DriverVerificationStatus, TripStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { createDriverQuote } from "./quoteService";

jest.mock("../db", () => ({
  prisma: {
    transportRequest: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn() },
  },
}));

const mockTransportRequestFindUnique = prisma.transportRequest.findUnique as jest.Mock;
const mockDriverFindUnique = prisma.driver.findUnique as jest.Mock;

describe("driver quote verification guard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTransportRequestFindUnique.mockResolvedValue({
      id: "request-1",
      status: TripStatus.REQUESTED,
    });
    mockDriverFindUnique.mockResolvedValue({
      id: "driver-1",
      userId: "driver-user",
      verified: true,
      verificationStatus: DriverVerificationStatus.PENDING,
      user: { id: "driver-user" },
    });
  });

  it("blocks quote submission unless the driver is verified and approved", async () => {
    await expect(
      createDriverQuote("request-1", { amount: 100 }, { userId: "driver-user", role: UserRole.DRIVER }),
    ).rejects.toThrow("Your account is pending verification. You cannot submit quotes yet.");
  });
});
