"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.initializeTripWalletTx = initializeTripWalletTx;
exports.initializeTripWallet = initializeTripWallet;
exports.getTripWallet = getTripWallet;
exports.releaseDriverFunds = releaseDriverFunds;
exports.releaseDriverFundsForTripStatus = releaseDriverFundsForTripStatus;
exports.releaseDriverFundsForAdminForceCompletionTx = releaseDriverFundsForAdminForceCompletionTx;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const authorizationService_1 = require("./authorizationService");
const money_1 = require("../lib/money");
function isConcurrentDatabaseWrite(error) {
    return (typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error.code === "P2002" || error.code === "P2034"));
}
async function isActiveRepresentativeForCustomer(customerId, representativeId) {
    const link = await db_1.prisma.customerRepresentative.findFirst({
        where: { customerId, representativeId, status: "ACTIVE", revokedAt: null },
    });
    return Boolean(link);
}
async function getDriverForCurrentUser(currentUser) {
    const driver = await db_1.prisma.driver.findUnique({ where: { userId: currentUser.userId } });
    if (!driver) {
        throw new AppError_1.AppError("Driver profile not found", 404);
    }
    if (!driver.verified) {
        throw new AppError_1.AppError("Driver is not authorized for wallet access", 403);
    }
    return driver;
}
async function verifyCustomerOrRepresentativeForTrip(tripId, currentUser) {
    const trip = await db_1.prisma.trip.findUnique({ where: { id: tripId }, include: { transportRequest: true } });
    if (!trip)
        throw new AppError_1.AppError("Trip not found", 404);
    if (currentUser.role === client_1.UserRole.CUSTOMER) {
        if (trip.customerId !== currentUser.userId)
            throw new AppError_1.AppError("Forbidden", 403);
        return trip;
    }
    if (currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const transportRequest = trip.transportRequest;
        const authorized = transportRequest.authorizedRepresentativeId === currentUser.userId ||
            (await isActiveRepresentativeForCustomer(transportRequest.customerId, currentUser.userId));
        if (!authorized)
            throw new AppError_1.AppError("Forbidden", 403);
        return trip;
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        const driver = await (0, authorizationService_1.getDriverForCurrentUser)(currentUser);
        if (trip.driverId !== driver.id)
            throw new AppError_1.AppError("Forbidden", 403);
        return trip;
    }
    if (currentUser.role === client_1.UserRole.ADMIN)
        return trip;
    throw new AppError_1.AppError("Forbidden", 403);
}
// Internal tx-based initializer used within an existing transaction
async function initializeTripWalletTx(tx, paymentId) {
    const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { trip: true } });
    if (!payment)
        throw new AppError_1.AppError("Payment not found", 404);
    if (payment.status !== client_1.PaymentStatus.CONFIRMED) {
        throw new AppError_1.AppError("Payment must be confirmed to initialize wallet", 400);
    }
    const trip = payment.trip;
    if (!trip)
        throw new AppError_1.AppError("Trip not found for payment", 404);
    if (trip.status !== client_1.TripStatus.BOOKED) {
        throw new AppError_1.AppError("Trip must be BOOKED to initialize wallet", 400);
    }
    // Check existing TripWallet
    let tripWallet = await tx.tripWallet.findUnique({ where: { tripId: trip.id } });
    // If wallet doesn't exist, create it
    if (!tripWallet) {
        if ((0, money_1.toCents)(trip.driverAmountReleased ?? 0) > 0) {
            throw new AppError_1.AppError("Trip has historical driver credits without a wallet snapshot; reconcile before initializing", 409);
        }
        const tripFinancials = {
            driverFee: trip.driverFee ?? 0,
            fuelBudget: trip.fuelBudget ?? 0,
            carGoFee: trip.carGoFee ?? 0,
            totalDriverEntitlement: trip.driverFee ?? 0,
        };
        tripWallet = await tx.tripWallet.create({
            data: {
                tripId: trip.id,
                customerPaymentAmount: payment.amount,
                refundAmount: 0,
                driverFee: tripFinancials.driverFee,
                fuelBudget: tripFinancials.fuelBudget,
                carGoFee: tripFinancials.carGoFee,
                driverAmountReleased: 0,
                driverAmountRemaining: tripFinancials.totalDriverEntitlement,
                driverCompensationReleased: 0,
                driverCompensationRemaining: tripFinancials.totalDriverEntitlement,
                releaseAccountingVersion: 2,
                fuelAllocated: tripFinancials.fuelBudget,
                fuelSpent: 0,
                fuelPending: 0,
                fuelRemaining: tripFinancials.fuelBudget,
                fuelAccountingStatus: "RESTRICTED",
            },
        });
    }
    // Ensure a PAYMENT_RECEIVED transaction exists for this payment
    const existingTx = await tx.walletTransaction.findFirst({ where: { paymentId: payment.id } });
    if (!existingTx) {
        await tx.walletTransaction.create({
            data: {
                tripWalletId: tripWallet.id,
                paymentId: payment.id,
                type: client_1.WalletTransactionType.PAYMENT_RECEIVED,
                amount: payment.amount,
                idempotencyKey: `payment-received:${payment.id}`,
            },
        });
    }
    return tripWallet;
}
// Public initializer (safe to call independently) — uses its own transaction
async function initializeTripWallet(paymentId) {
    return db_1.prisma.$transaction(async (tx) => initializeTripWalletTx(tx, paymentId));
}
async function getTripWallet(tripId, currentUser) {
    const trip = await verifyCustomerOrRepresentativeForTrip(tripId, currentUser);
    const wallet = await db_1.prisma.tripWallet.findUnique({
        where: { tripId },
        include: {
            transactions: { orderBy: { createdAt: "asc" } },
            trip: {
                include: {
                    payment: { select: { status: true, amount: true } },
                    dispute: { select: { status: true } },
                    refunds: { where: { status: "PENDING" }, select: { id: true } },
                },
            },
        },
    });
    if (!wallet) {
        throw new AppError_1.AppError("Trip wallet not found", 404);
    }
    const release = (0, money_1.calculateDriverRelease)(wallet.driverFee);
    return {
        ...wallet,
        firstRelease: (0, money_1.fromCents)(release.firstReleaseCents),
        finalRelease: (0, money_1.fromCents)(release.finalReleaseCents),
    };
}
async function releaseDriverFundsTx(tx, currentTrip, allowPartialRelease = true, requireIndependentConfirmations = true) {
    const eligibleStatuses = [client_1.TripStatus.TRIP_ACTIVE, client_1.TripStatus.COMPLETED];
    if (!eligibleStatuses.includes(currentTrip.status)) {
        throw new AppError_1.AppError("Driver funds are not eligible for release in the current trip state", 400);
    }
    let tripWallet = await tx.tripWallet.findUnique({ where: { tripId: currentTrip.id } });
    if (!tripWallet) {
        throw new AppError_1.AppError("Trip wallet not found for driver release", 404);
    }
    if (tripWallet.releaseAccountingVersion !== 2) {
        throw new AppError_1.AppError("This trip has legacy wallet releases that require reconciliation before further automatic releases", 409);
    }
    const driverRelease = (0, money_1.calculateDriverRelease)(tripWallet.driverFee);
    const driverFeeMinorUnits = (0, money_1.toCents)(tripWallet.driverFee);
    const firstReleaseMinorUnits = driverRelease.firstReleaseCents;
    const firstReleaseAlreadyApplied = (0, money_1.toCents)(tripWallet.driverCompensationReleased);
    const releaseType = currentTrip.status === client_1.TripStatus.TRIP_ACTIVE
        ? client_1.WalletTransactionType.DRIVER_FIRST_RELEASE
        : client_1.WalletTransactionType.DRIVER_FINAL_RELEASE;
    if (firstReleaseAlreadyApplied >= driverFeeMinorUnits) {
        if (allowPartialRelease) {
            return {
                amount: 0,
                type: releaseType,
                tripId: currentTrip.id,
                driverWalletId: tripWallet.tripId,
                tripWalletId: tripWallet.id,
                driverAmountReleased: tripWallet.driverCompensationReleased,
                driverAmountRemaining: tripWallet.driverCompensationRemaining,
            };
        }
        throw new AppError_1.AppError("Driver funds already fully released for this trip", 409);
    }
    if (currentTrip.status === client_1.TripStatus.TRIP_ACTIVE && firstReleaseAlreadyApplied > 0) {
        if (allowPartialRelease) {
            return {
                amount: 0,
                type: releaseType,
                tripId: currentTrip.id,
                driverWalletId: tripWallet.tripId,
                tripWalletId: tripWallet.id,
                driverAmountReleased: tripWallet.driverCompensationReleased,
                driverAmountRemaining: tripWallet.driverCompensationRemaining,
            };
        }
        throw new AppError_1.AppError("Driver funds already released for this trip", 409);
    }
    if (currentTrip.status === client_1.TripStatus.COMPLETED && firstReleaseAlreadyApplied !== firstReleaseMinorUnits) {
        throw new AppError_1.AppError("The first release must be processed before the final release", 400);
    }
    const releaseMinorUnits = currentTrip.status === client_1.TripStatus.TRIP_ACTIVE
        ? driverRelease.firstReleaseCents
        : driverRelease.finalReleaseCents;
    const cappedRelease = (0, money_1.fromCents)(releaseMinorUnits);
    if (cappedRelease <= 0) {
        throw new AppError_1.AppError("No eligible driver funds to release", 400);
    }
    if ((0, money_1.toCents)(tripWallet.driverCompensationRemaining) !== driverFeeMinorUnits - firstReleaseAlreadyApplied) {
        throw new AppError_1.AppError("Trip wallet compensation balance is inconsistent; reconcile before releasing funds", 409);
    }
    const payment = await tx.payment.findUnique({ where: { tripId: currentTrip.id } });
    const reconciledBookingAmount = (0, money_1.toCents)(tripWallet.driverFee)
        + (0, money_1.toCents)(tripWallet.fuelBudget)
        + (0, money_1.toCents)(tripWallet.carGoFee);
    if (!payment ||
        payment.status !== client_1.PaymentStatus.CONFIRMED ||
        (0, money_1.toCents)(tripWallet.driverFee) !== (0, money_1.toCents)(currentTrip.driverFee) ||
        (0, money_1.toCents)(payment.amount) !== (0, money_1.toCents)(tripWallet.customerPaymentAmount) ||
        (0, money_1.toCents)(payment.amount) !== (0, money_1.toCents)(currentTrip.bookingAmount) ||
        (0, money_1.toCents)(payment.amount) !== reconciledBookingAmount) {
        throw new AppError_1.AppError("Customer payment is not fully confirmed for this trip", 400);
    }
    const driver = await tx.driver.findUnique({ where: { id: currentTrip.driverId } });
    if (!driver?.verified || driver.verificationStatus !== "APPROVED") {
        throw new AppError_1.AppError("Assigned driver is not approved for fund release", 403);
    }
    const dispute = await tx.dispute.findUnique({ where: { tripId: currentTrip.id } });
    if (dispute?.status === "OPEN" || dispute?.status === "UNDER_REVIEW" || currentTrip.status === client_1.TripStatus.DISPUTED) {
        throw new AppError_1.AppError("Driver funds are held while this trip has an active dispute", 409);
    }
    const pendingRefund = await tx.refund.findFirst({
        where: { tripId: currentTrip.id, status: { in: ["PENDING", "COMPLETED"] } },
    });
    if (pendingRefund) {
        throw new AppError_1.AppError("Driver funds are held while a refund is pending or completed", 409);
    }
    if (currentTrip.status === client_1.TripStatus.COMPLETED && requireIndependentConfirmations) {
        const confirmations = await tx.trip.findUnique({
            where: { id: currentTrip.id },
            select: {
                status: true,
                driverCompletionConfirmedById: true,
                customerCompletionConfirmedById: true,
            },
        });
        if (!confirmations ||
            confirmations.status !== client_1.TripStatus.COMPLETED ||
            !confirmations.driverCompletionConfirmedById ||
            !confirmations.customerCompletionConfirmedById ||
            confirmations.driverCompletionConfirmedById === confirmations.customerCompletionConfirmedById) {
            throw new AppError_1.AppError("Both independent completion confirmations are required for final release", 400);
        }
    }
    const previousReleased = tripWallet.driverCompensationReleased;
    const nextReleased = (0, money_1.fromCents)(firstReleaseAlreadyApplied + releaseMinorUnits);
    const nextRemaining = (0, money_1.fromCents)(driverFeeMinorUnits - firstReleaseAlreadyApplied - releaseMinorUnits);
    const walletUpdate = await tx.tripWallet.updateMany({
        where: { id: tripWallet.id, driverCompensationReleased: previousReleased },
        data: {
            driverCompensationReleased: nextReleased,
            driverCompensationRemaining: nextRemaining,
            driverAmountReleased: nextReleased,
            driverAmountRemaining: nextRemaining,
        },
    });
    if (walletUpdate.count !== 1) {
        throw new AppError_1.AppError("Driver funds were concurrently updated; retry the request", 409);
    }
    const updatedTripWallet = await tx.tripWallet.findUnique({ where: { id: tripWallet.id } });
    if (!updatedTripWallet) {
        throw new AppError_1.AppError("Trip wallet not found for driver release", 404);
    }
    tripWallet = updatedTripWallet;
    let driverWallet = await tx.driverWallet.findUnique({ where: { driverId: currentTrip.driverId } });
    if (!driverWallet) {
        driverWallet = await tx.driverWallet.create({
            data: {
                driverId: currentTrip.driverId,
                availableBalance: 0,
                pendingBalance: 0,
                totalEarned: 0,
            },
        });
    }
    driverWallet = await tx.driverWallet.update({
        where: { id: driverWallet.id },
        data: {
            availableBalance: { increment: cappedRelease },
            totalEarned: { increment: cappedRelease },
        },
    });
    const transaction = await tx.walletTransaction.create({
        data: {
            tripWalletId: tripWallet.id,
            driverWalletId: driverWallet.id,
            type: releaseType,
            amount: cappedRelease,
            idempotencyKey: `driver-release:${tripWallet.tripId}:${releaseType}`,
            note: currentTrip.status === client_1.TripStatus.TRIP_ACTIVE
                ? "First driver-fee installment: 30% of driver fee"
                : "Final driver-fee installment: remaining 70% of driver fee",
        },
    });
    await tx.ledgerEntry.create({
        data: {
            tripId: currentTrip.id,
            eventType: currentTrip.status === client_1.TripStatus.TRIP_ACTIVE
                ? client_1.LedgerEventType.DRIVER_RELEASE_FIRST
                : client_1.LedgerEventType.DRIVER_RELEASE_FINAL,
            amountCents: (0, money_1.toCents)(transaction.amount),
            direction: client_1.LedgerDirection.OUTFLOW,
            description: transaction.note ?? "Driver release",
            referenceId: transaction.id,
            idempotencyKey: `wallet-transaction:${transaction.id}`,
        },
    });
    const tripUpdate = await tx.trip.updateMany({
        where: {
            id: currentTrip.id,
            status: currentTrip.status,
            driverAmountReleased: currentTrip.driverAmountReleased,
        },
        data: {
            driverAmountReleased: nextReleased,
            driverAmountRemaining: nextRemaining,
        },
    });
    if (tripUpdate.count !== 1) {
        throw new AppError_1.AppError("Trip changed while releasing driver funds; retry the request", 409);
    }
    return {
        amount: transaction.amount,
        type: transaction.type,
        tripId: currentTrip.id,
        driverWalletId: driverWallet.id,
        tripWalletId: tripWallet.id,
        driverAmountReleased: nextReleased,
        driverAmountRemaining: nextRemaining,
    };
}
async function releaseDriverFunds(tripId, currentUser) {
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    const driver = await (0, authorizationService_1.getDriverForCurrentUser)(currentUser);
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser);
    if (trip.driverId !== driver.id) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    try {
        return await db_1.prisma.$transaction(async (tx) => {
            const currentTrip = await tx.trip.findUnique({ where: { id: tripId } });
            if (!currentTrip) {
                throw new AppError_1.AppError("Trip not found", 404);
            }
            return releaseDriverFundsTx(tx, currentTrip, false);
        });
    }
    catch (error) {
        if (isConcurrentDatabaseWrite(error)) {
            throw new AppError_1.AppError("Driver funds were concurrently updated; retry the request", 409);
        }
        throw error;
    }
}
async function releaseDriverFundsForTripStatus(tx, trip) {
    return releaseDriverFundsTx(tx, trip, true);
}
async function releaseDriverFundsForAdminForceCompletionTx(tx, trip, currentUser) {
    if (currentUser.role !== client_1.UserRole.ADMIN) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    if (trip.status !== client_1.TripStatus.COMPLETED) {
        throw new AppError_1.AppError("Force-completion release requires a completed trip", 400);
    }
    return releaseDriverFundsTx(tx, trip, false, false);
}
exports.default = {
    initializeTripWallet,
    initializeTripWalletTx,
    getTripWallet,
    releaseDriverFunds,
    releaseDriverFundsForTripStatus,
    releaseDriverFundsForAdminForceCompletionTx,
};
