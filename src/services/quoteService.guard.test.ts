import { DriverVerificationStatus, TripStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { createDriverQuote } from "./quoteService";
import { sendNewQuoteEmail } from "./emailService";

jest.mock("../db", () => ({
  prisma: {
    transportRequest: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn() },
    driverQuote: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("./emailService", () => ({
  sendNewQuoteEmail: jest.fn().mockResolvedValue(undefined),
}));

const mockTransportRequestFindUnique = prisma.transportRequest.findUnique as jest.Mock;
const mockDriverFindUnique = prisma.driver.findUnique as jest.Mock;
const mockDriverQuoteFindFirst = prisma.driverQuote.findFirst as jest.Mock;
const mockTransaction = prisma.$transaction as jest.Mock;
const mockSendNewQuoteEmail = sendNewQuoteEmail as jest.Mock;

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

  it("notifies the customer after the quote transaction commits", async () => {
    let transactionCommitted = false;
    const tx = {
      driverQuote: { create: jest.fn().mockResolvedValue({ id: "quote-1" }) },
      transportRequest: { update: jest.fn().mockResolvedValue({}) },
    };
    mockTransportRequestFindUnique.mockResolvedValue({
      id: "request-1",
      status: TripStatus.REQUESTED,
      customer: { email: "customer@example.test" },
    });
    mockDriverFindUnique.mockResolvedValue({
      id: "driver-1",
      verified: true,
      verificationStatus: DriverVerificationStatus.APPROVED,
      user: { id: "driver-user", fullName: "Driver", role: UserRole.DRIVER },
    });
    mockDriverQuoteFindFirst.mockResolvedValue(null);
    mockTransaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) => {
      const result = await callback(tx);
      transactionCommitted = true;
      return result;
    });
    mockSendNewQuoteEmail.mockImplementation(async () => {
      expect(transactionCommitted).toBe(true);
    });

    await createDriverQuote(
      "request-1",
      { amount: 100 },
      { userId: "driver-user", role: UserRole.DRIVER },
    );

    expect(mockTransportRequestFindUnique).toHaveBeenCalledWith({
      where: { id: "request-1" },
      include: { customer: { select: { email: true } } },
    });
    expect(mockSendNewQuoteEmail).toHaveBeenCalledWith("customer@example.test", "request-1");
  });
});
