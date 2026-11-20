import {
  CancellationStatus,
  LedgerDirection,
  LedgerEventType,
  PaymentStatus,
  TripStatus,
  UserRole,
  WalletTransactionType,
} from "@prisma/client";
import { createAdminAuditLog } from "./adminAuditService";
import { verifyTripParticipation } from "./authorizationService";
import { createRefundTx } from "./refundService";
import {
  cancelTrip,
  decideTripCancellationTx,
} from "./cancellationService";

jest.mock("../db", () => ({
  prisma: { $transaction: jest.fn() },
}));

jest.mock("./authorizationService", () => ({
  verifyTripParticipation: jest.fn(),
}));

jest.mock("./refundService", () => ({
  createRefundTx: jest.fn(),
}));

jest.mock("./adminAuditService", () => ({
  createAdminAuditLog: jest.fn(),
}));

const mockedVerifyTrip = verifyTripParticipation as jest.Mock;
const mockedCreateRefund = createRefundTx as jest.Mock;
const admin = { userId: "admin-1", role: UserRole.ADMIN };
const customer = { userId: "customer-1", role: UserRole.CUSTOMER };

function createCancellationHarness(
  status: TripStatus,
  paymentStatus: PaymentStatus = PaymentStatus.CONFIRMED,
) {
  const released = status === TripStatus.TRIP_ACTIVE ? 450.17 : 0;
  const trip = {
    id: "trip-1",
    transportRequestId: "request-1",
    customerId: "customer-1",
    driverId: "driver-1",
    status,
    bookingAmount: 1819.8,
    driverFee: 1500.55,
    fuelBudget: 200.25,
    driverAmountReleased: released,
  };
  const cancellation = {
    id: "cancellation-1",
    tripId: trip.id,
    pendingTripId: trip.id,
    status: CancellationStatus.REQUESTED,
    statusBefore: status,
    statusAfter: TripStatus.CANCELLED,
    reason: "Test cancellation",
  };
  const tripWallet = {
    id: "trip-wallet-1",
    driverCompensationReleased: released,
    driverCompensationRemaining: 1500.55 - released,
  };
  const tx = {
    cancellation: {
      findUnique: jest.fn().mockResolvedValue(cancellation),
      create: jest.fn().mockResolvedValue(cancellation),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payment: { findUnique: jest.fn().mockResolvedValue({ status: paymentStatus }) },
    trip: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    transportRequest: { update: jest.fn().mockResolvedValue({}) },
    tripWallet: {
      findUnique: jest.fn().mockResolvedValue(tripWallet),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    driverWallet: {
      upsert: jest.fn().mockResolvedValue({ id: "driver-wallet-1" }),
    },
    walletTransaction: { create: jest.fn().mockResolvedValue({ id: "wallet-tx-cancel" }) },
    ledgerEntry: { create: jest.fn().mockResolvedValue({}) },
  };

  return { trip, cancellation, tx };
}

describe("cancellation requests and decisions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedCreateRefund.mockResolvedValue({ id: "refund-1" });
  });

  it("records a REQUESTED cancellation without changing trip or transport-request status", async () => {
    const harness = createCancellationHarness(TripStatus.BOOKED);
    mockedVerifyTrip.mockResolvedValue(harness.trip);
    harness.tx.cancellation.findUnique.mockResolvedValue(null);

    const result = await cancelTrip(
      "trip-1",
      { reason: "Changed plans" },
      customer,
      harness.tx as never,
    );

    expect(result).toBe(harness.cancellation);
    expect(harness.tx.cancellation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tripId: "trip-1",
        pendingTripId: "trip-1",
        status: CancellationStatus.REQUESTED,
        statusBefore: TripStatus.BOOKED,
      }),
    });
    expect(harness.tx.trip.updateMany).not.toHaveBeenCalled();
    expect(harness.tx.transportRequest.update).not.toHaveBeenCalled();
  });

  it("allows a driver to request cancellation during transit", async () => {
    const harness = createCancellationHarness(TripStatus.IN_TRANSIT);
    mockedVerifyTrip.mockResolvedValue(harness.trip);
    harness.tx.cancellation.findUnique.mockResolvedValue(null);

    await expect(
      cancelTrip(
        "trip-1",
        { reason: "Vehicle issue" },
        { userId: "driver-user-1", role: UserRole.DRIVER },
        harness.tx as never,
      ),
    ).resolves.toMatchObject({ status: CancellationStatus.REQUESTED });
  });

  it("Tier 1: refunds the full booking amount for BOOKED", async () => {
    const harness = createCancellationHarness(TripStatus.BOOKED);
    mockedVerifyTrip.mockResolvedValue(harness.trip);

    await decideTripCancellationTx(
      harness.tx as never,
      "trip-1",
      { decision: "APPROVE" },
      admin,
    );

    expect(mockedCreateRefund).toHaveBeenCalledWith(
      harness.tx,
      "trip-1",
      { amount: 1819.8, reason: "Cancellation refund cancellation-1" },
      admin,
    );
    expect(harness.tx.driverWallet.upsert).not.toHaveBeenCalled();
    expect(harness.tx.trip.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: TripStatus.CANCELLED,
        refundAmount: 1819.8,
        driverAmountRemaining: 0,
      }),
    }));
  });

  it.each([
    TripStatus.PICKUP_PENDING,
    TripStatus.PICKUP_INSPECTION,
    TripStatus.TRIP_START_PENDING,
  ])("Tier 2: refunds fuel plus the final 70%% and credits the first 30%% at %s", async (status) => {
    const harness = createCancellationHarness(status);
    mockedVerifyTrip.mockResolvedValue(harness.trip);

    await decideTripCancellationTx(
      harness.tx as never,
      "trip-1",
      { decision: "APPROVE" },
      admin,
    );

    expect(mockedCreateRefund).toHaveBeenCalledWith(
      harness.tx,
      "trip-1",
      { amount: 1250.63, reason: "Cancellation refund cancellation-1" },
      admin,
    );
    expect(harness.tx.driverWallet.upsert).toHaveBeenCalledWith({
      where: { driverId: "driver-1" },
      create: {
        driverId: "driver-1",
        availableBalance: 450.17,
        pendingBalance: 0,
        totalEarned: 450.17,
      },
      update: {
        availableBalance: { increment: 450.17 },
        totalEarned: { increment: 450.17 },
      },
    });
    expect(harness.tx.walletTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: WalletTransactionType.DRIVER_ADJUSTMENT,
        amount: 450.17,
        idempotencyKey: "cancellation-driver-compensation:cancellation-1",
      }),
    });
    expect(harness.tx.ledgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: LedgerEventType.DRIVER_CANCELLATION_COMP,
        amountCents: 45017,
        direction: LedgerDirection.OUTFLOW,
        referenceId: "wallet-tx-cancel",
        idempotencyKey: "wallet-transaction:wallet-tx-cancel",
      }),
    });
  });

  it.each([
    TripStatus.TRIP_ACTIVE,
    TripStatus.IN_TRANSIT,
    TripStatus.DELIVERY_PENDING,
  ])("Tier 3: issues no refund or additional driver credit at %s", async (status) => {
    const harness = createCancellationHarness(status);
    mockedVerifyTrip.mockResolvedValue(harness.trip);

    await decideTripCancellationTx(
      harness.tx as never,
      "trip-1",
      { decision: "APPROVE" },
      admin,
    );

    expect(mockedCreateRefund).not.toHaveBeenCalled();
    expect(harness.tx.driverWallet.upsert).not.toHaveBeenCalled();
    expect(harness.tx.cancellation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: CancellationStatus.APPROVED,
        refundAmount: 0,
      }),
    }));
  });

  it("refunds a confirmed PAYMENT_PENDING payment in full", async () => {
    const harness = createCancellationHarness(TripStatus.PAYMENT_PENDING);
    mockedVerifyTrip.mockResolvedValue(harness.trip);

    await decideTripCancellationTx(
      harness.tx as never,
      "trip-1",
      { decision: "APPROVE" },
      admin,
    );

    expect(mockedCreateRefund).toHaveBeenCalledWith(
      harness.tx,
      "trip-1",
      { amount: 1819.8, reason: "Cancellation refund cancellation-1" },
      admin,
    );
  });

  it.each([PaymentStatus.PENDING, PaymentStatus.FAILED])(
    "cancels PAYMENT_PENDING without a refund when payment is %s",
    async (paymentStatus) => {
      const harness = createCancellationHarness(TripStatus.PAYMENT_PENDING, paymentStatus);
      harness.tx.tripWallet.findUnique.mockResolvedValue(null);
      mockedVerifyTrip.mockResolvedValue(harness.trip);

      await decideTripCancellationTx(
        harness.tx as never,
        "trip-1",
        { decision: "APPROVE" },
        admin,
      );

      expect(mockedCreateRefund).not.toHaveBeenCalled();
      expect(harness.tx.trip.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: TripStatus.CANCELLED, refundAmount: 0 }),
      }));
    },
  );

  it("rejects without changing the trip or creating financial entries", async () => {
    const harness = createCancellationHarness(TripStatus.BOOKED);
    mockedVerifyTrip.mockResolvedValue(harness.trip);

    await decideTripCancellationTx(
      harness.tx as never,
      "trip-1",
      { decision: "REJECT", reason: "Continue the trip" },
      admin,
    );

    expect(harness.tx.cancellation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: CancellationStatus.REJECTED,
        statusAfter: TripStatus.BOOKED,
        pendingTripId: null,
        reviewedById: admin.userId,
      }),
    }));
    expect(harness.tx.trip.updateMany).not.toHaveBeenCalled();
    expect(mockedCreateRefund).not.toHaveBeenCalled();
    expect(harness.tx.driverWallet.upsert).not.toHaveBeenCalled();
    expect(createAdminAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "CANCELLATION_REJECTED",
      tx: harness.tx,
    }));
  });
});
