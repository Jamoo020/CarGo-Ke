import { PaymentAttemptStatus, PaymentStatus, TripStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { confirmTripPayment } from "./paymentService";

jest.mock("../db", () => ({
  prisma: {
    payment: { findUnique: jest.fn() },
    paymentAttempt: { findUnique: jest.fn() },
    cancellation: { findUnique: jest.fn() },
    trip: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("../config", () => ({
  config: {
    environment: "development",
    paymentMode: "mock",
    paymentProviderCurrency: "KES",
  },
}));
jest.mock("./walletService", () => ({
  initializeTripWalletTx: jest.fn(),
}));

describe("explicit non-production payment simulation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("allows an authorized customer to use manual confirmation only in mock mode", async () => {
    const trip = {
      id: "trip-1",
      customerId: "customer-1",
      status: TripStatus.PAYMENT_PENDING,
      transportRequestId: "request-1",
      driverFee: 1000,
      fuelBudget: 200,
      transportRequest: {
        customerId: "customer-1",
        authorizedRepresentativeId: null,
      },
    };
    const confirmedPayment = {
      id: "payment-1",
      tripId: "trip-1",
      amount: 1250,
      status: PaymentStatus.CONFIRMED,
      providerReference: "attempt-ref-1",
      trip: { ...trip, status: TripStatus.BOOKED },
    };
    const attempt = {
      id: "attempt-1",
      paymentId: "payment-1",
      tripId: "trip-1",
      amount: 1250,
      status: PaymentAttemptStatus.PENDING,
      providerReference: "attempt-ref-1",
      providerCallbackReference: null,
      failureReason: null,
      payment: {
        ...confirmedPayment,
        status: PaymentStatus.PENDING,
        trip,
      },
    };
    const tx = {
      cancellation: { findUnique: jest.fn().mockResolvedValue(null) },
      paymentAttempt: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      payment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue(confirmedPayment),
      },
      trip: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      transportRequest: { update: jest.fn().mockResolvedValue({}) },
      ledgerEntry: { create: jest.fn().mockResolvedValue({}) },
    };
    (prisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    (prisma.trip.findUnique as jest.Mock).mockResolvedValue(trip);
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    await expect(
      confirmTripPayment("payment-1", { providerReference: "attempt-ref-1" }, {
        userId: "customer-1",
        role: UserRole.CUSTOMER,
      }),
    ).resolves.toMatchObject({ status: PaymentStatus.CONFIRMED });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.payment.updateMany).toHaveBeenCalledTimes(1);
  });
});
