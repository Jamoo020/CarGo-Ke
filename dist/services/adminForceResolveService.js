"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.calculateForceCancelRefundCents = calculateForceCancelRefundCents;
exports.forceResolveTrip = forceResolveTrip;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const money_1 = require("../lib/money");
const adminService_1 = require("./adminService");
const adminAuditService_1 = require("./adminAuditService");
const completionService_1 = require("./completionService");
const mpesaRefundService_1 = require("./mpesaRefundService");
const refundService_1 = require("./refundService");
const FORCE_CANCELLABLE_STATUSES = [
    client_1.TripStatus.PAYMENT_PENDING,
    client_1.TripStatus.BOOKED,
    client_1.TripStatus.PICKUP_PENDING,
    client_1.TripStatus.PICKUP_INSPECTION,
    client_1.TripStatus.TRIP_START_PENDING,
    client_1.TripStatus.TRIP_ACTIVE,
    client_1.TripStatus.IN_TRANSIT,
    client_1.TripStatus.DELIVERY_PENDING,
];
function calculateForceCancelRefundCents(input) {
    const { wallet } = input;
    if (wallet.releaseAccountingVersion !== 2 || wallet.fuelAccountingStatus !== "RESTRICTED") {
        throw new AppError_1.AppError("Trip wallet accounting must be reconciled before force cancellation", 409);
    }
    if (input.fuelBudget === null) {
        throw new AppError_1.AppError("Trip fuel budget is unavailable for force cancellation", 409);
    }
    const bookingAmountCents = (0, money_1.toCents)(input.bookingAmount);
    const paymentAmountCents = (0, money_1.toCents)(input.paymentAmount);
    const driverFeeCents = (0, money_1.toCents)(input.driverFee);
    const fuelBudgetCents = (0, money_1.toCents)(input.fuelBudget);
    const walletDriverFeeCents = (0, money_1.toCents)(wallet.driverFee);
    const walletFuelBudgetCents = (0, money_1.toCents)(wallet.fuelBudget);
    const fuelAllocatedCents = (0, money_1.toCents)(wallet.fuelAllocated);
    const fuelSpentCents = (0, money_1.toCents)(wallet.fuelSpent);
    const fuelPendingCents = (0, money_1.toCents)(wallet.fuelPending);
    const fuelRemainingCents = (0, money_1.toCents)(wallet.fuelRemaining);
    const driverReleasedCents = (0, money_1.toCents)(wallet.driverCompensationReleased);
    const driverRemainingCents = (0, money_1.toCents)(wallet.driverCompensationRemaining);
    const carGoFeeCents = (0, money_1.toCents)(wallet.carGoFee);
    const completedRefundCents = input.refunds
        .filter((refund) => refund.status === client_1.RefundStatus.COMPLETED)
        .reduce((sum, refund) => sum + (0, money_1.toCents)(refund.amount), 0);
    const recordedRefundCents = input.refunds
        .reduce((sum, refund) => sum + (0, money_1.toCents)(refund.amount), 0);
    if (paymentAmountCents <= 0 ||
        driverFeeCents < 0 ||
        fuelBudgetCents < 0 ||
        carGoFeeCents < 0 ||
        (0, money_1.toCents)(wallet.customerPaymentAmount) !== paymentAmountCents ||
        paymentAmountCents !== bookingAmountCents ||
        walletDriverFeeCents !== driverFeeCents ||
        walletFuelBudgetCents !== fuelBudgetCents ||
        fuelAllocatedCents !== fuelBudgetCents ||
        walletDriverFeeCents + walletFuelBudgetCents + carGoFeeCents !== paymentAmountCents) {
        throw new AppError_1.AppError("Payment and trip wallet totals do not reconcile; force cancellation is blocked", 409);
    }
    if (driverReleasedCents < 0 ||
        driverRemainingCents < 0 ||
        driverReleasedCents + driverRemainingCents !== driverFeeCents) {
        throw new AppError_1.AppError("Driver compensation balance does not reconcile; force cancellation is blocked", 409);
    }
    if (fuelSpentCents < 0 ||
        fuelPendingCents < 0 ||
        fuelRemainingCents < 0 ||
        fuelAllocatedCents !== fuelSpentCents + fuelPendingCents + fuelRemainingCents) {
        throw new AppError_1.AppError("Fuel allocation does not reconcile; force cancellation is blocked", 409);
    }
    if (recordedRefundCents < 0 || (0, money_1.toCents)(wallet.refundAmount) !== recordedRefundCents) {
        throw new AppError_1.AppError("Recorded refunds do not reconcile with the trip wallet; force cancellation is blocked", 409);
    }
    const refundableCents = driverRemainingCents + fuelRemainingCents - completedRefundCents;
    if (refundableCents < 0) {
        throw new AppError_1.AppError("Previously completed refunds exceed the remaining escrow; force cancellation is blocked", 409);
    }
    return refundableCents;
}
function validateForceResolvePayload(payload) {
    if (payload?.action !== "FORCE_COMPLETE" && payload?.action !== "FORCE_CANCEL") {
        throw new AppError_1.AppError("action must be FORCE_COMPLETE or FORCE_CANCEL", 400);
    }
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    if (!reason || reason.length > 500) {
        throw new AppError_1.AppError("reason must be a non-empty string of at most 500 characters", 400);
    }
    return { action: payload.action, reason };
}
async function forceCancelTripTx(tx, tripId, currentUser, reason) {
    const trip = await tx.trip.findUnique({
        where: { id: tripId },
        include: {
            payment: { include: { refunds: true } },
            paymentAttempts: { select: { status: true } },
            tripWallet: true,
            dispute: true,
        },
    });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    if (!FORCE_CANCELLABLE_STATUSES.includes(trip.status)) {
        throw new AppError_1.AppError("Force cancellation is not allowed in the current trip status", 409);
    }
    const pendingCancellation = await tx.cancellation.findUnique({
        where: { pendingTripId: tripId },
        select: { id: true },
    });
    if (pendingCancellation) {
        throw new AppError_1.AppError("Resolve the pending cancellation request before force cancellation", 409);
    }
    if (trip.status === client_1.TripStatus.DISPUTED ||
        trip.dispute?.status === client_1.DisputeStatus.OPEN ||
        trip.dispute?.status === client_1.DisputeStatus.UNDER_REVIEW) {
        throw new AppError_1.AppError("Force cancellation is blocked while this trip has an active dispute", 409);
    }
    if (trip.paymentAttempts.some((attempt) => attempt.status === client_1.PaymentAttemptStatus.PENDING)) {
        throw new AppError_1.AppError("A payment attempt is still pending; reconcile it before force cancellation", 409);
    }
    if (trip.payment?.status === client_1.PaymentStatus.PENDING) {
        throw new AppError_1.AppError("Customer payment is still pending; reconcile it before force cancellation", 409);
    }
    const refunds = trip.payment?.refunds ?? [];
    if (refunds.some((refund) => refund.status === client_1.RefundStatus.PENDING || refund.status === client_1.RefundStatus.TIMEOUT)) {
        throw new AppError_1.AppError("Resolve pending or timed-out refunds before force cancellation", 409);
    }
    let refundAmountCents = 0;
    if (trip.payment?.status === client_1.PaymentStatus.CONFIRMED) {
        if (!trip.tripWallet) {
            throw new AppError_1.AppError("A confirmed payment has no trip wallet; force cancellation is blocked", 409);
        }
        refundAmountCents = calculateForceCancelRefundCents({
            bookingAmount: trip.bookingAmount,
            driverFee: trip.driverFee,
            fuelBudget: trip.fuelBudget,
            paymentAmount: trip.payment.amount,
            wallet: trip.tripWallet,
            refunds,
        });
    }
    else if (trip.status !== client_1.TripStatus.PAYMENT_PENDING || trip.tripWallet) {
        throw new AppError_1.AppError("A confirmed payment and reconciled wallet are required for force cancellation", 409);
    }
    const refundAmount = (0, money_1.fromCents)(refundAmountCents);
    const reviewedAt = new Date();
    const cancellation = await tx.cancellation.create({
        data: {
            tripId,
            initiatedById: currentUser.userId,
            initiatorRole: client_1.UserRole.ADMIN,
            reason,
            statusBefore: trip.status,
            statusAfter: client_1.TripStatus.CANCELLED,
            status: client_1.CancellationStatus.APPROVED,
            refundAmount,
            reviewedById: currentUser.userId,
            reviewedAt,
            decisionReason: reason,
        },
    });
    let refund = null;
    if (refundAmountCents > 0) {
        refund = await (0, refundService_1.createRefundTx)(tx, tripId, {
            amount: refundAmount,
            reason: `Admin force cancellation ${cancellation.id}: ${reason}`,
        }, currentUser);
        const wallet = trip.tripWallet;
        if (!wallet) {
            throw new AppError_1.AppError("Trip wallet not found while recording the force-cancel refund", 409);
        }
        const walletUpdate = await tx.tripWallet.updateMany({
            where: {
                id: wallet.id,
                driverCompensationRemaining: wallet.driverCompensationRemaining,
                fuelRemaining: wallet.fuelRemaining,
            },
            data: {
                driverCompensationRemaining: 0,
                driverAmountReleased: wallet.driverCompensationReleased,
                driverAmountRemaining: 0,
                fuelRemaining: 0,
            },
        });
        if (walletUpdate.count !== 1) {
            throw new AppError_1.AppError("Trip wallet changed during force cancellation; retry the request", 409);
        }
    }
    else if (trip.tripWallet) {
        const wallet = trip.tripWallet;
        const walletUpdate = await tx.tripWallet.updateMany({
            where: {
                id: wallet.id,
                driverCompensationRemaining: wallet.driverCompensationRemaining,
                fuelRemaining: wallet.fuelRemaining,
            },
            data: {
                driverCompensationRemaining: 0,
                driverAmountReleased: wallet.driverCompensationReleased,
                driverAmountRemaining: 0,
                fuelRemaining: 0,
            },
        });
        if (walletUpdate.count !== 1) {
            throw new AppError_1.AppError("Trip wallet changed during force cancellation; retry the request", 409);
        }
    }
    const tripUpdate = await tx.trip.updateMany({
        where: { id: tripId, status: trip.status },
        data: {
            status: client_1.TripStatus.CANCELLED,
            refundAmount,
            driverAmountReleased: trip.tripWallet?.driverCompensationReleased ?? trip.driverAmountReleased,
            driverAmountRemaining: 0,
        },
    });
    if (tripUpdate.count !== 1) {
        throw new AppError_1.AppError("Trip status changed while force cancelling; refresh and retry", 409);
    }
    await tx.transportRequest.update({
        where: { id: trip.transportRequestId },
        data: { status: client_1.TripStatus.CANCELLED },
    });
    await (0, adminAuditService_1.createAdminAuditLog)({
        actorId: currentUser.userId,
        entity: "Trip",
        entityId: tripId,
        action: "TRIP_FORCE_CANCELLED",
        capability: adminService_1.ADMIN_CAPABILITIES.TRIP_OVERSIGHT,
        previousState: trip.status,
        newState: client_1.TripStatus.CANCELLED,
        reason,
        result: "SUCCESS",
        metadata: {
            cancellationId: cancellation.id,
            refundId: refund?.id ?? null,
            refundAmountCents,
            paymentStatus: trip.payment?.status ?? null,
        },
        tx,
    });
    const updatedTrip = await tx.trip.findUnique({ where: { id: tripId } });
    if (!updatedTrip) {
        throw new AppError_1.AppError("Trip not found after force cancellation", 404);
    }
    return { trip: updatedTrip, cancellation, refund };
}
async function forceResolveTrip(tripId, payload, currentUser) {
    const validatedPayload = validateForceResolvePayload(payload);
    await (0, adminService_1.assertAdminCapability)(currentUser, adminService_1.ADMIN_CAPABILITIES.TRIP_OVERSIGHT);
    try {
        if (validatedPayload.action === "FORCE_COMPLETE") {
            return await db_1.prisma.$transaction(async (tx) => {
                const completion = await (0, completionService_1.forceCompleteTripTx)(tx, tripId, currentUser);
                await (0, adminAuditService_1.createAdminAuditLog)({
                    actorId: currentUser.userId,
                    entity: "Trip",
                    entityId: tripId,
                    action: "TRIP_FORCE_COMPLETED",
                    capability: adminService_1.ADMIN_CAPABILITIES.TRIP_OVERSIGHT,
                    previousState: client_1.TripStatus.DELIVERED,
                    newState: client_1.TripStatus.COMPLETED,
                    reason: validatedPayload.reason,
                    result: "SUCCESS",
                    metadata: {
                        releaseAmountCents: (0, money_1.toCents)(completion.driverRelease.amount),
                        walletTransactionType: completion.driverRelease.type,
                    },
                    tx,
                });
                return {
                    action: validatedPayload.action,
                    trip: completion.trip,
                    driverRelease: completion.driverRelease,
                    cancellation: null,
                    refund: null,
                    payout: null,
                };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        const result = await db_1.prisma.$transaction((tx) => forceCancelTripTx(tx, tripId, currentUser, validatedPayload.reason), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        if (!result.refund) {
            return {
                action: validatedPayload.action,
                ...result,
                payout: null,
            };
        }
        try {
            const payoutRefund = await (0, mpesaRefundService_1.initiateApprovedMpesaRefund)(result.refund.id);
            return {
                action: validatedPayload.action,
                ...result,
                refund: payoutRefund,
                payout: { status: payoutRefund.mpesaPayoutStatus, error: null },
            };
        }
        catch (error) {
            if (!(error instanceof AppError_1.AppError)) {
                throw error;
            }
            const pendingRefund = await db_1.prisma.refund.findUnique({ where: { id: result.refund.id } });
            return {
                action: validatedPayload.action,
                ...result,
                refund: pendingRefund ?? result.refund,
                payout: {
                    status: pendingRefund?.mpesaPayoutStatus ?? result.refund.mpesaPayoutStatus,
                    error: error.message,
                },
            };
        }
    }
    catch (error) {
        if (typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error.code === "P2002" || error.code === "P2034")) {
            throw new AppError_1.AppError("Trip or financial state changed concurrently; refresh and retry", 409);
        }
        throw error;
    }
}
