"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleB2cResult = handleB2cResult;
exports.handleB2cTimeout = handleB2cTimeout;
exports.initiateApprovedMpesaRefund = initiateApprovedMpesaRefund;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const config_1 = require("../config");
const darajaClient_1 = require("./darajaClient");
const driverWalletService_1 = require("./driverWalletService");
function asRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value
        : null;
}
function getResultParameter(parameters, key) {
    const record = asRecord(parameters);
    const items = record?.ResultParameter;
    if (!Array.isArray(items)) {
        return undefined;
    }
    const match = items.map(asRecord).find((item) => item?.Key === key);
    return match?.Value;
}
function parseB2cCallback(body, requireResultCode) {
    const envelope = asRecord(body);
    const result = asRecord(envelope?.Result);
    const conversationId = result?.ConversationID;
    const rawResultCode = result?.ResultCode;
    const resultCode = typeof rawResultCode === "number" ||
        (typeof rawResultCode === "string" && rawResultCode.trim() !== "")
        ? Number(rawResultCode)
        : null;
    if (typeof conversationId !== "string" ||
        !conversationId.trim() ||
        (requireResultCode && (resultCode === null || !Number.isSafeInteger(resultCode))) ||
        (resultCode !== null && !Number.isSafeInteger(resultCode))) {
        throw new AppError_1.AppError("Invalid M-Pesa B2C callback payload", 400);
    }
    const resultParameters = asRecord(result?.ResultParameters)?.ResultParameter;
    const rawAmount = getResultParameter({ ResultParameter: resultParameters }, "TransactionAmount");
    const transactionAmount = typeof rawAmount === "number" ||
        (typeof rawAmount === "string" && rawAmount.trim() !== "")
        ? Number(rawAmount)
        : undefined;
    if (transactionAmount !== undefined && !Number.isSafeInteger(transactionAmount)) {
        throw new AppError_1.AppError("Invalid M-Pesa B2C transaction amount", 400);
    }
    const rawReceipt = getResultParameter({ ResultParameter: resultParameters }, "TransactionReceipt");
    const rawReceiverName = getResultParameter({ ResultParameter: resultParameters }, "ReceiverPartyPublicName");
    return {
        conversationId: conversationId.trim(),
        originatorConversationId: typeof result?.OriginatorConversationID === "string"
            ? result.OriginatorConversationID.trim()
            : undefined,
        resultCode,
        resultDescription: typeof result?.ResultDesc === "string" && result.ResultDesc.trim()
            ? result.ResultDesc.trim()
            : "M-Pesa B2C transaction did not complete",
        transactionReceipt: typeof rawReceipt === "string" && rawReceipt.trim() ? rawReceipt.trim() : undefined,
        transactionAmount,
        receiverPartyPublicName: typeof rawReceiverName === "string" && rawReceiverName.trim()
            ? rawReceiverName.trim()
            : undefined,
    };
}
function isTerminalRefundStatus(status) {
    return status === client_1.RefundStatus.COMPLETED || status === client_1.RefundStatus.FAILED;
}
function isAwaitingB2cResult(status, payoutStatus) {
    return ((status === client_1.RefundStatus.PENDING || status === client_1.RefundStatus.TIMEOUT) &&
        (payoutStatus === client_1.MpesaPayoutStatus.SUBMITTED || payoutStatus === client_1.MpesaPayoutStatus.UNKNOWN));
}
async function findRefundForCallback(tx, callback) {
    const refund = await tx.refund.findUnique({
        where: { mpesaConversationId: callback.conversationId },
    });
    if (!refund) {
        return { kind: "unknown", conversationId: callback.conversationId };
    }
    if (isTerminalRefundStatus(refund.status)) {
        return { kind: "duplicate", refundId: refund.id };
    }
    if (!isAwaitingB2cResult(refund.status, refund.mpesaPayoutStatus)) {
        return { kind: "ignored", refundId: refund.id };
    }
    if (callback.originatorConversationId &&
        callback.originatorConversationId !== refund.mpesaOriginatorConversationId) {
        return {
            kind: "mismatch",
            refundId: refund.id,
            conversationId: callback.conversationId,
            reason: "Originator conversation ID did not match the stored payout",
        };
    }
    return { kind: "ready", refund };
}
async function processB2cResultTx(tx, callback) {
    const match = await findRefundForCallback(tx, callback);
    if (match.kind === "unknown") {
        const withdrawalOutcome = await (0, driverWalletService_1.processDriverWithdrawalResultTx)(tx, callback);
        if (withdrawalOutcome)
            return withdrawalOutcome;
    }
    if (match.kind !== "ready") {
        return match;
    }
    const refund = match.refund;
    if (callback.resultCode === 0) {
        if (!callback.transactionReceipt ||
            callback.transactionAmount === undefined ||
            refund.mpesaAmount === null ||
            callback.transactionAmount !== refund.mpesaAmount) {
            return {
                kind: "mismatch",
                refundId: refund.id,
                conversationId: callback.conversationId,
                reason: "Successful B2C result did not match the stored amount or receipt",
            };
        }
        const updated = await tx.refund.updateMany({
            where: {
                id: refund.id,
                status: { in: [client_1.RefundStatus.PENDING, client_1.RefundStatus.TIMEOUT] },
                mpesaPayoutStatus: { in: [client_1.MpesaPayoutStatus.SUBMITTED, client_1.MpesaPayoutStatus.UNKNOWN] },
                mpesaConversationId: callback.conversationId,
                ...(callback.originatorConversationId
                    ? { mpesaOriginatorConversationId: callback.originatorConversationId }
                    : {}),
            },
            data: {
                status: client_1.RefundStatus.COMPLETED,
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.COMPLETED,
                mpesaReceiptNumber: callback.transactionReceipt,
                mpesaResultCode: callback.resultCode,
                mpesaFailureReason: null,
            },
        });
        if (updated.count !== 1) {
            return { kind: "race", refundId: refund.id };
        }
        const ledgerUpdate = await tx.ledgerEntry.updateMany({
            where: {
                referenceId: refund.id,
                idempotencyKey: `refund-issued:${refund.id}`,
                settledAt: null,
            },
            data: { settledAt: new Date() },
        });
        if (ledgerUpdate.count !== 1) {
            throw new AppError_1.AppError("Refund ledger entry is missing or already settled", 409);
        }
        return { kind: "completed", refundId: refund.id };
    }
    const updated = await tx.refund.updateMany({
        where: {
            id: refund.id,
            status: { in: [client_1.RefundStatus.PENDING, client_1.RefundStatus.TIMEOUT] },
            mpesaPayoutStatus: { in: [client_1.MpesaPayoutStatus.SUBMITTED, client_1.MpesaPayoutStatus.UNKNOWN] },
            mpesaConversationId: callback.conversationId,
            ...(callback.originatorConversationId
                ? { mpesaOriginatorConversationId: callback.originatorConversationId }
                : {}),
        },
        data: {
            status: client_1.RefundStatus.FAILED,
            mpesaPayoutStatus: client_1.MpesaPayoutStatus.FAILED,
            mpesaResultCode: callback.resultCode,
            mpesaFailureReason: callback.resultDescription,
        },
    });
    return updated.count === 1
        ? { kind: "failed", refundId: refund.id }
        : { kind: "race", refundId: refund.id };
}
function logB2cOutcome(outcome, callback) {
    if (outcome.kind === "unknown") {
        console.warn("[M-Pesa B2C reconciliation-needed]", {
            event: "unknown-conversation",
            conversationId: outcome.conversationId,
        });
    }
    else if (outcome.kind === "mismatch") {
        console.warn("[M-Pesa B2C reconciliation-needed]", {
            event: "callback-mismatch",
            refundId: outcome.refundId,
            conversationId: outcome.conversationId,
            reason: outcome.reason,
        });
    }
    else if (outcome.kind === "failed") {
        console.warn("[M-Pesa B2C reconciliation-needed]", {
            event: "payout-failed",
            refundId: outcome.refundId,
            conversationId: callback.conversationId,
            resultCode: callback.resultCode,
            reason: callback.resultDescription,
        });
    }
    else if (outcome.kind === "withdrawal-failed") {
        console.warn("[M-Pesa withdrawal reconciliation-needed]", {
            event: "payout-failed",
            withdrawalId: outcome.withdrawalId,
            conversationId: callback.conversationId,
            resultCode: callback.resultCode,
            reason: callback.resultDescription,
        });
    }
    else if (outcome.kind === "withdrawal-mismatch") {
        console.warn("[M-Pesa withdrawal reconciliation-needed]", {
            event: "callback-mismatch",
            withdrawalId: outcome.withdrawalId,
            conversationId: callback.conversationId,
            reason: outcome.reason,
        });
    }
}
async function handleB2cResult(body) {
    const callback = parseB2cCallback(body, true);
    const outcome = await db_1.prisma.$transaction((tx) => processB2cResultTx(tx, callback), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    logB2cOutcome(outcome, callback);
    return outcome;
}
async function handleB2cTimeout(body) {
    const callback = parseB2cCallback(body, false);
    const outcome = await db_1.prisma.$transaction(async (tx) => {
        const match = await findRefundForCallback(tx, callback);
        if (match.kind === "unknown") {
            const withdrawalOutcome = await (0, driverWalletService_1.processDriverWithdrawalTimeoutTx)(tx, callback);
            if (withdrawalOutcome)
                return withdrawalOutcome;
        }
        if (match.kind !== "ready") {
            return match;
        }
        if (match.refund.status === client_1.RefundStatus.TIMEOUT) {
            return { kind: "duplicate", refundId: match.refund.id };
        }
        const updated = await tx.refund.updateMany({
            where: {
                id: match.refund.id,
                status: client_1.RefundStatus.PENDING,
                mpesaPayoutStatus: { in: [client_1.MpesaPayoutStatus.SUBMITTED, client_1.MpesaPayoutStatus.UNKNOWN] },
                mpesaConversationId: callback.conversationId,
                ...(callback.originatorConversationId
                    ? { mpesaOriginatorConversationId: callback.originatorConversationId }
                    : {}),
            },
            data: {
                status: client_1.RefundStatus.TIMEOUT,
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.UNKNOWN,
                mpesaResultCode: callback.resultCode,
                mpesaFailureReason: callback.resultDescription,
            },
        });
        return updated.count === 1
            ? { kind: "timeout", refundId: match.refund.id }
            : { kind: "race", refundId: match.refund.id };
    }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    if (outcome.kind === "unknown") {
        console.warn("[M-Pesa B2C reconciliation-needed]", {
            event: "unknown-timeout-conversation",
            conversationId: outcome.conversationId,
        });
    }
    else if (outcome.kind === "timeout") {
        console.warn("[M-Pesa B2C retry-needed]", {
            event: "payout-timeout",
            refundId: outcome.refundId,
            conversationId: callback.conversationId,
            reason: callback.resultDescription,
        });
    }
    else if (outcome.kind === "mismatch") {
        console.warn("[M-Pesa B2C reconciliation-needed]", {
            event: "timeout-callback-mismatch",
            refundId: outcome.refundId,
            conversationId: outcome.conversationId,
            reason: outcome.reason,
        });
    }
    else if (outcome.kind === "withdrawal-timeout") {
        console.warn("[M-Pesa withdrawal reconciliation-needed]", {
            event: "payout-timeout",
            withdrawalId: outcome.withdrawalId,
            conversationId: callback.conversationId,
            reason: callback.resultDescription,
        });
    }
    else if (outcome.kind === "withdrawal-mismatch") {
        console.warn("[M-Pesa withdrawal reconciliation-needed]", {
            event: "timeout-callback-mismatch",
            withdrawalId: outcome.withdrawalId,
            conversationId: callback.conversationId,
            reason: outcome.reason,
        });
    }
    return outcome;
}
async function initiateApprovedMpesaRefund(refundId) {
    if (config_1.config.paymentMode === "live" &&
        (config_1.config.environment === "production" || !config_1.config.mpesaLiveRefundsEnabled)) {
        console.warn("[M-Pesa refund] Live B2C payouts are disabled until B2C result and timeout callbacks are implemented.");
        throw new AppError_1.AppError("Live M-Pesa refunds are disabled pending B2C callback handling", 503);
    }
    const refund = await db_1.prisma.refund.findUnique({
        where: { id: refundId },
        include: {
            payment: {
                include: {
                    attempts: {
                        where: { status: client_1.PaymentAttemptStatus.SUCCESS },
                        orderBy: { updatedAt: "desc" },
                    },
                },
            },
        },
    });
    if (!refund) {
        throw new AppError_1.AppError("Refund not found", 404);
    }
    if (refund.status !== client_1.RefundStatus.PENDING || refund.payment.status !== client_1.PaymentStatus.CONFIRMED) {
        throw new AppError_1.AppError("Only pending refunds for confirmed payments may be paid out", 409);
    }
    const successfulAttempt = refund.payment.attempts.find((attempt) => attempt.payerPhone);
    if (!successfulAttempt?.payerPhone) {
        throw new AppError_1.AppError("M-Pesa payer phone is not available for this refund", 409);
    }
    const amount = (0, darajaClient_1.roundMpesaAmount)(Number(refund.amount));
    if (refund.mpesaPayoutStatus === client_1.MpesaPayoutStatus.SUBMITTED) {
        return refund;
    }
    if (refund.mpesaPayoutStatus !== client_1.MpesaPayoutStatus.NOT_STARTED) {
        throw new AppError_1.AppError("Refund payout is already in progress or requires reconciliation", 409);
    }
    const claim = await db_1.prisma.refund.updateMany({
        where: {
            id: refund.id,
            status: client_1.RefundStatus.PENDING,
            mpesaPayoutStatus: client_1.MpesaPayoutStatus.NOT_STARTED,
        },
        data: {
            mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTING,
            mpesaAmount: amount,
        },
    });
    if (claim.count !== 1) {
        throw new AppError_1.AppError("Refund payout is already in progress; refresh and retry", 409);
    }
    try {
        const payout = await (0, darajaClient_1.initiateB2CPayout)({
            amount: Number(refund.amount),
            phoneNumber: successfulAttempt.payerPhone,
            remarks: refund.reason?.slice(0, 100) || `CarGo refund ${refund.id}`,
            occasion: refund.id.slice(0, 20),
        });
        if (payout.amount !== amount) {
            throw new AppError_1.AppError("Daraja payout amount did not match the reserved refund amount", 502);
        }
        const saved = await db_1.prisma.refund.updateMany({
            where: {
                id: refund.id,
                status: client_1.RefundStatus.PENDING,
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTING,
            },
            data: {
                mpesaConversationId: payout.conversationId,
                mpesaOriginatorConversationId: payout.originatorConversationId,
                mpesaAmount: payout.amount,
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTED,
            },
        });
        if (saved.count !== 1) {
            throw new AppError_1.AppError("B2C payout was accepted but could not be correlated locally", 409);
        }
        const updatedRefund = await db_1.prisma.refund.findUnique({ where: { id: refund.id } });
        if (!updatedRefund) {
            throw new AppError_1.AppError("Refund not found after B2C initiation", 404);
        }
        return updatedRefund;
    }
    catch (error) {
        await db_1.prisma.refund.updateMany({
            where: {
                id: refund.id,
                status: client_1.RefundStatus.PENDING,
                mpesaPayoutStatus: client_1.MpesaPayoutStatus.SUBMITTING,
            },
            data: { mpesaPayoutStatus: client_1.MpesaPayoutStatus.UNKNOWN },
        });
        throw error;
    }
}
