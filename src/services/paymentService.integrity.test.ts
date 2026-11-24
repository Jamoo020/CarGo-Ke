import {
  LedgerDirection,
  LedgerEventType,
  MpesaInitiationStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  TripStatus,
} from "@prisma/client";
import { prisma } from "../db";
import { handleMpesaCallback, processProviderPaymentCallback } from "./paymentService";
import { queryStkPushStatus } from "./darajaClient";

jest.mock("../db", () => ({
  prisma: {
    trip: { updateMany: jest.fn() },
    payment: { updateMany: jest.fn() },
    paymentAttempt: { findUnique: jest.fn() },
    cancellation: { findUnique: jest.fn() },
    transportRequest: { update: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("../config", () => ({
  config: {
    environment: "test",
    paymentMode: "live",
    paymentProviderCurrency: "KES",
  },
}));

jest.mock("./walletService", () => ({
  initializeTripWalletTx: jest.fn().mockResolvedValue({ id: "wallet-1" }),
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

const mockedPrisma = prisma as jest.Mocked<typeof prisma>;

type TestPayment = {
  id: string;
  tripId: string;
  customerId: string;
  amount: number;
  status: PaymentStatus;
  providerReference: string;
  providerCallbackReference: string | null;
  trip: {
    id: string;
    transportRequestId: string;
    status: TripStatus;
    bookingAmount: number;
    driverFee: number;
    fuelBudget: number;
  };
};

type TestAttempt = {
  id: string;
  paymentId: string;
  tripId: string;
  amount: number;
  status: PaymentAttemptStatus;
  providerReference: string;
  providerCallbackReference: string | null;
  failureReason: string | null;
  mpesaCheckoutRequestId?: string | null;
  mpesaMerchantRequestId?: string | null;
  mpesaAmount?: number | null;
  mpesaInitiationStatus?: MpesaInitiationStatus;
  payerPhone?: string | null;
  payment: TestPayment;
};

function createPendingAttempt(
  paymentOverrides: Partial<Omit<TestPayment, "trip">> & { trip?: Partial<TestPayment["trip"]> } = {},
  attemptOverrides: Partial<Omit<TestAttempt, "payment">> = {},
): TestAttempt {
  const { trip: tripOverrides, ...paymentValues } = paymentOverrides;
  const payment: TestPayment = {
    id: "payment-1",
    tripId: "trip-1",
    customerId: "customer-1",
    amount: 1250,
    status: PaymentStatus.PENDING,
    providerReference: "provider-ref-1",
    providerCallbackReference: null,
    ...paymentValues,
    trip: {
      id: "trip-1",
      transportRequestId: "request-1",
      status: TripStatus.PAYMENT_PENDING,
      bookingAmount: 1250,
      driverFee: 1000,
      fuelBudget: 200,
      ...tripOverrides,
    },
  };
  return {
    id: "attempt-1",
    paymentId: payment.id,
    tripId: payment.tripId,
    amount: payment.amount,
    status: PaymentAttemptStatus.PENDING,
    providerReference: payment.providerReference,
    providerCallbackReference: null,
    failureReason: null,
    mpesaCheckoutRequestId: null,
    mpesaMerchantRequestId: null,
    mpesaAmount: null,
    mpesaInitiationStatus: MpesaInitiationStatus.NOT_STARTED,
    payerPhone: null,
    ...attemptOverrides,
    payment,
  };
}

function setupCallbackTransaction(attempt = createPendingAttempt()) {
  let currentPayment = attempt.payment;
  let currentAttemptStatus = attempt.status;
  let currentTripStatus = attempt.payment.trip.status;
  const tx = {
    cancellation: { findUnique: jest.fn().mockResolvedValue(null) },
    paymentAttempt: {
      updateMany: jest.fn(async ({ where, data }: {
        where: { id: string; status: PaymentAttemptStatus };
        data: { status: PaymentAttemptStatus; providerCallbackReference?: string; failureReason?: string | null };
      }) => {
        if (where.id !== attempt.id || where.status !== currentAttemptStatus) return { count: 0 };
        currentAttemptStatus = data.status;
        return { count: 1 };
      }),
    },
    payment: {
      updateMany: jest.fn(async ({ where, data }: {
        where: { id: string; status: PaymentStatus; providerReference: string };
        data: { status: PaymentStatus; providerCallbackReference?: string | null };
      }) => {
        if (
          where.id !== currentPayment.id ||
          where.status !== currentPayment.status ||
          where.providerReference !== currentPayment.providerReference
        ) return { count: 0 };
        currentPayment = { ...currentPayment, ...data };
        return { count: 1 };
      }),
      findUnique: jest.fn(async () => ({
        ...currentPayment,
        trip: { ...currentPayment.trip, status: currentTripStatus },
      })),
    },
    trip: {
      updateMany: jest.fn(async ({ where, data }: {
        where: { id: string; status: TripStatus };
        data: { status: TripStatus };
      }) => {
        if (where.id !== currentPayment.tripId || where.status !== currentTripStatus) return { count: 0 };
        currentTripStatus = data.status;
        return { count: 1 };
      }),
    },
    transportRequest: { update: jest.fn().mockResolvedValue({}) },
    ledgerEntry: { create: jest.fn().mockResolvedValue({}) },
  };
  (mockedPrisma.$transaction as jest.Mock).mockImplementation(
    async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  );
  return { tx, getPayment: () => currentPayment, getTripStatus: () => currentTripStatus };
}

describe("provider payment callbacks", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (queryStkPushStatus as jest.Mock).mockResolvedValue({
      checkoutRequestId: "checkout-1",
      merchantRequestId: "merchant-1",
      resultCode: 0,
    });
  });

  it("confirms the matching attempt and initializes the wallet in the same transaction", async () => {
    const attempt = createPendingAttempt();
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    const harness = setupCallbackTransaction(attempt);

    const result = await processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "paid",
      providerCallbackReference: "callback-1",
      paymentId: "payment-1",
      tripId: "trip-1",
    });

    expect(result.status).toBe(PaymentStatus.CONFIRMED);
    expect(harness.getTripStatus()).toBe(TripStatus.BOOKED);
    expect(harness.tx.paymentAttempt.updateMany).toHaveBeenCalledWith({
      where: { id: "attempt-1", status: PaymentAttemptStatus.PENDING },
      data: {
        status: PaymentAttemptStatus.SUCCESS,
        providerCallbackReference: "callback-1",
        failureReason: null,
      },
    });
    expect(harness.tx.trip.updateMany).toHaveBeenCalledWith({
      where: { id: "trip-1", status: TripStatus.PAYMENT_PENDING },
      data: { status: TripStatus.BOOKED },
    });
    expect(harness.tx.transportRequest.update).toHaveBeenCalledWith({
      where: { id: "request-1" },
      data: { status: TripStatus.BOOKED },
    });
  });

  it("records provider failures on the attempt without wallet side effects", async () => {
    const attempt = createPendingAttempt();
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    const harness = setupCallbackTransaction(attempt);

    const result = await processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "declined",
      providerCallbackReference: "callback-failed-1",
      failureReason: "Provider declined the charge",
    });

    expect(result.status).toBe(PaymentStatus.FAILED);
    expect(harness.tx.paymentAttempt.updateMany).toHaveBeenCalledWith({
      where: { id: "attempt-1", status: PaymentAttemptStatus.PENDING },
      data: {
        status: PaymentAttemptStatus.FAILED,
        providerCallbackReference: "callback-failed-1",
        failureReason: "Provider declined the charge",
      },
    });
    expect(harness.tx.trip.updateMany).not.toHaveBeenCalled();
    expect(harness.tx.transportRequest.update).not.toHaveBeenCalled();
  });

  it("treats an identical confirmed callback as idempotent", async () => {
    const attempt = createPendingAttempt(
      { status: PaymentStatus.CONFIRMED, trip: { status: TripStatus.BOOKED } },
      { status: PaymentAttemptStatus.SUCCESS },
    );
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);

    const result = await processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "success",
    });

    expect(result.status).toBe(PaymentStatus.CONFIRMED);
    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("allows only one concurrent callback to finalize a payment", async () => {
    const attempt = createPendingAttempt();
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    const harness = setupCallbackTransaction(attempt);
    const callback = {
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "paid",
      providerCallbackReference: "callback-1",
    };

    const results = await Promise.allSettled([
      processProviderPaymentCallback(callback),
      processProviderPaymentCallback(callback),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(harness.tx.trip.updateMany).toHaveBeenCalledTimes(1);
  });

  it("rejects a confirmed attempt whose trip state is inconsistent", async () => {
    const attempt = createPendingAttempt(
      { status: PaymentStatus.CONFIRMED, trip: { status: TripStatus.PAYMENT_PENDING } },
      { status: PaymentAttemptStatus.SUCCESS },
    );
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);

    await expect(processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "paid",
    })).rejects.toMatchObject({ statusCode: 409 });
  });

  it.each([
    ["currency", { currency: "USD" }],
    ["amount", { amount: 1 }],
    ["reference", { providerReference: "another-reference" }],
  ])("rejects a callback with an incorrect %s", async (_kind, override) => {
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(createPendingAttempt());

    await expect(processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "paid",
      ...override,
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("rejects incorrect currency and amount before changing payment or trip records", async () => {
    const attempt = createPendingAttempt();
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    const harness = setupCallbackTransaction(attempt);

    await expect(processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "USD",
      status: "paid",
    })).rejects.toMatchObject({ statusCode: 400 });
    await expect(processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1200,
      currency: "KES",
      status: "paid",
    })).rejects.toMatchObject({ statusCode: 400 });

    expect(harness.tx.paymentAttempt.updateMany).not.toHaveBeenCalled();
    expect(harness.tx.payment.updateMany).not.toHaveBeenCalled();
    expect(harness.tx.trip.updateMany).not.toHaveBeenCalled();
  });

  it("requires an exact attempt reference and rejects mismatched identity claims", async () => {
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(createPendingAttempt());

    await expect(processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "paid",
      paymentId: "other-payment",
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(mockedPrisma.paymentAttempt.findUnique).toHaveBeenCalledWith({
      where: { providerReference: "provider-ref-1" },
      include: { payment: { include: { trip: true } } },
    });
  });

  it("rejects malformed callbacks and out-of-order status changes", async () => {
    await expect(processProviderPaymentCallback({} as never)).rejects.toMatchObject({ statusCode: 400 });

    const succeededAttempt = createPendingAttempt(
      { status: PaymentStatus.CONFIRMED, trip: { status: TripStatus.BOOKED } },
      { status: PaymentAttemptStatus.SUCCESS },
    );
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(succeededAttempt);
    await expect(processProviderPaymentCallback({
      providerReference: "provider-ref-1",
      amount: 1250,
      currency: "KES",
      status: "failed",
    })).rejects.toMatchObject({ statusCode: 409 });
  });

  it("verifies STK callback status and records provider rounding separately from wallet value", async () => {
    const attempt = createPendingAttempt(
      { amount: 1250.5 },
      {
        mpesaCheckoutRequestId: "checkout-1",
        mpesaMerchantRequestId: "merchant-1",
        mpesaAmount: 1251,
        mpesaInitiationStatus: MpesaInitiationStatus.SUBMITTED,
        payerPhone: "254712345678",
      },
    );
    (mockedPrisma.paymentAttempt.findUnique as jest.Mock).mockResolvedValue(attempt);
    const harness = setupCallbackTransaction(attempt);

    await handleMpesaCallback({
      MerchantRequestID: "merchant-1",
      CheckoutRequestID: "checkout-1",
      ResultCode: 0,
      ResultDesc: "The service request is processed successfully.",
      CallbackMetadata: {
        Item: [
          { Name: "Amount", Value: 1251 },
          { Name: "MpesaReceiptNumber", Value: "QWE1234567" },
          { Name: "PhoneNumber", Value: 254712345678 },
        ],
      },
    });

    expect(queryStkPushStatus).toHaveBeenCalledWith("checkout-1");
    expect(harness.tx.ledgerEntry.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        eventType: LedgerEventType.PAYMENT_RECEIVED,
        amountCents: 125100,
        direction: LedgerDirection.INFLOW,
      }),
    });
    expect(harness.tx.ledgerEntry.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        eventType: LedgerEventType.PLATFORM_ROUNDING_ADJUSTMENT,
        amountCents: 50,
        direction: LedgerDirection.OUTFLOW,
      }),
    });
  });
});
