import {
  DisputeResolutionType,
  DisputeStatus,
  Prisma,
  RefundStatus,
  UserRole,
} from "@prisma/client";
import { createAdminAuditLog } from "./adminAuditService";
import { assertAdminCapability } from "./adminService";
import { verifyTripParticipation } from "./authorizationService";
import { createRefundTx } from "./refundService";
import { updateDisputeTx } from "./disputeService";
import type { PrismaTransactionClient } from "../db";

jest.mock("../db", () => ({
  prisma: {},
}));

jest.mock("./authorizationService", () => ({
  verifyTripParticipation: jest.fn().mockResolvedValue({ id: "trip-1", customerId: "customer-1" }),
}));

jest.mock("./tripService", () => ({
  transitionTripStatus: jest.fn(),
}));

jest.mock("./refundService", () => ({
  createRefundTx: jest.fn().mockResolvedValue({}),
}));

jest.mock("./adminAuditService", () => ({
  createAdminAuditLog: jest.fn().mockResolvedValue({}),
}));

jest.mock("./adminService", () => ({
  ADMIN_CAPABILITIES: { DISPUTE_MANAGEMENT: "DISPUTE_MANAGEMENT" },
  assertAdminCapability: jest.fn().mockResolvedValue(undefined),
}));

describe("dispute refund calculations", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("excludes failed refunds when calculating the remaining full refund", async () => {
    const refunds = [
      { amount: 2000, status: RefundStatus.COMPLETED },
      { amount: 3000, status: RefundStatus.FAILED },
    ];
    const paymentFindUnique = jest.fn().mockImplementation(
      async (args: {
        include?: { refunds?: { where?: { status?: { not?: string } } } };
      }) => {
        const excludedStatus = args.include?.refunds?.where?.status?.not;
        const includedRefunds = excludedStatus
          ? refunds.filter((refund) => refund.status !== excludedStatus)
          : refunds;
        return { amount: 10000, refunds: includedRefunds };
      },
    );
    const dispute = { id: "dispute-1", tripId: "trip-1", status: DisputeStatus.OPEN };
    const updatedDispute = { ...dispute, status: DisputeStatus.RESOLVED, resolutionAmount: 8000 };
    const disputeUpdate = jest.fn().mockResolvedValue(updatedDispute);
    const tx = {
      dispute: {
        findUnique: jest.fn().mockResolvedValue(dispute),
        update: disputeUpdate,
      },
      payment: { findUnique: paymentFindUnique },
    } as unknown as PrismaTransactionClient;
    const admin = { userId: "admin-1", role: UserRole.ADMIN };

    await updateDisputeTx(
      tx,
      dispute.id,
      { status: DisputeStatus.RESOLVED, resolutionType: DisputeResolutionType.FULL_REFUND },
      admin,
    );

    expect(paymentFindUnique).toHaveBeenCalledWith({
      where: { tripId: dispute.tripId },
      include: { refunds: { where: { status: { not: RefundStatus.FAILED } } } },
    });
    expect(createRefundTx).toHaveBeenCalledWith(
      tx,
      dispute.tripId,
      { amount: 8000, reason: "Dispute resolution refund" },
      admin,
    );
    expect(disputeUpdate).toHaveBeenCalledWith({
      where: { id: dispute.id },
      data: expect.objectContaining({ resolutionAmount: 8000 }),
    });
    expect(verifyTripParticipation).toHaveBeenCalled();
    expect(assertAdminCapability).toHaveBeenCalled();
    expect(createAdminAuditLog).toHaveBeenCalled();
  });
});
