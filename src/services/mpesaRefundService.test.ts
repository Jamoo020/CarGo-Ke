import {
  MpesaPayoutStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  RefundStatus,
} from "@prisma/client";
import { prisma } from "../db";
import { config } from "../config";
import { initiateB2CPayout } from "./darajaClient";
import { initiateApprovedMpesaRefund } from "./mpesaRefundService";

jest.mock("../config", () => ({
  config: {
    environment: "test",
    paymentMode: "mock",
    mpesaLiveRefundsEnabled: false,
  },
}));

jest.mock("../db", () => ({
  prisma: {
    refund: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

jest.mock("./darajaClient", () => ({
  initiateB2CPayout: jest.fn(),
  roundMpesaAmount: jest.fn((amount: number) => Math.round(amount)),
}));

const successfulAttempt = {
  status: PaymentAttemptStatus.SUCCESS,
  payerPhone: "254712345678",
};

function createRefund(mpesaPayoutStatus: MpesaPayoutStatus = MpesaPayoutStatus.NOT_STARTED) {
  return {
    id: "refund-1",
    amount: 100.4,
    reason: "Approved refund",
    status: RefundStatus.PENDING,
    mpesaPayoutStatus,
    payment: {
      status: PaymentStatus.CONFIRMED,
      attempts: [successfulAttempt],
    },
  };
}

describe("initiateApprovedMpesaRefund", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    config.environment = "test";
    config.paymentMode = "mock";
    config.mpesaLiveRefundsEnabled = false;
  });

  it("claims the refund before submitting one rounded payout", async () => {
    const refund = createRefund();
    (prisma.refund.findUnique as jest.Mock).mockResolvedValue(refund);
    (prisma.refund.updateMany as jest.Mock).mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { mpesaPayoutStatus: MpesaPayoutStatus };
        data: Record<string, unknown>;
      }) => {
        if (refund.mpesaPayoutStatus !== where.mpesaPayoutStatus) {
          return { count: 0 };
        }
        Object.assign(refund, data);
        return { count: 1 };
      },
    );
    (initiateB2CPayout as jest.Mock).mockResolvedValue({
      amount: 100,
      conversationId: "conversation-1",
      originatorConversationId: "originator-1",
    });

    await initiateApprovedMpesaRefund(refund.id);

    expect(prisma.refund.updateMany).toHaveBeenCalledTimes(2);
    expect(initiateB2CPayout).toHaveBeenCalledWith({
      amount: 100.4,
      phoneNumber: "254712345678",
      remarks: "Approved refund",
      occasion: "refund-1",
    });
    expect(refund).toMatchObject({
      mpesaAmount: 100,
      mpesaConversationId: "conversation-1",
      mpesaOriginatorConversationId: "originator-1",
      mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTED,
    });
  });

  it("does not submit a payout again after it has been submitted", async () => {
    const refund = createRefund(MpesaPayoutStatus.SUBMITTED);
    (prisma.refund.findUnique as jest.Mock).mockResolvedValue(refund);

    await expect(initiateApprovedMpesaRefund(refund.id)).resolves.toBe(refund);

    expect(prisma.refund.updateMany).not.toHaveBeenCalled();
    expect(initiateB2CPayout).not.toHaveBeenCalled();
  });

  it("marks an ambiguous provider failure as unknown and rethrows it", async () => {
    const refund = createRefund();
    const providerError = new Error("network timeout");
    (prisma.refund.findUnique as jest.Mock).mockResolvedValue(refund);
    (prisma.refund.updateMany as jest.Mock).mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { mpesaPayoutStatus: MpesaPayoutStatus };
        data: Record<string, unknown>;
      }) => {
        if (refund.mpesaPayoutStatus !== where.mpesaPayoutStatus) {
          return { count: 0 };
        }
        Object.assign(refund, data);
        return { count: 1 };
      },
    );
    (initiateB2CPayout as jest.Mock).mockRejectedValue(providerError);

    await expect(initiateApprovedMpesaRefund(refund.id)).rejects.toBe(providerError);

    expect(refund.mpesaPayoutStatus).toBe(MpesaPayoutStatus.UNKNOWN);
  });

  it("blocks live refunds unless explicitly enabled and always blocks them in production", async () => {
    const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    config.paymentMode = "live";
    config.mpesaLiveRefundsEnabled = false;

    await expect(initiateApprovedMpesaRefund("refund-1")).rejects.toMatchObject({
      statusCode: 503,
    });
    expect(prisma.refund.findUnique).not.toHaveBeenCalled();
    expect(initiateB2CPayout).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining("disabled until B2C result and timeout callbacks are implemented"),
    );

    config.mpesaLiveRefundsEnabled = true;
    config.environment = "production";
    await expect(initiateApprovedMpesaRefund("refund-1")).rejects.toMatchObject({
      statusCode: 503,
    });
    expect(initiateB2CPayout).not.toHaveBeenCalled();
    warning.mockRestore();
  });
});
