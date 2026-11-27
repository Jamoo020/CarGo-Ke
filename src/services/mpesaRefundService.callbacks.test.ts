import {
  MpesaPayoutStatus,
  RefundStatus,
  WalletTransactionType,
} from "@prisma/client";
import { prisma } from "../db";
import {
  handleB2cResult,
  handleB2cTimeout,
} from "./mpesaRefundService";

jest.mock("../db", () => ({
  prisma: {
    $transaction: jest.fn(),
  },
}));

const initialRefund = {
  id: "refund-1",
  status: RefundStatus.PENDING,
  mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTED,
  mpesaConversationId: "conversation-1",
  mpesaOriginatorConversationId: "originator-1",
  mpesaAmount: 125,
  mpesaReceiptNumber: null,
  mpesaResultCode: null,
  mpesaFailureReason: null,
};

const initialWithdrawal = {
  id: "withdrawal-1",
  type: WalletTransactionType.WITHDRAWAL,
  driverWalletId: "driver-wallet-1",
  amount: 125,
  mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTED,
  mpesaConversationId: "conversation-1",
  mpesaOriginatorConversationId: "originator-1",
  mpesaAmount: 125,
  mpesaReceiptNumber: null,
  mpesaResultCode: null,
  mpesaFailureReason: null,
};

function setup(
  refundValue: typeof initialRefund | null = { ...initialRefund },
  withdrawalValue: typeof initialWithdrawal | null = null,
) {
  let refund = refundValue;
  let withdrawal = withdrawalValue;
  let availableBalance = 0;
  const ledger = { settledAt: null as Date | null };
  const tx = {
    refund: {
      findUnique: jest.fn(async ({ where }: { where: { mpesaConversationId: string } }) =>
        refund?.mpesaConversationId === where.mpesaConversationId ? refund : null,
      ),
      updateMany: jest.fn(async ({
        where,
        data,
      }: {
        where: {
          id: string;
          status: { in?: RefundStatus[] } | RefundStatus;
          mpesaPayoutStatus: { in: MpesaPayoutStatus[] };
          mpesaConversationId: string;
          mpesaOriginatorConversationId?: string;
        };
        data: Partial<typeof initialRefund>;
      }) => {
        if (
          !refund ||
          where.id !== refund.id ||
          where.mpesaConversationId !== refund.mpesaConversationId ||
          (where.mpesaOriginatorConversationId !== undefined &&
            where.mpesaOriginatorConversationId !== refund.mpesaOriginatorConversationId) ||
          !where.mpesaPayoutStatus.in.includes(refund.mpesaPayoutStatus) ||
          (typeof where.status === "string"
            ? where.status !== refund.status
            : !where.status.in?.includes(refund.status))
        ) {
          return { count: 0 };
        }
        refund = { ...refund, ...data };
        return { count: 1 };
      }),
    },
    ledgerEntry: {
      updateMany: jest.fn(async ({
        where,
        data,
      }: {
        where: { referenceId: string; idempotencyKey: string; settledAt: null };
        data: { settledAt: Date };
      }) => {
        if (
          !refund ||
          where.referenceId !== refund.id ||
          where.idempotencyKey !== `refund-issued:${refund.id}` ||
          ledger.settledAt !== null
        ) {
          return { count: 0 };
        }
        ledger.settledAt = data.settledAt;
        return { count: 1 };
      }),
    },
    walletTransaction: {
      findUnique: jest.fn(async ({ where }: { where: { mpesaConversationId: string } }) =>
        withdrawal?.mpesaConversationId === where.mpesaConversationId ? withdrawal : null,
      ),
      updateMany: jest.fn(async ({
        where,
        data,
      }: {
        where: {
          id: string;
          type: WalletTransactionType;
          mpesaPayoutStatus: { in?: MpesaPayoutStatus[] } | MpesaPayoutStatus;
          mpesaConversationId: string;
          mpesaOriginatorConversationId?: string;
        };
        data: Partial<typeof initialWithdrawal>;
      }) => {
        if (
          !withdrawal ||
          where.id !== withdrawal.id ||
          where.type !== withdrawal.type ||
          where.mpesaConversationId !== withdrawal.mpesaConversationId ||
          (where.mpesaOriginatorConversationId !== undefined &&
            where.mpesaOriginatorConversationId !== withdrawal.mpesaOriginatorConversationId) ||
          (typeof where.mpesaPayoutStatus === "string"
            ? where.mpesaPayoutStatus !== withdrawal.mpesaPayoutStatus
            : !where.mpesaPayoutStatus.in?.includes(withdrawal.mpesaPayoutStatus))
        ) {
          return { count: 0 };
        }
        withdrawal = { ...withdrawal, ...data };
        return { count: 1 };
      }),
    },
    driverWallet: {
      update: jest.fn(async ({ data }: { data: { availableBalance: { increment: number } } }) => {
        availableBalance += data.availableBalance.increment;
        return { availableBalance };
      }),
    },
  };
  (prisma.$transaction as jest.Mock).mockImplementation(
    async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  );
  return {
    tx,
    ledger,
    getRefund: () => refund,
    getWithdrawal: () => withdrawal,
    getAvailableBalance: () => availableBalance,
  };
}

function successCallback(resultCode = 0) {
  return {
    Result: {
      ConversationID: "conversation-1",
      OriginatorConversationID: "originator-1",
      ResultCode: resultCode,
      ResultDesc: resultCode === 0 ? "Success" : "Insufficient funds",
      ResultParameters: {
        ResultParameter: [
          { Key: "TransactionReceipt", Value: "QWE1234567" },
          { Key: "TransactionAmount", Value: 125 },
          { Key: "ReceiverPartyPublicName", Value: "2547***" },
        ],
      },
    },
  };
}

describe("M-Pesa B2C callbacks", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("completes a successful refund and settles its ledger entry once, including on replay", async () => {
    const harness = setup();

    await expect(handleB2cResult(successCallback())).resolves.toMatchObject({
      kind: "completed",
      refundId: "refund-1",
    });
    expect(harness.getRefund()).toMatchObject({
      status: RefundStatus.COMPLETED,
      mpesaPayoutStatus: MpesaPayoutStatus.COMPLETED,
      mpesaReceiptNumber: "QWE1234567",
      mpesaResultCode: 0,
    });
    expect(harness.ledger.settledAt).toBeInstanceOf(Date);
    expect(harness.tx.ledgerEntry.updateMany).toHaveBeenCalledTimes(1);

    await expect(handleB2cResult(successCallback())).resolves.toMatchObject({
      kind: "duplicate",
      refundId: "refund-1",
    });
    expect(harness.tx.ledgerEntry.updateMany).toHaveBeenCalledTimes(1);
    expect(harness.tx.refund.updateMany).toHaveBeenCalledTimes(1);
  });

  it("fails an insufficient-funds payout without settling the ledger entry", async () => {
    const harness = setup();
    const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await handleB2cResult(successCallback(2001));

    expect(harness.getRefund()).toMatchObject({
      status: RefundStatus.FAILED,
      mpesaPayoutStatus: MpesaPayoutStatus.FAILED,
      mpesaResultCode: 2001,
      mpesaFailureReason: "Insufficient funds",
    });
    expect(harness.ledger.settledAt).toBeNull();
    expect(harness.tx.ledgerEntry.updateMany).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      "[M-Pesa B2C reconciliation-needed]",
      expect.objectContaining({ event: "payout-failed", resultCode: 2001 }),
    );
    warning.mockRestore();
  });

  it("accepts a correlated result when the optional originator ID is omitted", async () => {
    const harness = setup();
    const { OriginatorConversationID: _originatorId, ...result } = successCallback().Result;

    await expect(handleB2cResult({ Result: result })).resolves.toMatchObject({
      kind: "completed",
      refundId: "refund-1",
    });
    expect(harness.getRefund()?.status).toBe(RefundStatus.COMPLETED);
  });

  it("acknowledges an unknown conversation without throwing", async () => {
    const harness = setup(null);
    const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(handleB2cResult(successCallback())).resolves.toMatchObject({
      kind: "unknown",
      conversationId: "conversation-1",
    });

    expect(harness.tx.refund.updateMany).not.toHaveBeenCalled();
    expect(harness.tx.ledgerEntry.updateMany).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      "[M-Pesa B2C reconciliation-needed]",
      expect.objectContaining({ event: "unknown-conversation" }),
    );
    warning.mockRestore();
  });

  it("marks a timed-out payout for manual retry without settling the ledger", async () => {
    const harness = setup();
    const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const timeoutCallback = {
      Result: {
        ConversationID: "conversation-1",
        OriginatorConversationID: "originator-1",
        ResultDesc: "B2C request timed out",
      },
    };

    await expect(handleB2cTimeout(timeoutCallback)).resolves.toMatchObject({
      kind: "timeout",
      refundId: "refund-1",
    });

    expect(harness.getRefund()).toMatchObject({
      status: RefundStatus.TIMEOUT,
      mpesaPayoutStatus: MpesaPayoutStatus.UNKNOWN,
      mpesaFailureReason: "B2C request timed out",
    });
    expect(harness.ledger.settledAt).toBeNull();
    expect(harness.tx.ledgerEntry.updateMany).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      "[M-Pesa B2C retry-needed]",
      expect.objectContaining({ event: "payout-timeout", refundId: "refund-1" }),
    );
    warning.mockRestore();
  });

  it("allows a later correlated result to settle a timed-out refund", async () => {
    const harness = setup();
    await handleB2cTimeout({
      Result: {
        ConversationID: "conversation-1",
        OriginatorConversationID: "originator-1",
        ResultDesc: "B2C request timed out",
      },
    });

    await handleB2cResult(successCallback());

    expect(harness.getRefund()).toMatchObject({
      status: RefundStatus.COMPLETED,
      mpesaPayoutStatus: MpesaPayoutStatus.COMPLETED,
      mpesaReceiptNumber: "QWE1234567",
    });
    expect(harness.ledger.settledAt).toBeInstanceOf(Date);
  });

  it("completes a correlated withdrawal without crediting its reserved balance", async () => {
    const harness = setup(null, { ...initialWithdrawal });

    await expect(handleB2cResult(successCallback())).resolves.toMatchObject({
      kind: "withdrawal-completed",
      withdrawalId: "withdrawal-1",
    });
    expect(harness.getWithdrawal()).toMatchObject({
      mpesaPayoutStatus: MpesaPayoutStatus.COMPLETED,
      mpesaReceiptNumber: "QWE1234567",
      mpesaResultCode: 0,
    });
    expect(harness.getAvailableBalance()).toBe(0);

    await expect(handleB2cResult(successCallback())).resolves.toMatchObject({
      kind: "withdrawal-duplicate",
      withdrawalId: "withdrawal-1",
    });
    expect(harness.tx.driverWallet.update).not.toHaveBeenCalled();
  });

  it("restores a withdrawal exactly once after a confirmed B2C failure", async () => {
    const harness = setup(null, { ...initialWithdrawal });

    await expect(handleB2cResult(successCallback(2001))).resolves.toMatchObject({
      kind: "withdrawal-failed",
      withdrawalId: "withdrawal-1",
    });
    expect(harness.getWithdrawal()).toMatchObject({
      mpesaPayoutStatus: MpesaPayoutStatus.FAILED,
      mpesaResultCode: 2001,
      mpesaFailureReason: "Insufficient funds",
    });
    expect(harness.getAvailableBalance()).toBe(125);

    await handleB2cResult(successCallback(2001));
    expect(harness.getAvailableBalance()).toBe(125);
    expect(harness.tx.driverWallet.update).toHaveBeenCalledTimes(1);
  });

  it("does not finalize or restore a withdrawal when the successful callback amount mismatches", async () => {
    const harness = setup(null, { ...initialWithdrawal });
    const mismatchCallback = successCallback();
    mismatchCallback.Result.ResultParameters.ResultParameter[1] = {
      Key: "TransactionAmount",
      Value: 126,
    };

    await expect(handleB2cResult(mismatchCallback)).resolves.toMatchObject({
      kind: "withdrawal-mismatch",
      withdrawalId: "withdrawal-1",
    });
    expect(harness.getWithdrawal()?.mpesaPayoutStatus).toBe(MpesaPayoutStatus.SUBMITTED);
    expect(harness.getAvailableBalance()).toBe(0);
    expect(harness.tx.walletTransaction.updateMany).not.toHaveBeenCalled();
  });

  it("requires the withdrawal originator ID before accepting a callback", async () => {
    const harness = setup(null, { ...initialWithdrawal });
    const { OriginatorConversationID: _originatorId, ...result } = successCallback().Result;

    await expect(handleB2cResult({ Result: result })).resolves.toMatchObject({
      kind: "withdrawal-mismatch",
      withdrawalId: "withdrawal-1",
    });
    expect(harness.getWithdrawal()?.mpesaPayoutStatus).toBe(MpesaPayoutStatus.SUBMITTED);
    expect(harness.getAvailableBalance()).toBe(0);
    expect(harness.tx.walletTransaction.updateMany).not.toHaveBeenCalled();
  });

  it("keeps a timed-out withdrawal reserved and accepts a later successful result", async () => {
    const harness = setup(null, { ...initialWithdrawal });
    const timeoutCallback = {
      Result: {
        ConversationID: "conversation-1",
        OriginatorConversationID: "originator-1",
        ResultDesc: "B2C request timed out",
      },
    };

    await expect(handleB2cTimeout(timeoutCallback)).resolves.toMatchObject({
      kind: "withdrawal-timeout",
      withdrawalId: "withdrawal-1",
    });
    expect(harness.getWithdrawal()?.mpesaPayoutStatus).toBe(MpesaPayoutStatus.UNKNOWN);
    expect(harness.getAvailableBalance()).toBe(0);

    await handleB2cResult(successCallback());
    expect(harness.getWithdrawal()?.mpesaPayoutStatus).toBe(MpesaPayoutStatus.COMPLETED);
    expect(harness.getAvailableBalance()).toBe(0);
  });
});
