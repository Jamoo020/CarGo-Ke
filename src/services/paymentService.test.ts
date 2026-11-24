import {
  LedgerDirection,
  LedgerEventType,
  MpesaInitiationStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  TripStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "../db";
import {
  createTripPayment,
  processProviderPaymentCallback,
  resolveMockPaymentStatus,
} from "./paymentService";
import { config } from "../config";
import { initiateStkPush } from "./darajaClient";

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
      updateMany: jest.fn(),
      findUnique: jest.fn(),
    },
    cancellation: { findUnique: jest.fn() },
    trip: { findUnique: jest.fn() },
    customerRepresentative: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("./walletService", () => ({
  initializeTripWalletTx: jest.fn().mockResolvedValue({ id: "trip-wallet-1" }),
}));

jest.mock("./darajaClient", () => ({
  initiateStkPush: jest.fn(),
  normalizeMpesaPhoneNumber: jest.fn((phone: string) => {
    const digits = phone.replace(/\D/g, "");
    return digits.startsWith("0") ? `254${digits.slice(1)}` : digits;
  }),
  queryStkPushStatus: jest.fn(),
  roundMpesaAmount: jest.fn((amount: number) => Math.round(amount)),
}));

const customer = { userId: "user-1", role: UserRole.CUSTOMER };
const paymentPayload = { payerPhone: "0712345678" };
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
    (prisma.cancellation.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.paymentAttempt.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (initiateStkPush as jest.Mock).mockImplementation(async ({ amount }: { amount: number }) => ({
      amount: Math.round(amount),
      checkoutRequestId: "checkout-1",
      merchantRequestId: "merchant-1",
      responseCode: "0",
      responseDescription: "Accepted",
    }));
  });

  it("returns an existing pending payment and attempt", async () => {
    const attempt = {
      id: "attempt-1",
      paymentId: "payment-1",
      tripId: "trip-1",
      amount: 1000,
      status: PaymentAttemptStatus.PENDING,
      providerReference: "attempt-ref-1",
      mpesaInitiationStatus: MpesaInitiationStatus.NOT_STARTED,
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
    const result = await createTripPayment("trip-1", customer, paymentPayload);
    expect(result.payment).toEqual(expectedPayment);
    expect(result.attempt).toMatchObject({
      ...attempt,
      mpesaCheckoutRequestId: "checkout-1",
      mpesaMerchantRequestId: "merchant-1",
      mpesaAmount: 1000,
      payerPhone: "254712345678",
      mpesaInitiationStatus: MpesaInitiationStatus.SUBMITTED,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(initiateStkPush).toHaveBeenCalledWith(expect.objectContaining({
      amount: 1000,
      phoneNumber: "254712345678",
    }));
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
      cancellation: { findUnique: jest.fn().mockResolvedValue(null) },
      payment: { update: jest.fn().mockImplementation(({ data }) => ({ ...updatedPayment, ...data })) },
      paymentAttempt: { update: jest.fn().mockImplementation(({ data }) => ({ ...updatedAttempt, ...data })) },
    };
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    const result = await createTripPayment("trip-1", customer, paymentPayload);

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
      cancellation: { findUnique: jest.fn().mockResolvedValue(null) },
      payment: { update: jest.fn().mockImplementation(({ data }) => ({ ...failedPayment, ...data })) },
      paymentAttempt: { create: jest.fn().mockImplementation(({ data }) => ({ id: "attempt-2", ...data })) },
    };
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue(failedPayment);
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    const result = await createTripPayment("trip-1", customer, paymentPayload);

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
      cancellation: { findUnique: jest.fn().mockResolvedValue(null) },
      payment: { create: jest.fn().mockImplementation(({ data }) => ({ ...createdPayment, ...data })) },
      paymentAttempt: { create: jest.fn().mockImplementation(({ data }) => ({ id: "attempt-1", ...data })) },
    };
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    const result = await createTripPayment("trip-1", customer, paymentPayload);

    expect(result.payment).toMatchObject(createdPayment);
    expect(result.attempt.status).toBe(PaymentAttemptStatus.PENDING);
    expect(result.attempt.providerReference).toEqual(expect.any(String));
    expect(result.attempt.providerReference).toBe(result.payment.providerReference);
    expect(tx.paymentAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ paymentId: "payment-1", tripId: "trip-1" }),
    });
  });

  it("does not create a payment attempt while a cancellation is pending", async () => {
    (prisma.cancellation.findUnique as jest.Mock).mockResolvedValue({ id: "cancellation-1" });

    await expect(createTripPayment("trip-1", customer, paymentPayload)).rejects.toMatchObject({ statusCode: 409 });

    expect(prisma.payment.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("payment callbacks during cancellation review", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("does not confirm payment or advance a trip while cancellation is pending", async () => {
    const attempt = {
      id: "attempt-1",
      tripId: "trip-1",
      paymentId: "payment-1",
      amount: 1000,
      status: PaymentAttemptStatus.PENDING,
      providerReference: "provider-ref-1",
      payment: {
        id: "payment-1",
        tripId: "trip-1",
        amount: 1000,
        status: PaymentStatus.PENDING,
        providerReference: "provider-ref-1",
        trip: { ...trip, status: TripStatus.PAYMENT_PENDING },
      },
    };
    (prisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    const tx = {
      cancellation: { findUnique: jest.fn().mockResolvedValue({ id: "cancellation-1" }) },
      paymentAttempt: { updateMany: jest.fn() },
      payment: { updateMany: jest.fn() },
      trip: { updateMany: jest.fn() },
      transportRequest: { update: jest.fn() },
      tripWallet: { findUnique: jest.fn() },
    };
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    await expect(processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1000,
      currency: config.paymentProviderCurrency,
      status: "confirmed",
    })).rejects.toMatchObject({ statusCode: 409 });

    expect(tx.cancellation.findUnique).toHaveBeenCalledWith({
      where: { pendingTripId: "trip-1" },
      select: { id: true },
    });
    expect(tx.paymentAttempt.updateMany).not.toHaveBeenCalled();
    expect(tx.trip.updateMany).not.toHaveBeenCalled();
  });

  it("writes payment-received and CarGo-fee ledger entries on confirmation", async () => {
    const paymentTrip = {
      id: "trip-1",
      transportRequestId: "request-1",
      customerId: "user-1",
      status: TripStatus.PAYMENT_PENDING,
      bookingAmount: 1819.8,
      driverFee: 1500.5,
      fuelBudget: 200.25,
    };
    const attempt = {
      id: "attempt-1",
      tripId: paymentTrip.id,
      paymentId: "payment-1",
      amount: 1819.8,
      status: PaymentAttemptStatus.PENDING,
      providerReference: "provider-ref-1",
      payment: {
        id: "payment-1",
        tripId: paymentTrip.id,
        amount: 1819.8,
        status: PaymentStatus.PENDING,
        providerReference: "provider-ref-1",
        providerCallbackReference: null,
        trip: paymentTrip,
      },
    };
    const tx = {
      cancellation: { findUnique: jest.fn().mockResolvedValue(null) },
      paymentAttempt: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      payment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({
          ...attempt.payment,
          status: PaymentStatus.CONFIRMED,
          trip: { ...paymentTrip, status: TripStatus.BOOKED },
        }),
      },
      trip: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      transportRequest: { update: jest.fn().mockResolvedValue({}) },
      ledgerEntry: { create: jest.fn().mockResolvedValue({}) },
    };
    (prisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    (prisma.$transaction as jest.Mock).mockImplementation((callback) => callback(tx));

    await processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1819.8,
      currency: config.paymentProviderCurrency,
      status: "paid",
    });

    expect(tx.ledgerEntry.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        tripId: "trip-1",
        eventType: LedgerEventType.PAYMENT_RECEIVED,
        amountCents: 181980,
        direction: LedgerDirection.INFLOW,
        referenceId: "payment-1",
        idempotencyKey: "payment:payment-1:received",
      }),
    });
    expect(tx.ledgerEntry.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        tripId: "trip-1",
        eventType: LedgerEventType.CARGO_FEE_COLLECTED,
        amountCents: 11905,
        direction: LedgerDirection.OUTFLOW,
        referenceId: "payment-1",
        idempotencyKey: "payment:payment-1:cargo-fee",
      }),
    });
  });
});
