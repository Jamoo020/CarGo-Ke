import { PaymentStatus, TripStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import { releaseDriverFundsForTripStatus } from "./walletService";
import { verifyTripParticipation } from "./authorizationService";
import { getTripById, transitionTripStatus } from "./tripService";
import { sendTripStatusEmail } from "./emailService";

jest.mock("../db", () => ({
  prisma: {
    $transaction: jest.fn(),
    user: {
      findUnique: jest.fn(),
    },
    trip: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock("./authorizationService", () => ({
  verifyTripParticipation: jest.fn(),
  getDriverForCurrentUser: jest.fn(),
}));

jest.mock("./walletService", () => ({
  releaseDriverFundsForTripStatus: jest.fn(),
}));

jest.mock("./cancellationService", () => ({
  cancelTrip: jest.fn(),
}));

jest.mock("./emailService", () => ({
  sendTripStatusEmail: jest.fn().mockResolvedValue(undefined),
}));

const mockedPrisma = prisma as jest.Mocked<typeof prisma>;
const mockedVerifyTrip = verifyTripParticipation as jest.Mock;
const mockedRelease = releaseDriverFundsForTripStatus as jest.Mock;
const mockedSendTripStatusEmail = sendTripStatusEmail as jest.Mock;
const admin = { userId: "admin-user", role: UserRole.ADMIN };

describe("trip detail driver contact visibility", () => {
  const trip = {
    id: "trip-1",
    status: TripStatus.BOOKED,
    payment: { status: PaymentStatus.CONFIRMED },
    driver: {
      id: "driver-profile",
      nationalId: "private-national-id",
      licenseNumber: "private-license",
      licensePhotoUrl: "/private/license.jpg",
      idPhotoUrl: "/private/id.jpg",
      user: { fullName: "Alex Driver", phoneNumber: "254712345678" },
    },
  };
  const customer = { userId: "customer-1", role: UserRole.CUSTOMER };

  beforeEach(() => {
    jest.clearAllMocks();
    mockedVerifyTrip.mockResolvedValue({ id: "trip-1" });
    (mockedPrisma.trip.findUnique as jest.Mock).mockResolvedValue(trip);
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({ email: "customer@example.test" });
  });

  it("reveals the phone to the customer after confirmed payment and booking", async () => {
    const result = await getTripById("trip-1", customer);

    expect(result.driver.user.phoneNumber).toBe("254712345678");
    expect(result).not.toHaveProperty("payment");
  });

  it("reveals the phone to an authorized representative after confirmed payment", async () => {
    const result = await getTripById("trip-1", {
      userId: "representative-1",
      role: UserRole.AUTHORIZED_REPRESENTATIVE,
    });

    expect(result.driver.user.phoneNumber).toBe("254712345678");
  });

  it.each([
    ["unconfirmed payment", { ...trip, payment: { status: PaymentStatus.PENDING } }],
    ["pre-booking trip", { ...trip, status: TripStatus.PAYMENT_PENDING }],
    ["cancelled trip", { ...trip, status: TripStatus.CANCELLED }],
  ])("masks the phone for a %s", async (_caseName, tripRecord) => {
    (mockedPrisma.trip.findUnique as jest.Mock).mockResolvedValue(tripRecord);

    const result = await getTripById("trip-1", customer);

    expect(result.driver.user.phoneNumber).toBeNull();
  });

  it("does not reveal the phone to an admin viewer", async () => {
    const result = await getTripById("trip-1", admin);

    expect(result.driver.user.phoneNumber).toBeNull();
  });

  it("does not expose driver KYC details in trip responses", async () => {
    const result = await getTripById("trip-1", customer);

    expect(result.driver).not.toHaveProperty("nationalId");
    expect(result.driver).not.toHaveProperty("licenseNumber");
    expect(result.driver).not.toHaveProperty("licensePhotoUrl");
    expect(result.driver).not.toHaveProperty("idPhotoUrl");
  });
});

function transactionHarness(
  initialStatus: TripStatus,
  conflict = false,
  cancellationPending = false,
  completedTrips = 0,
  tripLicensePhotoUrl: string | null = null,
) {
  let currentStatus = initialStatus;
  let currentReleased = 0;
  const tx = {
    cancellation: {
      findUnique: jest.fn().mockResolvedValue(cancellationPending ? { id: "cancellation-1" } : null),
    },
    trip: {
      updateMany: jest.fn(async ({ where, data }: { where: { id: string; status: TripStatus }; data: { status: TripStatus } }) => {
        if (conflict || where.status !== currentStatus) return { count: 0 };
        currentStatus = data.status;
        return { count: 1 };
      }),
      findUnique: jest.fn(async () => ({
        id: "trip-1",
        transportRequestId: "request-1",
        driverId: "driver-profile",
        tripLicensePhotoUrl,
        status: currentStatus,
        driverFee: 100,
        driverAmountReleased: currentReleased,
        driverAmountRemaining: 100,
      })),
      count: jest.fn().mockResolvedValue(completedTrips),
    },
    transportRequest: { update: jest.fn().mockResolvedValue({}) },
    inspection: { findUnique: jest.fn().mockResolvedValue({ id: "inspection-1" }) },
  };
  (mockedPrisma.$transaction as jest.Mock).mockImplementation(
    async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  );
  mockedVerifyTrip.mockResolvedValue({
    id: "trip-1",
    transportRequestId: "request-1",
    status: initialStatus,
    driverId: "driver-profile",
    customerId: "customer-1",
    tripLicensePhotoUrl,
  });
  return { tx, getCurrentStatus: () => currentStatus };
}

describe("concurrent trip transitions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("applies only one of two incompatible transitions from the same prior state", async () => {
    const harness = transactionHarness(TripStatus.BOOKED);

    const results = await Promise.allSettled([
      transitionTripStatus("trip-1", "beginPickup", admin),
      transitionTripStatus("trip-1", "disputeTrip", admin),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(harness.getCurrentStatus()).not.toBe(TripStatus.BOOKED);
    expect(harness.tx.trip.updateMany).toHaveBeenCalledWith({
      where: { id: "trip-1", status: TripStatus.BOOKED },
      data: { status: expect.any(String) },
    });
    expect(harness.tx.transportRequest.update).toHaveBeenCalledTimes(1);
    expect(mockedRelease).not.toHaveBeenCalled();
  });

  it("does not release funds when an activation transition loses its status compare-and-set", async () => {
    const harness = transactionHarness(TripStatus.TRIP_START_PENDING, true);

    await expect(
      transitionTripStatus("trip-1", "activateTrip", admin),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(harness.tx.transportRequest.update).not.toHaveBeenCalled();
    expect(mockedRelease).not.toHaveBeenCalled();
  });

  it("blocks trip progression while a cancellation is pending admin review", async () => {
    const harness = transactionHarness(TripStatus.TRIP_START_PENDING, false, true);

    await expect(
      transitionTripStatus("trip-1", "activateTrip", admin),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(harness.tx.trip.updateMany).not.toHaveBeenCalled();
    expect(mockedRelease).not.toHaveBeenCalled();
  });

  it("preserves a valid activation transition and triggers the existing first-release path", async () => {
    const harness = transactionHarness(TripStatus.TRIP_START_PENDING);

    const trip = await transitionTripStatus("trip-1", "activateTrip", admin);

    expect(trip).toMatchObject({ status: TripStatus.TRIP_ACTIVE });
    expect(harness.tx.trip.updateMany).toHaveBeenCalledWith({
      where: { id: "trip-1", status: TripStatus.TRIP_START_PENDING },
      data: { status: TripStatus.TRIP_ACTIVE },
    });
    expect(mockedRelease).toHaveBeenCalledWith(
      harness.tx,
      expect.objectContaining({ id: "trip-1", status: TripStatus.TRIP_ACTIVE }),
    );
  });

  it("blocks delivery confirmation without a trip license photo among the first three completions", async () => {
    const harness = transactionHarness(TripStatus.DELIVERY_PENDING, false, false, 2);

    await expect(
      transitionTripStatus("trip-1", "confirmDelivery", {
        userId: "customer-1",
        role: UserRole.CUSTOMER,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(harness.tx.trip.count).toHaveBeenCalledWith({
      where: { driverId: "driver-profile", status: TripStatus.COMPLETED },
    });
    expect(harness.tx.trip.updateMany).not.toHaveBeenCalled();
  });

  it("allows delivery confirmation after the first three completed trips without another photo", async () => {
    const harness = transactionHarness(TripStatus.DELIVERY_PENDING, false, false, 3);

    await transitionTripStatus("trip-1", "confirmDelivery", {
      userId: "customer-1",
      role: UserRole.CUSTOMER,
    });

    expect(harness.tx.trip.updateMany).toHaveBeenCalledWith({
      where: { id: "trip-1", status: TripStatus.DELIVERY_PENDING },
      data: { status: TripStatus.DELIVERED },
    });
  });

  it.each([
    ["beginTransit", TripStatus.TRIP_ACTIVE, TripStatus.IN_TRANSIT],
    ["confirmDelivery", TripStatus.DELIVERY_PENDING, TripStatus.DELIVERED],
  ])("emails the customer after the %s transition commits", async (action, initialStatus, status) => {
    transactionHarness(initialStatus as TripStatus, false, false, 3);

    await transitionTripStatus("trip-1", action, {
      userId: "customer-1",
      role: action === "beginTransit" ? UserRole.ADMIN : UserRole.CUSTOMER,
    });

    expect(mockedSendTripStatusEmail).toHaveBeenCalledWith(
      "customer@example.test",
      "trip-1",
      status,
    );
  });
});
