import { UserRole } from "@prisma/client";
import { prisma } from "../db";
import { listQuotesForTransportRequest } from "./quoteService";

jest.mock("../db", () => ({
  prisma: {
    transportRequest: { findUnique: jest.fn() },
    driverQuote: { findMany: jest.fn() },
  },
}));

describe("quote list financial enrichment", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns server-calculated fee and booking amount for each quote", async () => {
    const request = { id: "request-1", customerId: "customer-1" };
    const quote = {
      id: "quote-1",
      transportRequestId: request.id,
      driverId: "driver-1",
      amount: 1500.5,
      fuelBudget: 200.25,
    };
    (prisma.transportRequest.findUnique as jest.Mock).mockResolvedValue(request);
    (prisma.driverQuote.findMany as jest.Mock).mockResolvedValue([quote]);

    const result = await listQuotesForTransportRequest(request.id, {
      userId: request.customerId,
      role: UserRole.CUSTOMER,
    });

    expect(result).toEqual([
      {
        ...quote,
        carGoFee: 119.05,
        bookingAmount: 1819.8,
      },
    ]);
  });
});
