import { DriverVerificationStatus, MpesaPayoutStatus, UserRole, WalletTransactionType } from "@prisma/client";
import { prisma } from "../db";
import { config } from "../config";
import { initiateB2CPayout } from "./darajaClient";
import { getMyDriverWallet, withdrawDriverFunds } from "./driverWalletService";

jest.mock("../db", () => ({
  prisma: {
    driver: { findUnique: jest.fn() },
    driverWallet: { findUnique: jest.fn() },
    walletTransaction: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock("../config", () => ({
  config: { paymentMode: "mock", mpesaLiveWithdrawalsEnabled: false },
}));

jest.mock("./darajaClient", () => ({
  normalizeMpesaPhoneNumber: jest.fn((phone: string) => phone.startsWith("0") ? `254${phone.slice(1)}` : phone),
  initiateB2CPayout: jest.fn(),
}));

const user = { userId: "driver-user-1", role: UserRole.DRIVER };
const approvedDriver = {
  id: "driver-1",
  verified: true,
  verificationStatus: DriverVerificationStatus.APPROVED,
};

function setupWithdrawal(balance = 500, existingInsideTransaction = false) {
  let currentBalance = balance;
  const savedWithdrawal: Record<string, unknown> = {
    id: "withdrawal-1",
    driverWalletId: "driver-wallet-1",
    type: WalletTransactionType.WITHDRAWAL,
    amount: 250,
    idempotencyKey: "driver-withdrawal:driver-wallet-1:request-key-123",
    mpesaPhoneNumber: "254712345678",
    mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
    mpesaAmount: 250,
    mpesaConversationId: null,
    mpesaOriginatorConversationId: null,
    mpesaFailureReason: null,
    note: "Mock payout simulation (no external transfer)",
  };
  let transactionFinished = false;
  (prisma.driver.findUnique as jest.Mock).mockResolvedValue(approvedDriver);
  (prisma.driverWallet.findUnique as jest.Mock).mockImplementation(async () => ({
    id: "driver-wallet-1",
    driverId: "driver-1",
    availableBalance: currentBalance,
    pendingBalance: 0,
    totalEarned: 1000,
  }));
  (prisma.walletTransaction.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
    if (where.id === "withdrawal-1") return { ...savedWithdrawal };
    return null;
  });
  (prisma.walletTransaction.updateMany as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(savedWithdrawal, data);
    return { count: 1 };
  });
  (prisma.$transaction as jest.Mock).mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
    const tx = {
      driverWallet: {
        upsert: jest.fn().mockResolvedValue({ id: "driver-wallet-1", availableBalance: currentBalance }),
        updateMany: jest.fn(async () => {
          if (currentBalance < 250) return { count: 0 };
          currentBalance -= 250;
          return { count: 1 };
        }),
      },
      walletTransaction: {
        findUnique: jest.fn().mockResolvedValue(existingInsideTransaction ? { ...savedWithdrawal } : null),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(savedWithdrawal, data);
          return { ...savedWithdrawal };
        }),
      },
    };
    const result = await callback(tx);
    transactionFinished = true;
    return result;
  });
  (initiateB2CPayout as jest.Mock).mockImplementation(async () => {
    expect(transactionFinished).toBe(true);
    return {
      amount: 250,
      conversationId: "mock-conversation",
      originatorConversationId: "mock-originator",
      responseCode: "0",
      responseDescription: "Mock accepted",
    };
  });
  return {
    getBalance: () => currentBalance,
    savedWithdrawal,
  };
}

describe("driver wallet and withdrawals", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    config.paymentMode = "mock";
    config.mpesaLiveWithdrawalsEnabled = false;
  });

  it("returns authoritative persisted balances and recent withdrawals", async () => {
    (prisma.driver.findUnique as jest.Mock).mockResolvedValue(approvedDriver);
    (prisma.driverWallet.findUnique as jest.Mock).mockResolvedValue({
      availableBalance: 77.25,
      pendingBalance: 12.5,
      totalEarned: 100,
      transactions: [
        {
          id: "withdrawal-1",
          amount: 25,
          mpesaPayoutStatus: MpesaPayoutStatus.COMPLETED,
          mpesaReceiptNumber: "QWE123",
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
      ],
    });

    await expect(getMyDriverWallet(user)).resolves.toMatchObject({
      availableBalance: 77.25,
      pendingBalance: 12.5,
      totalEarned: 100,
      withdrawals: [{ id: "withdrawal-1", amount: 25, mpesaPayoutStatus: MpesaPayoutStatus.COMPLETED }],
    });
  });

  it("reserves funds atomically before making a mock B2C call", async () => {
    const harness = setupWithdrawal();

    const withdrawal = await withdrawDriverFunds(user, {
      amount: 250,
      phoneNumber: "0712345678",
      idempotencyKey: "request-key-123",
    });

    expect(harness.getBalance()).toBe(250);
    expect(initiateB2CPayout).toHaveBeenCalledWith(expect.objectContaining({
      amount: 250,
      phoneNumber: "254712345678",
    }));
    expect(withdrawal).toMatchObject({
      type: WalletTransactionType.WITHDRAWAL,
      amount: 250,
      mpesaPayoutStatus: MpesaPayoutStatus.COMPLETED,
      mpesaConversationId: "mock-conversation",
    });
  });

  it("rejects a withdrawal exceeding the available balance without calling Daraja", async () => {
    setupWithdrawal(100);

    await expect(withdrawDriverFunds(user, {
      amount: 250,
      phoneNumber: "0712345678",
      idempotencyKey: "request-key-123",
    })).rejects.toMatchObject({ statusCode: 409, message: "Insufficient available balance for this withdrawal" });
    expect(initiateB2CPayout).not.toHaveBeenCalled();
  });

  it("returns an existing idempotent request without initiating a second payout", async () => {
    const existing = {
      id: "withdrawal-1",
      driverWalletId: "driver-wallet-1",
      type: WalletTransactionType.WITHDRAWAL,
      amount: 250,
      idempotencyKey: "driver-withdrawal:driver-wallet-1:request-key-123",
      mpesaPhoneNumber: "254712345678",
      mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTED,
    };
    (prisma.driver.findUnique as jest.Mock).mockResolvedValue(approvedDriver);
    (prisma.driverWallet.findUnique as jest.Mock).mockResolvedValue({ id: "driver-wallet-1" });
    (prisma.walletTransaction.findUnique as jest.Mock).mockResolvedValue(existing);

    await expect(withdrawDriverFunds(user, {
      amount: 250,
      phoneNumber: "0712345678",
      idempotencyKey: "request-key-123",
    })).resolves.toEqual(existing);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(initiateB2CPayout).not.toHaveBeenCalled();
  });

  it("does not re-initiate a request discovered by the reservation transaction", async () => {
    const harness = setupWithdrawal(250, true);

    await expect(withdrawDriverFunds(user, {
      amount: 250,
      phoneNumber: "0712345678",
      idempotencyKey: "request-key-123",
    })).resolves.toMatchObject({
      id: "withdrawal-1",
      mpesaPayoutStatus: MpesaPayoutStatus.SUBMITTING,
    });

    expect(harness.getBalance()).toBe(250);
    expect(initiateB2CPayout).not.toHaveBeenCalled();
  });

  it("keeps live payouts disabled until the explicit configuration flag is enabled", async () => {
    config.paymentMode = "live";
    (prisma.driver.findUnique as jest.Mock).mockResolvedValue(approvedDriver);

    await expect(withdrawDriverFunds(user, {
      amount: 250,
      phoneNumber: "0712345678",
      idempotencyKey: "request-key-123",
    })).rejects.toMatchObject({
      statusCode: 503,
      message: "Live M-Pesa withdrawals are disabled by configuration",
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(initiateB2CPayout).not.toHaveBeenCalled();
  });

  it("keeps funds reserved when a live provider request has an ambiguous outcome", async () => {
    const harness = setupWithdrawal();
    config.paymentMode = "live";
    config.mpesaLiveWithdrawalsEnabled = true;
    (initiateB2CPayout as jest.Mock).mockRejectedValue(new Error("network timeout"));

    const withdrawal = await withdrawDriverFunds(user, {
      amount: 250,
      phoneNumber: "0712345678",
      idempotencyKey: "request-key-123",
    });

    expect(harness.getBalance()).toBe(250);
    expect(withdrawal).toMatchObject({
      mpesaPayoutStatus: MpesaPayoutStatus.UNKNOWN,
      mpesaFailureReason: "M-Pesa payout outcome is unknown; funds remain reserved pending reconciliation",
    });
  });
});
