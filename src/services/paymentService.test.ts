import { PaymentAttemptStatus, PaymentStatus, TripStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { createTripPayment, resolveMockPaymentStatus } from "./paymentService";

jest.mock("../db", () => ({
  prisma: {
    payment: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    paymentAttempt: {
      create: jest.fn(),
      update: jest.fn(),
    },
    trip: { findUnique: jest.fn() },
    customerRepresentative: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}));

const customer = { userId: "user-1", role: UserRole.CUSTOMER };
const trip = {
  id: "trip-1",
  customerId: "user-1",
  status: TripStatus.PAYMENT_PENDING,
  bookingAmount: 1000,
  transportRequest: { customerId: "user-1", authorizedRepresentativeId: null },
};

describe("resolveMockPaymentStatus", () => {
  it("marks mock failures as failed", () => {
    expect(resolveMockPaymentStatus("mock_fail_123")).toBe(PaymentStatus.FAILED);
  });

  it("marks standard mock references as confirmed", () => {
    expect(resolveMockPaymentStatus("mock_123")).toBe(PaymentStatus.CONFIRMED);
    expect(resolveMockPaymentStatus("card_123")).toBe(PaymentStatus.CONFIRMED);
  });
});

describe("createTripPayment", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.trip.findUnique as jest.Mock).mockResolvedValue(trip);
  });

  it("returns an existing pending payment and attempt", async () => {
    const attempt = {
      id: "attempt-1",
      paymentId: "payment-1",
      tripId: "trip-1",
      amount: 1000,
      status: PaymentAttemptStatus.PENDING,
      providerReference: "attempt-ref-1",
    };
    const payment = {
      id: "payment-1",
      tripId: "trip-1",
      customerId: "user-1",
      amount: 1000,
      status: PaymentStatus.PENDING,
      providerReference: "attempt-ref-1",
      attempts: [attempt],
    };
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue(payment);

    const { attempts: _attempts, ...expectedPayment } = payment;
    await expect(createTripPayment("trip-1", customer)).resolves.toEqual({
      payment: expectedPayment,
      attempt,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("repairs a legacy pending attempt with a null provider reference", async () => {
    const attempt = {
      id: "attempt-legacy",
      paymentId: "payment-1",
      tripId: "trip-1",
      amount: 1000,
      status: PaymentAttemptStatus.PENDING,
      providerReference: null,
    };
    const payment = {
      id: "payment-1",
      tripId: "trip-1",
      customerId: "user-1",
      amount: 1000,
      status: PaymentStatus.PENDING,
      providerReference: null,
      attempts: [attempt],
    };
    const updatedPayment = { ...payment, providerReference: expect.any(String) };
    const updatedAttempt = { ...attempt, providerReference: expect.any(String) };
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue(payment);
    const tx = {
      payment: { update: jest.fn().mockImplementation(({ data }) => ({ ...updatedPayment, ...data })) },
      paymentAttempt: { update: jest.fn().mockImplementation(({ data }) => ({ ...updatedAttempt, ...data })) },
    };
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    const result = await createTripPayment("trip-1", customer);

    expect(result.payment.providerReference).toEqual(expect.any(String));
    expect(result.attempt.providerReference).toBe(result.payment.providerReference);
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: { providerReference: result.payment.providerReference },
    });
    expect(tx.paymentAttempt.update).toHaveBeenCalledWith({
      where: { id: "attempt-legacy" },
      data: { providerReference: result.attempt.providerReference },
    });
  });

  it("creates a fresh pending attempt when retrying a failed payment", async () => {
    const failedPayment = {
      id: "payment-1",
      tripId: "trip-1",
      customerId: "user-1",
      amount: 900,
      status: PaymentStatus.FAILED,
      providerReference: "old-ref",
      attempts: [],
    };
    const tx = {
      payment: { update: jest.fn().mockImplementation(({ data }) => ({ ...failedPayment, ...data })) },
      paymentAttempt: { create: jest.fn().mockImplementation(({ data }) => ({ id: "attempt-2", ...data })) },
    };
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue(failedPayment);
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    const result = await createTripPayment("trip-1", customer);

    expect(result.payment.status).toBe(PaymentStatus.PENDING);
    expect(result.attempt.status).toBe(PaymentAttemptStatus.PENDING);
    expect(result.attempt.providerReference).toEqual(expect.any(String));
    expect(result.payment.providerReference).toBe(result.attempt.providerReference);
    expect(tx.paymentAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tripId: "trip-1",
        paymentId: "payment-1",
        status: PaymentAttemptStatus.PENDING,
        providerReference: result.attempt.providerReference,
      }),
    });
  });

  it("creates the canonical payment and its first attempt atomically", async () => {
    const createdPayment = {
      id: "payment-1",
      tripId: "trip-1",
      customerId: "user-1",
      amount: 1000,
      status: PaymentStatus.PENDING,
    };
    const tx = {
      payment: { create: jest.fn().mockImplementation(({ data }) => ({ ...createdPayment, ...data })) },
      paymentAttempt: { create: jest.fn().mockImplementation(({ data }) => ({ id: "attempt-1", ...data })) },
    };
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    const result = await createTripPayment("trip-1", customer);

    expect(result.payment).toMatchObject(createdPayment);
    expect(result.attempt.status).toBe(PaymentAttemptStatus.PENDING);
    expect(result.attempt.providerReference).toEqual(expect.any(String));
    expect(result.attempt.providerReference).toBe(result.payment.providerReference);
    expect(tx.paymentAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ paymentId: "payment-1", tripId: "trip-1" }),
    });
  });
});
