"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRefund = createRefund;
exports.createRefundTx = createRefundTx;
const crypto_1 = __importDefault(require("crypto"));
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const authorizationService_1 = require("./authorizationService");
const money_1 = require("../lib/money");
async function createRefund(tripId, payload, currentUser) {
    return db_1.prisma.$transaction(async (tx) => createRefundTx(tx, tripId, payload, currentUser));
}
async function createRefundTx(tx, tripId, payload, currentUser) {
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser, tx);
    if (currentUser.role === client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Drivers may not initiate customer refunds", 403);
    }
    const payment = await tx.payment.findUnique({
        where: { tripId },
        include: { refunds: true },
    });
    if (!payment) {
        throw new AppError_1.AppError("Payment not found for this trip", 404);
    }
    if (payment.status !== client_1.PaymentStatus.CONFIRMED) {
        throw new AppError_1.AppError("Refunds may only be processed for confirmed payments", 400);
    }
    const amount = payload.amount;
    if (typeof amount !== "number" || Number.isNaN(amount) || amount <= 0) {
        throw new AppError_1.AppError("Refund amount must be a positive number", 400);
    }
    const reason = payload.reason?.trim();
    if (!reason) {
        throw new AppError_1.AppError("Refund reason is required", 400);
    }
    if (reason.length > 500) {
        throw new AppError_1.AppError("Refund reason must not exceed 500 characters", 400);
    }
    const requestKey = `refund-request:${payment.id}:${crypto_1.default
        .createHash("sha256")
        .update(`${amount}\n${reason}`)
        .digest("hex")}`;
    const existingRequest = await tx.refund.findUnique({ where: { requestKey } });
    if (existingRequest) {
        return existingRequest;
    }
    const alreadyRefundedCents = payment.refunds
        .filter((refund) => refund.status !== client_1.RefundStatus.FAILED)
        .reduce((sum, refund) => sum + (0, money_1.toCents)(refund.amount), 0);
    const refundableAmountCents = (0, money_1.toCents)(payment.amount) - alreadyRefundedCents;
    if (refundableAmountCents <= 0) {
        throw new AppError_1.AppError("Payment has already been fully refunded", 400);
    }
    if ((0, money_1.toCents)(amount) > refundableAmountCents) {
        throw new AppError_1.AppError("Refund amount exceeds refundable balance", 400);
    }
    const tripWallet = await tx.tripWallet.findUnique({
        where: { tripId },
    });
    if (!tripWallet) {
        throw new AppError_1.AppError("Trip wallet not found for refund processing", 400);
    }
    const updatedTripWalletCount = await tx.tripWallet.updateMany({
        where: { id: tripWallet.id, refundAmount: tripWallet.refundAmount },
        data: {
            refundAmount: (0, money_1.fromCents)((0, money_1.toCents)(tripWallet.refundAmount) + (0, money_1.toCents)(amount)),
        },
    });
    if (updatedTripWalletCount.count !== 1) {
        throw new AppError_1.AppError("Refund could not be completed due to concurrent modification. Please retry.", 409);
    }
    const refund = await tx.refund.create({
        data: {
            tripId,
            paymentId: payment.id,
            customerId: trip.customerId ?? payment.customerId,
            amount,
            status: client_1.RefundStatus.PENDING,
            reason,
            requestKey,
        },
    });
    await tx.ledgerEntry.create({
        data: {
            tripId,
            eventType: client_1.LedgerEventType.REFUND_ISSUED,
            amountCents: (0, money_1.toCents)(refund.amount),
            direction: client_1.LedgerDirection.OUTFLOW,
            description: reason,
            referenceId: refund.id,
            idempotencyKey: `refund-issued:${refund.id}`,
        },
    });
    return refund;
}
