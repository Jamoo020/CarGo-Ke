"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMyDriverWallet = getMyDriverWallet;
exports.withdrawDriverFunds = withdrawDriverFunds;
exports.processDriverWithdrawalResultTx = processDriverWithdrawalResultTx;
exports.processDriverWithdrawalTimeoutTx = processDriverWithdrawalTimeoutTx;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const config_1 = require("../config");
const darajaClient_1 = require("./darajaClient");
const money_1 = require("../lib/money");
async function getApprovedDriver(currentUser) {
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers may access their wallet", 403);
    }
    const driver = await db_1.prisma.driver.findUnique({
        where: { userId: currentUser.userId },
        select: { id: true, verified: true, verificationStatus: true },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver profile not found", 404);
    }
    if (!driver.verified || driver.verificationStatus !== client_1.DriverVerificationStatus.APPROVED) {
        throw new AppError_1.AppError("Driver account must be approved to access wallet withdrawals", 403);
    }
    return driver;
}
async function getMyDriverWallet(currentUser) {
    const driver = await getApprovedDriver(currentUser);
    const wallet = await db_1.prisma.driverWallet.findUnique({
        where: { driverId: driver.id },
        include: {
            transactions: {
                where: { type: client_1.WalletTransactionType.WITHDRAWAL },
                orderBy: { createdAt: "desc" },
                take: 25,
                select: {
                    id: true,
                    amount: true,
                    note: true,
                    mpesaPayoutStatus: true,
                    mpesaAmount: true,
                    mpesaReceiptNumber: true,
                    mpesaFailureReason: true,
                    createdAt: true,
                },
            },
        },
    });
    return {
        availableBalance: Number(wallet?.availableBalance ?? 0),
        pendingBalance: Number(wallet?.pendingBalance ?? 0),
        totalEarned: Number(wallet?.totalEarned ?? 0),
        withdrawals: (wallet?.transactions ?? []).map((transaction) => ({
            ...transaction,
            amount: Number(transaction.amount),
        })),
    };
}
function isConcurrentWrite(error) {
    return typeof error === "object" && error !== null && "code" in error
        && (error.code === "P2002" || error.code === "P2034");
}
function validateWithdrawalInput(input) {
    if (typeof input.amount !== "number" || !Number.isSafeInteger(input.amount) || input.amount <= 0) {
        throw new AppError_1.AppError("amount must be a positive whole number of Kenyan shillings", 400);
    }
    if (typeof input.phoneNumber !== "string" || !input.phoneNumber.trim()) {
        throw new AppError_1.AppError("phoneNumber is required", 400);
    }
    if (typeof input.idempotencyKey !== "string" ||
        input.idempotencyKey.trim().length < 8 ||
        input.idempotencyKey.trim().length > 128) {
        throw new AppError_1.AppError("idempotencyKey must be between 8 and 128 characters", 400);
    }
    return {
        amount: input.amount,
        phoneNumber: (0, darajaClient_1.normalizeMpesaPhoneNumber)(input.phoneNumber),
        idempotencyKey: input.idempotencyKey.trim(),
    };
}
async function getExistingWithdrawal(idempotencyKey) {
    return db_1.prisma.walletTransaction.findUnique({ where: { idempotencyKey } });
}
function verifyExistingWithdrawal(existing, driverWalletId, amount, phoneNumber) {
    if (existing.type !== client_1.WalletTransactionType.WITHDRAWAL ||
        existing.driverWalletId !== driverWalletId ||
        (0, money_1.toCents)(existing.amount) !== (0, money_1.toCents)(amount) ||
        existing.mpesaPhoneNumber !== phoneNumber) {
        throw new AppError_1.AppError("idempotencyKey has already been used for a different request", 409);
    }
    return existing;
}
async function reserveWithdrawal(currentUser, amount, phoneNumber, idempotencyKey) {
    const driver = await getApprovedDriver(currentUser);
    const result = await db_1.prisma.$transaction(async (tx) => {
        const driverWallet = await tx.driverWallet.upsert({
            where: { driverId: driver.id },
            create: { driverId: driver.id, availableBalance: 0, pendingBalance: 0, totalEarned: 0 },
            update: {},
        });
        const scopedIdempotencyKey = `driver-withdrawal:${driverWallet.id}:${idempotencyKey}`;
        const existing = await tx.walletTransaction.findUnique({
            where: { idempotencyKey: scopedIdempotencyKey },
        });
        if (existing) {
            return {
                withdrawal: verifyExistingWithdrawal(existing, driverWallet.id, amount, phoneNumber),
                shouldInitiate: false,
            };
        }
        const unresolvedWithdrawal = await tx.walletTransaction.findFirst({
            where: {
                driverWalletId: driverWallet.id,
                type: client_1.WalletTransactionType.WITHDRAWAL,
                mpesaPayoutStatus: {
                    in: [
                        client_1.MpesaPayoutStatus.SUBMITTING,
                        client_1.MpesaPayoutStatus.SUBMITTED,
                        client_1.MpesaPayoutStatus.UNKNOWN,
                    ],
                },
            },
            select: { id: true },
        });
        if (unresolvedWithdrawal) {
            throw new AppError_1.AppError("A previous withdrawal is still being processed or reconciled", 409);
        }
        const debit = await tx.driverWallet.updateMany({
            where: { id: driverWallet.id, availableBalance: { gte: amount } },
            data: { availableBalance: { decrement: amount } },
        });
        if (debit.count !== 1) {
            throw new AppError_1.AppError("Insufficient available balance for this withdrawal", 409);
        }
        const withdrawal = await tx.walletTransaction.create({
            data: {
                driverWalletId: driverWallet.id,
                type: client_1.WalletTransactionType.WITHDRAWAL,
                amount,
                idempotencyKey: scopedIdempotencyKey,
                mpesaPhoneNumber: phoneNumber,
                mpesaAmount: amount,
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTING,
                note: config_1.config.paymentMode === "mock"
                    ? "Mock payout simulation (no external transfer)"
                    : "M-Pesa driver withdrawal",
            },
        });
        return { withdrawal, shouldInitiate: true };
    }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    return result;
}
async function savePayoutResult(withdrawalId, payout, status, failureReason = null) {
    if (!Number.isSafeInteger(payout.amount) || payout.amount <= 0) {
        throw new AppError_1.AppError("Daraja returned an invalid payout amount", 502);
    }
    const result = await db_1.prisma.walletTransaction.updateMany({
        where: {
            id: withdrawalId,
            type: client_1.WalletTransactionType.WITHDRAWAL,
            mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTING,
        },
        data: {
            mpesaConversationId: payout.conversationId,
            mpesaOriginatorConversationId: payout.originatorConversationId,
            mpesaAmount: payout.amount,
            mpesaPayoutStatus: status,
            mpesaFailureReason: failureReason,
        },
    });
    if (result.count !== 1) {
        throw new AppError_1.AppError("M-Pesa payout was accepted but could not be correlated locally", 409);
    }
    const updated = await db_1.prisma.walletTransaction.findUnique({ where: { id: withdrawalId } });
    if (!updated) {
        throw new AppError_1.AppError("Withdrawal not found after payout initiation", 404);
    }
    return updated;
}
async function withdrawDriverFunds(currentUser, rawInput) {
    const input = validateWithdrawalInput(rawInput);
    if (config_1.config.paymentMode === "live" && !config_1.config.mpesaLiveWithdrawalsEnabled) {
        throw new AppError_1.AppError("Live M-Pesa withdrawals are disabled by configuration", 503);
    }
    const driver = await getApprovedDriver(currentUser);
    const wallet = await db_1.prisma.driverWallet.findUnique({ where: { driverId: driver.id } });
    if (!wallet) {
        throw new AppError_1.AppError("Insufficient available balance for this withdrawal", 409);
    }
    const idempotencyKey = `driver-withdrawal:${wallet.id}:${input.idempotencyKey}`;
    const prior = await getExistingWithdrawal(idempotencyKey);
    if (prior) {
        return verifyExistingWithdrawal(prior, wallet.id, input.amount, input.phoneNumber);
    }
    let reservation;
    try {
        reservation = await reserveWithdrawal(currentUser, input.amount, input.phoneNumber, input.idempotencyKey);
    }
    catch (error) {
        if (isConcurrentWrite(error)) {
            const raced = await getExistingWithdrawal(idempotencyKey);
            if (raced) {
                return verifyExistingWithdrawal(raced, wallet.id, input.amount, input.phoneNumber);
            }
            throw new AppError_1.AppError("Wallet changed during withdrawal; refresh and try again", 409);
        }
        throw error;
    }
    const { withdrawal, shouldInitiate } = reservation;
    if (!shouldInitiate) {
        return withdrawal;
    }
    if (withdrawal.mpesaPayoutStatus !== client_1.MpesaPayoutStatus.SUBMITTING) {
        return withdrawal;
    }
    try {
        const payout = await (0, darajaClient_1.initiateB2CPayout)({
            amount: input.amount,
            phoneNumber: input.phoneNumber,
            remarks: `CarGo driver withdrawal ${withdrawal.id.slice(0, 20)}`,
            occasion: withdrawal.id.slice(0, 20),
        });
        if (payout.amount !== input.amount) {
            await db_1.prisma.walletTransaction.updateMany({
                where: { id: withdrawal.id, mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTING },
                data: {
                    mpesaConversationId: payout.conversationId,
                    mpesaOriginatorConversationId: payout.originatorConversationId,
                    mpesaAmount: payout.amount,
                    mpesaPayoutStatus: client_1.MpesaPayoutStatus.UNKNOWN,
                    mpesaFailureReason: "Provider amount differed from the reserved withdrawal amount",
                },
            });
            throw new AppError_1.AppError("M-Pesa payout amount did not match the reserved withdrawal", 502);
        }
        const status = config_1.config.paymentMode === "mock"
            ? client_1.MpesaPayoutStatus.COMPLETED
            : client_1.MpesaPayoutStatus.SUBMITTED;
        return await savePayoutResult(withdrawal.id, payout, status);
    }
    catch (error) {
        if (config_1.config.paymentMode === "mock") {
            throw error;
        }
        const reason = error instanceof AppError_1.AppError
            ? error.message
            : "M-Pesa payout outcome is unknown; funds remain reserved pending reconciliation";
        await db_1.prisma.walletTransaction.updateMany({
            where: {
                id: withdrawal.id,
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTING,
            },
            data: {
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.UNKNOWN,
                mpesaFailureReason: reason,
            },
        });
        const updated = await db_1.prisma.walletTransaction.findUnique({ where: { id: withdrawal.id } });
        if (!updated)
            throw new AppError_1.AppError("Withdrawal not found after payout initiation", 404);
        return updated;
    }
}
async function findWithdrawalForCallback(tx, callback) {
    return tx.walletTransaction.findUnique({
        where: { mpesaConversationId: callback.conversationId },
    });
}
async function processDriverWithdrawalResultTx(tx, callback) {
    const withdrawal = await findWithdrawalForCallback(tx, callback);
    if (!withdrawal || withdrawal.type !== client_1.WalletTransactionType.WITHDRAWAL)
        return null;
    if (withdrawal.mpesaPayoutStatus === client_1.MpesaPayoutStatus.COMPLETED ||
        withdrawal.mpesaPayoutStatus === client_1.MpesaPayoutStatus.FAILED) {
        return { kind: "withdrawal-duplicate", withdrawalId: withdrawal.id };
    }
    if (withdrawal.mpesaPayoutStatus !== client_1.MpesaPayoutStatus.SUBMITTED &&
        withdrawal.mpesaPayoutStatus !== client_1.MpesaPayoutStatus.UNKNOWN) {
        return { kind: "withdrawal-ignored", withdrawalId: withdrawal.id };
    }
    if (!callback.originatorConversationId ||
        callback.originatorConversationId !== withdrawal.mpesaOriginatorConversationId) {
        return {
            kind: "withdrawal-mismatch",
            withdrawalId: withdrawal.id,
            reason: "Originator conversation ID did not match the stored withdrawal",
        };
    }
    if (callback.resultCode === 0 && (!callback.transactionReceipt ||
        callback.transactionAmount === undefined ||
        withdrawal.mpesaAmount === null ||
        callback.transactionAmount !== withdrawal.mpesaAmount ||
        (0, money_1.toCents)(withdrawal.amount) !== (0, money_1.toCents)(withdrawal.mpesaAmount))) {
        return {
            kind: "withdrawal-mismatch",
            withdrawalId: withdrawal.id,
            reason: "Successful B2C result did not match the withdrawal amount or receipt",
        };
    }
    const succeeded = callback.resultCode === 0;
    const updated = await tx.walletTransaction.updateMany({
        where: {
            id: withdrawal.id,
            type: client_1.WalletTransactionType.WITHDRAWAL,
            mpesaPayoutStatus: { in: [client_1.MpesaPayoutStatus.SUBMITTED, client_1.MpesaPayoutStatus.UNKNOWN] },
            mpesaConversationId: callback.conversationId,
            mpesaOriginatorConversationId: callback.originatorConversationId,
        },
        data: {
            mpesaPayoutStatus: succeeded ? client_1.MpesaPayoutStatus.COMPLETED : client_1.MpesaPayoutStatus.FAILED,
            mpesaReceiptNumber: succeeded ? callback.transactionReceipt : undefined,
            mpesaResultCode: callback.resultCode,
            mpesaFailureReason: succeeded ? null : callback.resultDescription,
        },
    });
    if (updated.count !== 1) {
        return { kind: "withdrawal-race", withdrawalId: withdrawal.id };
    }
    if (!succeeded) {
        if (!withdrawal.driverWalletId) {
            throw new AppError_1.AppError("Withdrawal is missing its driver wallet", 409);
        }
        await tx.driverWallet.update({
            where: { id: withdrawal.driverWalletId },
            data: { availableBalance: { increment: withdrawal.amount } },
        });
    }
    return {
        kind: succeeded ? "withdrawal-completed" : "withdrawal-failed",
        withdrawalId: withdrawal.id,
    };
}
async function processDriverWithdrawalTimeoutTx(tx, callback) {
    const withdrawal = await findWithdrawalForCallback(tx, callback);
    if (!withdrawal || withdrawal.type !== client_1.WalletTransactionType.WITHDRAWAL)
        return null;
    if (withdrawal.mpesaPayoutStatus === client_1.MpesaPayoutStatus.UNKNOWN) {
        return { kind: "withdrawal-duplicate", withdrawalId: withdrawal.id };
    }
    if (withdrawal.mpesaPayoutStatus !== client_1.MpesaPayoutStatus.SUBMITTED) {
        return { kind: "withdrawal-ignored", withdrawalId: withdrawal.id };
    }
    if (!callback.originatorConversationId ||
        callback.originatorConversationId !== withdrawal.mpesaOriginatorConversationId) {
        return {
            kind: "withdrawal-mismatch",
            withdrawalId: withdrawal.id,
            reason: "Originator conversation ID did not match the stored withdrawal",
        };
    }
    const updated = await tx.walletTransaction.updateMany({
        where: {
            id: withdrawal.id,
            type: client_1.WalletTransactionType.WITHDRAWAL,
            mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTED,
            mpesaConversationId: callback.conversationId,
            mpesaOriginatorConversationId: callback.originatorConversationId,
        },
        data: {
            mpesaPayoutStatus: client_1.MpesaPayoutStatus.UNKNOWN,
            mpesaResultCode: callback.resultCode,
            mpesaFailureReason: callback.resultDescription,
        },
    });
    return updated.count === 1
        ? { kind: "withdrawal-timeout", withdrawalId: withdrawal.id }
        : { kind: "withdrawal-race", withdrawalId: withdrawal.id };
}
