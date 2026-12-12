"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cancelTrip = cancelTrip;
exports.decideTripCancellationTx = decideTripCancellationTx;
exports.decideTripCancellation = decideTripCancellation;
exports.getPendingCancellation = getPendingCancellation;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const money_1 = require("../lib/money");
const adminAuditService_1 = require("./adminAuditService");
const authorizationService_1 = require("./authorizationService");
const refundService_1 = require("./refundService");
const mpesaRefundService_1 = require("./mpesaRefundService");
const CANCELLABLE_STATUSES = [
    client_1.TripStatus.PAYMENT_PENDING,
    client_1.TripStatus.BOOKED,
    client_1.TripStatus.PICKUP_PENDING,
    client_1.TripStatus.PICKUP_INSPECTION,
    client_1.TripStatus.TRIP_START_PENDING,
    client_1.TripStatus.TRIP_ACTIVE,
    client_1.TripStatus.IN_TRANSIT,
    client_1.TripStatus.DELIVERY_PENDING,
];
async function cancelTrip(tripId, payload, currentUser, tx) {
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser, tx);
    if (trip.status === client_1.TripStatus.DELIVERED || trip.status === client_1.TripStatus.COMPLETED) {
        throw new AppError_1.AppError("Delivered or completed trips cannot be cancelled", 400);
    }
    if (!CANCELLABLE_STATUSES.includes(trip.status)) {
        throw new AppError_1.AppError("Trip cannot be cancelled in its current status", 400);
    }
    const isRestrictedStatus = trip.status === client_1.TripStatus.TRIP_ACTIVE ||
        trip.status === client_1.TripStatus.IN_TRANSIT ||
        trip.status === client_1.TripStatus.DELIVERY_PENDING;
    if (isRestrictedStatus &&
        (currentUser.role === client_1.UserRole.CUSTOMER || currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE)) {
        throw new AppError_1.AppError("Cancellation at the current trip stage is restricted. Please use the dispute workflow if appropriate.", 400);
    }
    const reason = payload.reason?.trim();
    if (!reason) {
        throw new AppError_1.AppError("Cancellation reason is required", 400);
    }
    if (reason.length > 500) {
        throw new AppError_1.AppError("Cancellation reason must not exceed 500 characters", 400);
    }
    const pendingCancellation = await tx.cancellation.findUnique({
        where: { pendingTripId: tripId },
        select: { id: true },
    });
    if (pendingCancellation) {
        throw new AppError_1.AppError("Trip already has a cancellation pending review", 409);
    }
    return tx.cancellation.create({
        data: {
            tripId,
            pendingTripId: tripId,
            initiatedById: currentUser.userId,
            initiatorRole: currentUser.role,
            reason,
            statusBefore: trip.status,
            statusAfter: client_1.TripStatus.CANCELLED,
            status: client_1.CancellationStatus.REQUESTED,
            refundAmount: 0,
        },
    });
}
async function getCancellationFinancials(tx, trip) {
    if (trip.status === client_1.TripStatus.PAYMENT_PENDING) {
        const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
        if (payment?.status !== client_1.PaymentStatus.CONFIRMED) {
            return { refundCents: 0, driverCompensationCents: 0 };
        }
        return { refundCents: (0, money_1.toCents)(trip.bookingAmount), driverCompensationCents: 0 };
    }
    if (trip.status === client_1.TripStatus.BOOKED) {
        const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
        if (payment?.status !== client_1.PaymentStatus.CONFIRMED) {
            throw new AppError_1.AppError("A booked trip must have a confirmed payment before cancellation", 409);
        }
        return { refundCents: (0, money_1.toCents)(trip.bookingAmount), driverCompensationCents: 0 };
    }
    if (trip.status === client_1.TripStatus.PICKUP_PENDING ||
        trip.status === client_1.TripStatus.PICKUP_INSPECTION ||
        trip.status === client_1.TripStatus.TRIP_START_PENDING) {
        const payment = await tx.payment.findUnique({ where: { tripId: trip.id } });
        if (payment?.status !== client_1.PaymentStatus.CONFIRMED) {
            throw new AppError_1.AppError("A trip in pickup review must have a confirmed payment", 409);
        }
        if (trip.fuelBudget === null) {
            throw new AppError_1.AppError("Trip fuel budget is unavailable for cancellation", 409);
        }
        const driverRelease = (0, money_1.calculateDriverRelease)(trip.driverFee);
        return {
            refundCents: (0, money_1.toCents)(trip.fuelBudget) + driverRelease.finalReleaseCents,
            driverCompensationCents: driverRelease.firstReleaseCents,
        };
    }
    if (trip.status === client_1.TripStatus.TRIP_ACTIVE ||
        trip.status === client_1.TripStatus.IN_TRANSIT ||
        trip.status === client_1.TripStatus.DELIVERY_PENDING) {
        return { refundCents: 0, driverCompensationCents: 0 };
    }
    throw new AppError_1.AppError("Trip cannot be cancelled in its current status", 400);
}
async function settleDriverWalletForCancellation(tx, trip, cancellationId, driverCompensationCents) {
    const tripWallet = await tx.tripWallet.findUnique({ where: { tripId: trip.id } });
    if (!tripWallet) {
        if (trip.status === client_1.TripStatus.PAYMENT_PENDING && driverCompensationCents === 0) {
            return { released: trip.driverAmountReleased ?? 0, remaining: 0 };
        }
        throw new AppError_1.AppError("Trip wallet not found for cancellation settlement", 409);
    }
    const previouslyReleasedCents = (0, money_1.toCents)(tripWallet.driverCompensationReleased);
    if (driverCompensationCents > 0 && previouslyReleasedCents !== 0) {
        throw new AppError_1.AppError("Driver funds were already released before this cancellation tier", 409);
    }
    const releasedCents = previouslyReleasedCents + driverCompensationCents;
    const releasedAmount = (0, money_1.fromCents)(releasedCents);
    const walletUpdate = await tx.tripWallet.updateMany({
        where: {
            id: tripWallet.id,
            driverCompensationReleased: tripWallet.driverCompensationReleased,
        },
        data: {
            driverCompensationReleased: releasedAmount,
            driverCompensationRemaining: 0,
            driverAmountReleased: releasedAmount,
            driverAmountRemaining: 0,
        },
    });
    if (walletUpdate.count !== 1) {
        throw new AppError_1.AppError("Trip wallet changed during cancellation; retry the decision", 409);
    }
    if (driverCompensationCents > 0) {
        const amount = (0, money_1.fromCents)(driverCompensationCents);
        const driverWallet = await tx.driverWallet.upsert({
            where: { driverId: trip.driverId },
            create: {
                driverId: trip.driverId,
                availableBalance: amount,
                pendingBalance: 0,
                totalEarned: amount,
            },
            update: {
                availableBalance: { increment: amount },
                totalEarned: { increment: amount },
            },
        });
        const walletTransaction = await tx.walletTransaction.create({
            data: {
                tripWalletId: tripWallet.id,
                driverWalletId: driverWallet.id,
                type: client_1.WalletTransactionType.DRIVER_ADJUSTMENT,
                amount,
                idempotencyKey: `cancellation-driver-compensation:${cancellationId}`,
                note: "Cancellation compensation (30% of driver fee)",
            },
        });
        await tx.ledgerEntry.create({
            data: {
                tripId: trip.id,
                eventType: client_1.LedgerEventType.DRIVER_CANCELLATION_COMP,
                amountCents: driverCompensationCents,
                direction: client_1.LedgerDirection.OUTFLOW,
                description: "Cancellation compensation (30% of driver fee)",
                referenceId: walletTransaction.id,
                idempotencyKey: `wallet-transaction:${walletTransaction.id}`,
            },
        });
    }
    return { released: releasedAmount, remaining: 0 };
}
async function decideTripCancellationTx(tx, tripId, payload, currentUser, refundIds = []) {
    if (currentUser.role !== client_1.UserRole.ADMIN) {
        throw new AppError_1.AppError("Only admins may decide trip cancellations", 403);
    }
    if (payload?.decision !== "APPROVE" && payload?.decision !== "REJECT") {
        throw new AppError_1.AppError("decision must be APPROVE or REJECT", 400);
    }
    const decisionReason = payload.reason?.trim() || null;
    if (payload.reason !== undefined && (!decisionReason || decisionReason.length > 500)) {
        throw new AppError_1.AppError("Decision reason must be a non-empty string of at most 500 characters", 400);
    }
    const cancellation = await tx.cancellation.findUnique({
        where: { pendingTripId: tripId },
    });
    if (!cancellation || cancellation.status !== client_1.CancellationStatus.REQUESTED) {
        throw new AppError_1.AppError("No cancellation is pending review for this trip", 404);
    }
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser, tx);
    if (trip.status !== cancellation.statusBefore) {
        throw new AppError_1.AppError("Trip status changed while cancellation was pending; refresh and retry", 409);
    }
    const reviewedAt = new Date();
    if (payload.decision === "REJECT") {
        const rejected = await tx.cancellation.updateMany({
            where: { id: cancellation.id, status: client_1.CancellationStatus.REQUESTED },
            data: {
                status: client_1.CancellationStatus.REJECTED,
                statusAfter: trip.status,
                pendingTripId: null,
                reviewedById: currentUser.userId,
                reviewedAt,
                decisionReason,
            },
        });
        if (rejected.count !== 1) {
            throw new AppError_1.AppError("Cancellation decision changed concurrently; refresh and retry", 409);
        }
        await (0, adminAuditService_1.createAdminAuditLog)({
            actorId: currentUser.userId,
            entity: "Cancellation",
            entityId: cancellation.id,
            action: "CANCELLATION_REJECTED",
            capability: "TRIP_OVERSIGHT",
            previousState: client_1.CancellationStatus.REQUESTED,
            newState: client_1.CancellationStatus.REJECTED,
            reason: decisionReason,
            result: "SUCCESS",
            tx,
        });
        return tx.cancellation.findUnique({ where: { id: cancellation.id } });
    }
    const financials = await getCancellationFinancials(tx, trip);
    const refundAmount = (0, money_1.fromCents)(financials.refundCents);
    if (financials.refundCents > 0) {
        const refund = await (0, refundService_1.createRefundTx)(tx, tripId, {
            amount: refundAmount,
            reason: `Cancellation refund ${cancellation.id}`,
        }, currentUser);
        if (refund.status === client_1.RefundStatus.PENDING) {
            refundIds.push(refund.id);
        }
    }
    const driverSettlement = await settleDriverWalletForCancellation(tx, trip, cancellation.id, financials.driverCompensationCents);
    const tripUpdate = await tx.trip.updateMany({
        where: { id: tripId, status: trip.status },
        data: {
            status: client_1.TripStatus.CANCELLED,
            refundAmount,
            driverAmountReleased: driverSettlement.released,
            driverAmountRemaining: driverSettlement.remaining,
        },
    });
    if (tripUpdate.count !== 1) {
        throw new AppError_1.AppError("Trip status changed while approving cancellation; refresh and retry", 409);
    }
    await tx.transportRequest.update({
        where: { id: trip.transportRequestId },
        data: { status: client_1.TripStatus.CANCELLED },
    });
    const approved = await tx.cancellation.updateMany({
        where: { id: cancellation.id, status: client_1.CancellationStatus.REQUESTED },
        data: {
            status: client_1.CancellationStatus.APPROVED,
            statusAfter: client_1.TripStatus.CANCELLED,
            refundAmount,
            pendingTripId: null,
            reviewedById: currentUser.userId,
            reviewedAt,
            decisionReason,
        },
    });
    if (approved.count !== 1) {
        throw new AppError_1.AppError("Cancellation decision changed concurrently; refresh and retry", 409);
    }
    await (0, adminAuditService_1.createAdminAuditLog)({
        actorId: currentUser.userId,
        entity: "Cancellation",
        entityId: cancellation.id,
        action: "CANCELLATION_APPROVED",
        capability: "TRIP_OVERSIGHT",
        previousState: client_1.CancellationStatus.REQUESTED,
        newState: client_1.CancellationStatus.APPROVED,
        reason: decisionReason,
        result: "SUCCESS",
        metadata: {
            tripId,
            refundAmount,
            driverCompensation: (0, money_1.fromCents)(financials.driverCompensationCents),
        },
        tx,
    });
    return tx.cancellation.findUnique({ where: { id: cancellation.id } });
}
async function decideTripCancellation(tripId, payload, currentUser) {
    const refundIds = [];
    const cancellation = await db_1.prisma.$transaction((tx) => decideTripCancellationTx(tx, tripId, payload, currentUser, refundIds), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    for (const refundId of refundIds) {
        await (0, mpesaRefundService_1.initiateApprovedMpesaRefund)(refundId);
    }
    return cancellation;
}
async function getPendingCancellation(tripId) {
    return db_1.prisma.cancellation.findUnique({
        where: { pendingTripId: tripId },
    });
}
