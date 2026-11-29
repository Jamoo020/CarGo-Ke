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
import { config } from "../config";
import { initializeTripWalletTx } from "./walletService";
import { createTripPayment, simulateMockMpesaSuccess } from "./paymentService";
import * as darajaClient from "./darajaClient";

jest.mock("../config", () => ({
  config: {
    environment: "test",
    paymentMode: "mock",
    allowMockPaymentsInProduction: false,
    paymentProviderCurrency: "KES",
    mpesa: null,
  },
}));

jest.mock("../db", () => ({
  prisma: {
    trip: { findUnique: jest.fn() },
    cancellation: { findUnique: jest.fn() },
    payment: { findUnique: jest.fn() },
    paymentAttempt: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    customerRepresentative: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("./walletService", () => ({
  initializeTripWalletTx: jest.fn().mockResolvedValue({ id: "wallet-1" }),
}));

describe("mock M-Pesa payment flow", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    config.environment = "test";
    config.paymentMode = "mock";
  });

  it("supports mock STK simulation in explicitly enabled production staging mode", async () => {
    const trip = {
      id: "trip-1",
      customerId: "customer-1",
      status: TripStatus.PAYMENT_PENDING,
      bookingAmount: 1250.5,
      driverFee: 1000,
      fuelBudget: 200,
      transportRequestId: "request-1",
      transportRequest: {
        id: "request-1",
        customerId: "customer-1",
        authorizedRepresentativeId: null,
      },
    };
    let payment: Record<string, any> | null = null;
    let attempt: Record<string, any> | null = null;
    const ledgerEntries: Array<Record<string, any>> = [];

    (prisma.trip.findUnique as jest.Mock).mockResolvedValue(trip);
    (prisma.cancellation.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.payment.findUnique as jest.Mock).mockImplementation(({ where }) =>
      where.tripId ? null : payment ? { ...payment, trip } : null,
    );
    (prisma.paymentAttempt.updateMany as jest.Mock).mockImplementation(({ where, data }) => {
      if (!attempt || attempt.id !== where.id || attempt.status !== where.status) return { count: 0 };
      if (
        where.mpesaInitiationStatus !== undefined &&
        attempt.mpesaInitiationStatus !== where.mpesaInitiationStatus
      ) return { count: 0 };
      Object.assign(attempt, data);
      return { count: 1 };
    });
    (prisma.paymentAttempt.update as jest.Mock).mockImplementation(({ data }) => {
      if (!attempt) throw new Error("Payment attempt is not initialized");
      Object.assign(attempt, data);
      return attempt;
    });
    (prisma.paymentAttempt.findFirst as jest.Mock).mockImplementation(() => attempt);
    (prisma.paymentAttempt.findUnique as jest.Mock).mockImplementation(() =>
      attempt ? { ...attempt, payment: payment ? { ...payment, trip } : null } : null,
    );
    (prisma.$transaction as jest.Mock).mockImplementation(async (callback) => {
      const tx = {
        cancellation: { findUnique: jest.fn().mockResolvedValue(null) },
        payment: {
          create: jest.fn(({ data }) => {
            payment = { id: "payment-1", ...data };
            return payment;
          }),
          updateMany: jest.fn(({ where, data }) => {
            if (!payment || payment.id !== where.id || payment.status !== where.status) return { count: 0 };
            Object.assign(payment, data);
            return { count: 1 };
          }),
          findUnique: jest.fn(async () => payment ? { ...payment, trip } : null),
        },
        paymentAttempt: {
          create: jest.fn(({ data }) => {
            attempt = {
              id: "attempt-1",
              mpesaInitiationStatus: MpesaInitiationStatus.NOT_STARTED,
              ...data,
            };
            return attempt;
          }),
          updateMany: jest.fn(({ where, data }) => {
            if (!attempt || attempt.id !== where.id || attempt.status !== where.status) return { count: 0 };
            Object.assign(attempt, data);
            return { count: 1 };
          }),
        },
        trip: {
          updateMany: jest.fn(({ where, data }) => {
            if (trip.id !== where.id || trip.status !== where.status) return { count: 0 };
            Object.assign(trip, data);
            return { count: 1 };
          }),
        },
        transportRequest: { update: jest.fn().mockResolvedValue({}) },
        ledgerEntry: {
          create: jest.fn(({ data }) => {
            ledgerEntries.push(data);
            return data;
          }),
        },
      };
      return callback(tx);
    });

    const created = await createTripPayment(
      trip.id,
      { userId: "customer-1", role: UserRole.CUSTOMER },
      { payerPhone: "0712345678" },
    );
    const getAttempt = () => attempt;
    expect(created.attempt.mpesaAmount).toBe(1251);
    expect(created.attempt.mpesaInitiationStatus).toBe(MpesaInitiationStatus.SUBMITTED);

    const statusQuery = jest.spyOn(darajaClient, "queryStkPushStatus");
    config.environment = "production";
    config.allowMockPaymentsInProduction = true;
    const confirmedPayment = await simulateMockMpesaSuccess(created.payment.id, {
      userId: "customer-1",
      role: UserRole.CUSTOMER,
    });

    expect(statusQuery).toHaveBeenCalledWith(created.attempt.mpesaCheckoutRequestId);
    expect(getAttempt()?.status).toBe(PaymentAttemptStatus.SUCCESS);
    expect(confirmedPayment.status).toBe(PaymentStatus.CONFIRMED);
    expect(trip.status).toBe(TripStatus.BOOKED);
    expect(ledgerEntries).toEqual(expect.arrayContaining([
      expect.objectContaining({
        eventType: LedgerEventType.PAYMENT_RECEIVED,
        amountCents: 125100,
        direction: LedgerDirection.INFLOW,
      }),
      expect.objectContaining({
        eventType: LedgerEventType.PLATFORM_ROUNDING_ADJUSTMENT,
        amountCents: 50,
        direction: LedgerDirection.OUTFLOW,
      }),
    ]));
    expect(initializeTripWalletTx).toHaveBeenCalled();
    statusQuery.mockRestore();
  });
});
