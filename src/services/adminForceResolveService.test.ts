import {
  AccountStatus,
  PaymentStatus,
  RefundStatus,
  TripStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "../db";
import {
  calculateForceCancelRefundCents,
  forceResolveTrip,
} from "./adminForceResolveService";
import { createAdminAuditLog } from "./adminAuditService";
import { initiateApprovedMpesaRefund } from "./mpesaRefundService";
import { createRefundTx } from "./refundService";

jest.mock("../db", () => ({
  prisma: {
    $transaction: jest.fn(),
    user: { findUnique: jest.fn() },
    refund: { findUnique: jest.fn() },
  },
}));

jest.mock("./adminAuditService", () => ({
  createAdminAuditLog: jest.fn(),
}));

jest.mock("./completionService", () => ({
  forceCompleteTripTx: jest.fn(),
}));

jest.mock("./mpesaRefundService", () => ({
  initiateApprovedMpesaRefund: jest.fn(),
}));

jest.mock("./refundService", () => ({
  createRefundTx: jest.fn(),
}));

const mockedPrisma = prisma as jest.Mocked<typeof prisma>;
const mockedAdminAudit = createAdminAuditLog as jest.Mock;
const mockedPayout = initiateApprovedMpesaRefund as jest.Mock;
const mockedCreateRefund = createRefundTx as jest.Mock;
const admin = { userId: "admin-1", role: UserRole.ADMIN };

const wallet = {
  customerPaymentAmount: 1000,
  refundAmount: 70,
  driverFee: 800,
  fuelBudget: 100,
  carGoFee: 100,
  driverCompensationReleased: 240,
  driverCompensationRemaining: 560,
  releaseAccountingVersion: 2,
  fuelAllocated: 100,
  fuelSpent: 20,
  fuelPending: 10,
  fuelRemaining: 70,
  fuelAccountingStatus: "RESTRICTED",
};

describe("force cancellation refund calculation", () => {
  it("refunds remaining driver compensation and unspent fuel, net of completed refunds", () => {
    const refundCents = calculateForceCancelRefundCents({
      bookingAmount: 1000,
      driverFee: 800,
      fuelBudget: 100,
      paymentAmount: 1000,
      wallet,
      refunds: [
        { amount: 50, status: RefundStatus.COMPLETED },
        { amount: 20, status: RefundStatus.FAILED },
      ],
    });

    expect(refundCents).toBe(58000);
  });

  it("fails closed when the wallet's driver compensation does not reconcile", () => {
    expect(() =>
      calculateForceCancelRefundCents({
        bookingAmount: 1000,
        driverFee: 800,
        fuelBudget: 100,
        paymentAmount: 1000,
        wallet: { ...wallet, driverCompensationRemaining: 559 },
        refunds: [],
      }),
    ).toThrow("Driver compensation balance does not reconcile");
  });

  it("fails closed when the fuel balance or refund snapshot is inconsistent", () => {
    expect(() =>
      calculateForceCancelRefundCents({
        bookingAmount: 1000,
        driverFee: 800,
        fuelBudget: 100,
        paymentAmount: 1000,
        wallet: { ...wallet, fuelRemaining: 69 },
        refunds: [
          { amount: 50, status: RefundStatus.COMPLETED },
          { amount: 20, status: RefundStatus.FAILED },
        ],
      }),
    ).toThrow("Fuel allocation does not reconcile");

    expect(() =>
      calculateForceCancelRefundCents({
        bookingAmount: 1000,
        driverFee: 800,
        fuelBudget: 100,
        paymentAmount: 1000,
        wallet,
        refunds: [{ amount: 50, status: RefundStatus.COMPLETED }],
      }),
    ).toThrow("Recorded refunds do not reconcile");
  });
});

describe("force cancellation lifecycle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("creates the reconciled refund and audit record transactionally, then initiates payout", async () => {
    const trip = {
      id: "trip-1",
      transportRequestId: "request-1",
      customerId: "customer-1",
      driverId: "driver-1",
      status: TripStatus.IN_TRANSIT,
      bookingAmount: 1000,
      driverFee: 800,
      fuelBudget: 100,
      driverAmountReleased: 240,
      driverAmountRemaining: 560,
      payment: {
        id: "payment-1",
        status: PaymentStatus.CONFIRMED,
        amount: 1000,
        refunds: [],
      },
      paymentAttempts: [],
      dispute: null,
      tripWallet: {
        id: "trip-wallet-1",
        customerPaymentAmount: 1000,
        refundAmount: 0,
        driverFee: 800,
        fuelBudget: 100,
        carGoFee: 100,
        driverCompensationReleased: 240,
        driverCompensationRemaining: 560,
        releaseAccountingVersion: 2,
        fuelAllocated: 100,
        fuelSpent: 20,
        fuelPending: 10,
        fuelRemaining: 70,
        fuelAccountingStatus: "RESTRICTED",
      },
    };
    const cancellation = { id: "cancel-1" };
    const refund = {
      id: "refund-1",
      amount: 630,
      status: RefundStatus.PENDING,
      mpesaPayoutStatus: "NOT_STARTED",
    };
    const tx = {
      trip: {
        findUnique: jest.fn(async () => trip),
        updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(trip, data);
          return { count: 1 };
        }),
      },
      cancellation: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => cancellation),
      },
      tripWallet: { updateMany: jest.fn(async () => ({ count: 1 })) },
      transportRequest: { update: jest.fn(async () => ({})) },
    };

    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: admin.userId,
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
    });
    (mockedPrisma.$transaction as jest.Mock).mockImplementation(
      async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
    );
    mockedCreateRefund.mockResolvedValue(refund);
    mockedPayout.mockResolvedValue({ ...refund, mpesaPayoutStatus: "SUBMITTED" });
    mockedAdminAudit.mockResolvedValue(undefined);

    const result = await forceResolveTrip(
      trip.id,
      { action: "FORCE_CANCEL", reason: "Breakdown; trip cannot continue" },
      admin,
    );

    expect(result.trip.status).toBe(TripStatus.CANCELLED);
    expect(mockedCreateRefund).toHaveBeenCalledWith(
      tx,
      trip.id,
      expect.objectContaining({ amount: 630 }),
      admin,
    );
    expect(tx.tripWallet.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          driverCompensationRemaining: 0,
          driverAmountRemaining: 0,
          fuelRemaining: 0,
        }),
      }),
    );
    expect(mockedAdminAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: admin.userId,
        action: "TRIP_FORCE_CANCELLED",
        reason: "Breakdown; trip cannot continue",
        tx,
      }),
    );
    expect(mockedPayout).toHaveBeenCalledWith("refund-1");
    expect(result.payout).toEqual({ status: "SUBMITTED", error: null });
  });
});
