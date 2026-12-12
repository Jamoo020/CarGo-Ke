"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDispute = createDispute;
exports.createDisputeTx = createDisputeTx;
exports.getDisputeById = getDisputeById;
exports.getDisputeByIdTx = getDisputeByIdTx;
exports.updateDispute = updateDispute;
exports.updateDisputeTx = updateDisputeTx;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const authorizationService_1 = require("./authorizationService");
const tripService_1 = require("./tripService");
const refundService_1 = require("./refundService");
const mpesaRefundService_1 = require("./mpesaRefundService");
const adminAuditService_1 = require("./adminAuditService");
const adminService_1 = require("./adminService");
const money_1 = require("../lib/money");
function normalizeOptionalString(value, fieldName) {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "string") {
        throw new AppError_1.AppError(`${fieldName} must be a string`, 400);
    }
    const trimmed = value.trim();
    if (!trimmed) {
        throw new AppError_1.AppError(`${fieldName} must not be empty`, 400);
    }
    return trimmed;
}
async function createDispute(tripId, payload, currentUser) {
    return db_1.prisma.$transaction(async (tx) => createDisputeTx(tx, tripId, payload, currentUser));
}
async function createDisputeTx(tx, tripId, payload, currentUser) {
    const allowedRoles = [client_1.UserRole.CUSTOMER, client_1.UserRole.AUTHORIZED_REPRESENTATIVE, client_1.UserRole.ADMIN, client_1.UserRole.DRIVER];
    if (!allowedRoles.includes(currentUser.role)) {
        throw new AppError_1.AppError("Only customers, authorized representatives, or admins may open disputes", 403);
    }
    const trip = await (0, authorizationService_1.verifyTripParticipation)(tripId, currentUser, tx);
    const description = normalizeOptionalString(payload.description, "description");
    if (!description) {
        throw new AppError_1.AppError("description is required", 400);
    }
    if (description.length > 1000) {
        throw new AppError_1.AppError("description must not exceed 1000 characters", 400);
    }
    if (payload.category !== undefined) {
        normalizeOptionalString(payload.category, "category");
    }
    if (payload.priority !== undefined) {
        normalizeOptionalString(payload.priority, "priority");
    }
    const existingDispute = await tx.dispute.findUnique({ where: { tripId } });
    if (existingDispute) {
        throw new AppError_1.AppError("A dispute already exists for this trip", 409);
    }
    if (!trip.customerId) {
        throw new AppError_1.AppError("Trip customer not found", 400);
    }
    await (0, tripService_1.transitionTripStatus)(tripId, "disputeTrip", currentUser, {}, tx);
    return tx.dispute.create({
        data: {
            tripId,
            customerId: trip.customerId,
            raisedById: currentUser.userId,
            raisedByRole: currentUser.role,
            description,
            category: payload.category,
            priority: payload.priority,
            status: client_1.DisputeStatus.OPEN,
        },
    });
}
async function getDisputeById(disputeId, currentUser) {
    if (currentUser.role === client_1.UserRole.ADMIN) {
        await (0, adminService_1.assertAdminCapability)(currentUser, adminService_1.ADMIN_CAPABILITIES.DISPUTE_MANAGEMENT);
    }
    return db_1.prisma.$transaction(async (tx) => getDisputeByIdTx(tx, disputeId, currentUser));
}
async function getDisputeByIdTx(tx, disputeId, currentUser) {
    const dispute = await tx.dispute.findUnique({ where: { id: disputeId } });
    if (!dispute) {
        throw new AppError_1.AppError("Dispute not found", 404);
    }
    await (0, authorizationService_1.verifyTripParticipation)(dispute.tripId, currentUser, tx);
    return dispute;
}
async function updateDispute(disputeId, payload, currentUser) {
    const refundIds = [];
    const dispute = await db_1.prisma.$transaction(async (tx) => updateDisputeTx(tx, disputeId, payload, currentUser, refundIds));
    for (const refundId of refundIds) {
        await (0, mpesaRefundService_1.initiateApprovedMpesaRefund)(refundId);
    }
    return dispute;
}
async function updateDisputeTx(tx, disputeId, payload, currentUser, refundIds = []) {
    if (currentUser.role !== client_1.UserRole.ADMIN) {
        throw new AppError_1.AppError("Only admins can resolve disputes", 403);
    }
    await (0, adminService_1.assertAdminCapability)(currentUser, adminService_1.ADMIN_CAPABILITIES.DISPUTE_MANAGEMENT);
    const dispute = await tx.dispute.findUnique({ where: { id: disputeId } });
    if (!dispute) {
        throw new AppError_1.AppError("Dispute not found", 404);
    }
    await (0, authorizationService_1.verifyTripParticipation)(dispute.tripId, currentUser, tx);
    const data = {};
    if (payload.status !== undefined) {
        const normalizedStatus = normalizeOptionalString(payload.status, "status");
        if (!Object.values(client_1.DisputeStatus).includes(normalizedStatus)) {
            throw new AppError_1.AppError("status must be a valid dispute status", 400);
        }
        data.status = normalizedStatus;
    }
    if (payload.resolutionType !== undefined) {
        const normalizedResolutionType = normalizeOptionalString(payload.resolutionType, "resolutionType");
        if (!Object.values(client_1.DisputeResolutionType).includes(normalizedResolutionType)) {
            throw new AppError_1.AppError("resolutionType must be a valid dispute resolution type", 400);
        }
        data.resolutionType = normalizedResolutionType;
    }
    if (payload.resolutionAmount !== undefined) {
        const amount = payload.resolutionAmount;
        if (typeof amount !== "number" || Number.isNaN(amount) || amount < 0) {
            throw new AppError_1.AppError("resolutionAmount must be a non-negative number", 400);
        }
        data.resolutionAmount = amount;
    }
    if (payload.resolutionSummary !== undefined) {
        data.resolutionSummary = normalizeOptionalString(payload.resolutionSummary, "resolutionSummary");
    }
    const normalizedStatus = data.status;
    if (normalizedStatus === client_1.DisputeStatus.RESOLVED || normalizedStatus === client_1.DisputeStatus.CLOSED) {
        // Prevent duplicate resolution
        if (dispute.status === client_1.DisputeStatus.RESOLVED || dispute.status === client_1.DisputeStatus.CLOSED) {
            throw new AppError_1.AppError("Dispute already resolved", 409);
        }
        // If a financial resolution is requested, perform it within the same transaction
        if (data.resolutionType === client_1.DisputeResolutionType.FULL_REFUND || data.resolutionType === client_1.DisputeResolutionType.PARTIAL_REFUND) {
            // Determine refund amount
            let refundAmount = data.resolutionAmount;
            // Fetch payment and associated refunds
            const payment = await tx.payment.findUnique({
                where: { tripId: dispute.tripId },
                include: { refunds: { where: { status: { not: client_1.RefundStatus.FAILED } } } },
            });
            if (!payment) {
                throw new AppError_1.AppError("Payment not found for this trip", 404);
            }
            if (data.resolutionType === client_1.DisputeResolutionType.FULL_REFUND) {
                const alreadyRefundedCents = payment.refunds.reduce((sum, refund) => sum + (0, money_1.toCents)(refund.amount), 0);
                const refundableCents = (0, money_1.toCents)(payment.amount) - alreadyRefundedCents;
                if (refundableCents <= 0) {
                    throw new AppError_1.AppError("Payment has already been fully refunded", 400);
                }
                refundAmount = (0, money_1.fromCents)(refundableCents);
            }
            else {
                // PARTIAL_REFUND requires resolutionAmount
                if (refundAmount === undefined) {
                    throw new AppError_1.AppError("resolutionAmount is required for PARTIAL_REFUND", 400);
                }
                if (typeof refundAmount !== "number" || Number.isNaN(refundAmount) || refundAmount <= 0) {
                    throw new AppError_1.AppError("resolutionAmount must be a positive number", 400);
                }
                const alreadyRefundedCents = payment.refunds.reduce((sum, refund) => sum + (0, money_1.toCents)(refund.amount), 0);
                const refundableCents = (0, money_1.toCents)(payment.amount) - alreadyRefundedCents;
                if ((0, money_1.toCents)(refundAmount) > refundableCents) {
                    throw new AppError_1.AppError("Refund amount exceeds refundable balance", 400);
                }
            }
            // Create refund via refundService within current transaction
            const refund = await (0, refundService_1.createRefundTx)(tx, dispute.tripId, { amount: refundAmount, reason: payload.resolutionSummary ?? "Dispute resolution refund" }, currentUser);
            if (refund.status === client_1.RefundStatus.PENDING) {
                refundIds.push(refund.id);
            }
            data.resolutionAmount = refundAmount;
        }
        data.resolvedAt = new Date();
    }
    else if (payload.status !== undefined) {
        data.resolvedAt = null;
    }
    const updatedDispute = await tx.dispute.update({ where: { id: disputeId }, data });
    await (0, adminAuditService_1.createAdminAuditLog)({
        actorId: currentUser.userId,
        entity: "Dispute",
        entityId: disputeId,
        action: normalizedStatus === client_1.DisputeStatus.RESOLVED || normalizedStatus === client_1.DisputeStatus.CLOSED ? "DISPUTE_RESOLVED" : "DISPUTE_UPDATED",
        capability: "DISPUTE_MANAGEMENT",
        previousState: dispute.status,
        newState: normalizedStatus ?? dispute.status,
        reason: payload.resolutionSummary ?? null,
        result: "SUCCESS",
        metadata: {
            status: normalizedStatus ?? dispute.status,
            resolutionType: payload.resolutionType ?? null,
            resolutionAmount: payload.resolutionAmount ?? null,
        },
        tx,
    });
    return updatedDispute;
}
