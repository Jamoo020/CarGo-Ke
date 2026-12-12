"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADMIN_CAPABILITIES = void 0;
exports.assertAdminCapability = assertAdminCapability;
exports.listUsersAdmin = listUsersAdmin;
exports.getUserAdmin = getUserAdmin;
exports.updateUserAccountStatusAdmin = updateUserAccountStatusAdmin;
exports.listDriversAdmin = listDriversAdmin;
exports.getDriverAdmin = getDriverAdmin;
exports.approveDriverAdmin = approveDriverAdmin;
exports.rejectDriverAdmin = rejectDriverAdmin;
exports.suspendDriverAdmin = suspendDriverAdmin;
exports.reactivateDriverAdmin = reactivateDriverAdmin;
exports.listTripsAdmin = listTripsAdmin;
exports.getTripAdmin = getTripAdmin;
exports.getTripLedgerAdmin = getTripLedgerAdmin;
exports.listPaymentsAdmin = listPaymentsAdmin;
exports.getPaymentAdmin = getPaymentAdmin;
exports.listWalletTransactionsAdmin = listWalletTransactionsAdmin;
exports.listPlatformSettingsAdmin = listPlatformSettingsAdmin;
exports.getPlatformSettingAdmin = getPlatformSettingAdmin;
exports.updatePlatformSettingAdmin = updatePlatformSettingAdmin;
exports.listAuditLogsAdmin = listAuditLogsAdmin;
exports.getAdminDispute = getAdminDispute;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const adminAuditService_1 = require("./adminAuditService");
const emailService_1 = require("./emailService");
const driverKycPhotos_1 = require("../lib/driverKycPhotos");
exports.ADMIN_CAPABILITIES = {
    USER_MANAGEMENT: "USER_MANAGEMENT",
    DRIVER_VERIFICATION: "DRIVER_VERIFICATION",
    TRIP_OVERSIGHT: "TRIP_OVERSIGHT",
    PAYMENT_OVERSIGHT: "PAYMENT_OVERSIGHT",
    WALLET_OVERSIGHT: "WALLET_OVERSIGHT",
    DISPUTE_MANAGEMENT: "DISPUTE_MANAGEMENT",
    CONFIGURATION_MANAGEMENT: "CONFIGURATION_MANAGEMENT",
    AUDIT_LOG_ACCESS: "AUDIT_LOG_ACCESS",
};
const VALID_ACCOUNT_STATUS = new Set([client_1.AccountStatus.ACTIVE, client_1.AccountStatus.SUSPENDED, client_1.AccountStatus.DEACTIVATED]);
async function assertAdminCapability(currentUser, capability) {
    const actor = await db_1.prisma.user.findUnique({ where: { id: currentUser.userId } });
    if (!actor) {
        throw new AppError_1.AppError("User not found", 404);
    }
    if (actor.role !== client_1.UserRole.ADMIN) {
        throw new AppError_1.AppError("Forbidden", 403);
    }
    if (actor.accountStatus !== client_1.AccountStatus.ACTIVE) {
        throw new AppError_1.AppError("Admin account is not active", 403);
    }
    if (!Object.values(exports.ADMIN_CAPABILITIES).includes(capability)) {
        throw new AppError_1.AppError("Unsupported admin capability", 400);
    }
    return actor;
}
async function listUsersAdmin({ search, role, accountStatus } = {}, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.USER_MANAGEMENT);
    const where = {};
    if (search) {
        const term = search.trim();
        if (term) {
            where.OR = [
                { email: { contains: term, mode: "insensitive" } },
                { fullName: { contains: term, mode: "insensitive" } },
            ];
        }
    }
    if (role && Object.values(client_1.UserRole).includes(role)) {
        where.role = role;
    }
    if (accountStatus && VALID_ACCOUNT_STATUS.has(accountStatus)) {
        where.accountStatus = accountStatus;
    }
    return db_1.prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            email: true,
            fullName: true,
            role: true,
            accountStatus: true,
            createdAt: true,
            updatedAt: true,
            driverProfile: { select: { id: true, verified: true, verificationStatus: true, licenseNumber: true } },
        },
    });
}
async function getUserAdmin(userId, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.USER_MANAGEMENT);
    const user = await db_1.prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            email: true,
            fullName: true,
            role: true,
            accountStatus: true,
            createdAt: true,
            updatedAt: true,
            driverProfile: { select: { id: true, verified: true, verificationStatus: true, licenseNumber: true } },
        },
    });
    if (!user) {
        throw new AppError_1.AppError("User not found", 404);
    }
    return user;
}
async function updateUserAccountStatusAdmin(userId, payload, currentUser) {
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.USER_MANAGEMENT);
    if (!payload.accountStatus || !VALID_ACCOUNT_STATUS.has(payload.accountStatus)) {
        throw new AppError_1.AppError("accountStatus is required and must be ACTIVE, SUSPENDED, or DEACTIVATED", 400);
    }
    const user = await db_1.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
        throw new AppError_1.AppError("User not found", 404);
    }
    if (user.id === currentUser.userId && payload.accountStatus !== client_1.AccountStatus.ACTIVE) {
        throw new AppError_1.AppError("Administrators cannot disable their own account using this flow", 400);
    }
    const previousState = user.accountStatus;
    const newState = payload.accountStatus;
    const updated = await db_1.prisma.$transaction(async (tx) => {
        const updatedUser = await tx.user.update({
            where: { id: userId },
            data: { accountStatus: newState },
            select: {
                id: true,
                email: true,
                fullName: true,
                role: true,
                accountStatus: true,
                createdAt: true,
                updatedAt: true,
            },
        });
        await (0, adminAuditService_1.createAdminAuditLog)({
            actorId: currentUser.userId,
            entity: "User",
            entityId: userId,
            action: "USER_ACCOUNT_STATUS_UPDATED",
            capability: exports.ADMIN_CAPABILITIES.USER_MANAGEMENT,
            previousState: previousState,
            newState: newState,
            reason: payload.reason ?? null,
            result: "SUCCESS",
            metadata: { accountStatus: newState },
            tx,
        });
        return updatedUser;
    });
    return updated;
}
const DRIVER_VERIFICATION_TRANSITIONS = {
    [client_1.DriverVerificationStatus.PENDING]: [client_1.DriverVerificationStatus.APPROVED, client_1.DriverVerificationStatus.REJECTED],
    [client_1.DriverVerificationStatus.APPROVED]: [client_1.DriverVerificationStatus.SUSPENDED],
    [client_1.DriverVerificationStatus.REJECTED]: [client_1.DriverVerificationStatus.PENDING],
    [client_1.DriverVerificationStatus.SUSPENDED]: [client_1.DriverVerificationStatus.APPROVED],
};
async function applyDriverVerificationDecision(driverId, nextStatus, currentUser, reason) {
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.DRIVER_VERIFICATION);
    const driver = await db_1.prisma.driver.findUnique({
        where: { id: driverId },
        include: { user: true },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver not found", 404);
    }
    if (nextStatus === client_1.DriverVerificationStatus.APPROVED &&
        (!driver.nationalId?.trim() ||
            !driver.licenseNumber?.trim() ||
            (0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.licensePhotoUrl).length === 0 ||
            (0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.idPhotoUrl).length === 0)) {
        throw new AppError_1.AppError("Driver cannot be approved until all identity and license documents are submitted", 409);
    }
    const previousStatus = driver.verificationStatus ?? client_1.DriverVerificationStatus.PENDING;
    if (!DRIVER_VERIFICATION_TRANSITIONS[previousStatus].includes(nextStatus)) {
        throw new AppError_1.AppError(`Invalid driver verification transition from ${previousStatus} to ${nextStatus}`, 400);
    }
    return db_1.prisma.$transaction(async (tx) => {
        const updatedDriver = await tx.driver.update({
            where: { id: driverId },
            data: {
                verificationStatus: nextStatus,
                verificationReason: reason ?? null,
                verificationNotes: reason ?? null,
                lastReviewedByUserId: currentUser.userId,
                verified: nextStatus === client_1.DriverVerificationStatus.APPROVED,
            },
            include: { user: true },
        });
        await (0, adminAuditService_1.createAdminAuditLog)({
            actorId: currentUser.userId,
            entity: "Driver",
            entityId: driverId,
            action: `DRIVER_${nextStatus}`,
            capability: exports.ADMIN_CAPABILITIES.DRIVER_VERIFICATION,
            previousState: previousStatus,
            newState: nextStatus,
            reason: reason ?? null,
            result: "SUCCESS",
            metadata: { userId: driver.user.id },
            tx,
        });
        return updatedDriver;
    });
}
async function listDriversAdmin({ status } = {}, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.DRIVER_VERIFICATION);
    const where = {};
    if (status && Object.values(client_1.DriverVerificationStatus).includes(status)) {
        where.verificationStatus = status;
    }
    return db_1.prisma.driver.findMany({
        where,
        select: {
            id: true,
            userId: true,
            verified: true,
            verificationStatus: true,
            createdAt: true,
            user: { select: { id: true, fullName: true, email: true } },
        },
        orderBy: { createdAt: "desc" },
    });
}
async function getDriverAdmin(driverId, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.DRIVER_VERIFICATION);
    const driver = await db_1.prisma.driver.findUnique({
        where: { id: driverId },
        include: { user: true },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver not found", 404);
    }
    return {
        ...driver,
        licensePhotoUrls: (0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.licensePhotoUrl),
        idPhotoUrls: (0, driverKycPhotos_1.parseDriverKycPhotoUrls)(driver.idPhotoUrl),
    };
}
async function approveDriverAdmin(driverId, payload, currentUser) {
    const driver = await applyDriverVerificationDecision(driverId, client_1.DriverVerificationStatus.APPROVED, currentUser, payload.reason);
    await (0, emailService_1.sendKycApprovedEmail)(driver.user.email, driver.user.fullName ?? "there");
    return driver;
}
async function rejectDriverAdmin(driverId, payload, currentUser) {
    if (!payload.reason || payload.reason.trim().length === 0) {
        throw new AppError_1.AppError("reason is required for driver rejection", 400);
    }
    return applyDriverVerificationDecision(driverId, client_1.DriverVerificationStatus.REJECTED, currentUser, payload.reason);
}
async function suspendDriverAdmin(driverId, payload, currentUser) {
    if (!payload.reason || payload.reason.trim().length === 0) {
        throw new AppError_1.AppError("reason is required for driver suspension", 400);
    }
    return applyDriverVerificationDecision(driverId, client_1.DriverVerificationStatus.SUSPENDED, currentUser, payload.reason);
}
async function reactivateDriverAdmin(driverId, payload, currentUser) {
    if (!payload.reason || payload.reason.trim().length === 0) {
        throw new AppError_1.AppError("reason is required for driver reactivation", 400);
    }
    return applyDriverVerificationDecision(driverId, client_1.DriverVerificationStatus.APPROVED, currentUser, payload.reason);
}
async function listTripsAdmin({ status, search } = {}, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.TRIP_OVERSIGHT);
    const where = {};
    if (status && Object.values(client_1.TripStatus).includes(status)) {
        where.status = status;
    }
    if (search) {
        const term = search.trim();
        if (term) {
            where.OR = [
                { id: { contains: term, mode: "insensitive" } },
                { customerId: { contains: term, mode: "insensitive" } },
                { driverId: { contains: term, mode: "insensitive" } },
            ];
        }
    }
    return db_1.prisma.trip.findMany({
        where,
        include: {
            transportRequest: true,
            customer: true,
            driver: {
                select: {
                    id: true,
                    verified: true,
                    verificationStatus: true,
                    user: { select: { id: true, fullName: true, email: true } },
                },
            },
            payment: true,
            cancellations: {
                where: { status: client_1.CancellationStatus.REQUESTED },
                select: { id: true, status: true, reason: true, initiatorRole: true, createdAt: true },
            },
        },
        orderBy: { createdAt: "desc" },
    });
}
async function getTripAdmin(tripId, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.TRIP_OVERSIGHT);
    const trip = await db_1.prisma.trip.findUnique({
        where: { id: tripId },
        include: {
            transportRequest: { include: { vehicleDetail: true } },
            customer: { select: { fullName: true } },
            driver: {
                select: {
                    id: true,
                    verified: true,
                    verificationStatus: true,
                    user: { select: { fullName: true } },
                },
            },
            payment: true,
            dispute: true,
            cancellations: { orderBy: { createdAt: "desc" } },
            tripWallet: {
                select: {
                    driverCompensationReleased: true,
                    driverCompensationRemaining: true,
                    releaseAccountingVersion: true,
                    fuelAccountingStatus: true,
                },
            },
        },
    });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    return trip;
}
async function getTripLedgerAdmin(tripId, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.WALLET_OVERSIGHT);
    const trip = await db_1.prisma.trip.findUnique({
        where: { id: tripId },
        select: { id: true },
    });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    return db_1.prisma.ledgerEntry.findMany({
        where: { tripId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
}
async function listPaymentsAdmin({ status, search } = {}, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.PAYMENT_OVERSIGHT);
    const where = {};
    if (status && ["PENDING", "CONFIRMED", "FAILED"].includes(status)) {
        where.status = status;
    }
    if (search) {
        const term = search.trim();
        if (term) {
            where.OR = [
                { id: { contains: term, mode: "insensitive" } },
                { tripId: { contains: term, mode: "insensitive" } },
                { providerReference: { contains: term, mode: "insensitive" } },
            ];
        }
    }
    return db_1.prisma.payment.findMany({
        where,
        include: { trip: true, customer: true },
        orderBy: { createdAt: "desc" },
    });
}
async function getPaymentAdmin(paymentId, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.PAYMENT_OVERSIGHT);
    const payment = await db_1.prisma.payment.findUnique({
        where: { id: paymentId },
        include: { trip: true, customer: true, refunds: true, transactions: true },
    });
    if (!payment) {
        throw new AppError_1.AppError("Payment not found", 404);
    }
    return payment;
}
async function listWalletTransactionsAdmin({ type, search } = {}, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.WALLET_OVERSIGHT);
    const where = {};
    if (type) {
        where.type = type;
    }
    if (search) {
        const term = search.trim();
        if (term) {
            where.OR = [
                { id: { contains: term, mode: "insensitive" } },
                { note: { contains: term, mode: "insensitive" } },
            ];
        }
    }
    return db_1.prisma.walletTransaction.findMany({
        where,
        include: { tripWallet: true, driverWallet: true, payment: true, refund: true },
        orderBy: { createdAt: "desc" },
    });
}
async function listPlatformSettingsAdmin(currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.CONFIGURATION_MANAGEMENT);
    return db_1.prisma.platformSetting.findMany({ orderBy: { key: "asc" } });
}
async function getPlatformSettingAdmin(key, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.CONFIGURATION_MANAGEMENT);
    const setting = await db_1.prisma.platformSetting.findUnique({ where: { key } });
    if (!setting) {
        throw new AppError_1.AppError("Setting not found", 404);
    }
    return setting;
}
async function updatePlatformSettingAdmin(key, payload, currentUser) {
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.CONFIGURATION_MANAGEMENT);
    if (!payload.value || typeof payload.value !== "string") {
        throw new AppError_1.AppError("value is required and must be a string", 400);
    }
    const existing = await db_1.prisma.platformSetting.findUnique({ where: { key } });
    const previousValue = existing?.value ?? null;
    const updated = await db_1.prisma.$transaction(async (tx) => {
        const setting = await tx.platformSetting.upsert({
            where: { key },
            create: { key, value: payload.value, description: payload.description ?? null, updatedById: currentUser.userId },
            update: { value: payload.value, description: payload.description ?? existing?.description ?? null, updatedById: currentUser.userId },
        });
        await (0, adminAuditService_1.createAdminAuditLog)({
            actorId: currentUser.userId,
            entity: "PlatformSetting",
            entityId: key,
            action: "CONFIGURATION_UPDATED",
            capability: exports.ADMIN_CAPABILITIES.CONFIGURATION_MANAGEMENT,
            previousState: previousValue,
            newState: payload.value,
            reason: payload.description ?? null,
            result: "SUCCESS",
            metadata: { key, value: payload.value },
            tx,
        });
        return setting;
    });
    return updated;
}
async function listAuditLogsAdmin(currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.AUDIT_LOG_ACCESS);
    return db_1.prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
}
async function getAdminDispute(disputeId, currentUser) {
    if (!currentUser) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    await assertAdminCapability(currentUser, exports.ADMIN_CAPABILITIES.DISPUTE_MANAGEMENT);
    const dispute = await db_1.prisma.dispute.findUnique({ where: { id: disputeId } });
    if (!dispute) {
        throw new AppError_1.AppError("Dispute not found", 404);
    }
    return dispute;
}
