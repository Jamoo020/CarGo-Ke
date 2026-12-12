"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listUsersController = listUsersController;
exports.getUserController = getUserController;
exports.updateUserStatusController = updateUserStatusController;
exports.listDriversController = listDriversController;
exports.getDriverController = getDriverController;
exports.approveDriverController = approveDriverController;
exports.rejectDriverController = rejectDriverController;
exports.suspendDriverController = suspendDriverController;
exports.reactivateDriverController = reactivateDriverController;
exports.listTripsController = listTripsController;
exports.getTripController = getTripController;
exports.forceResolveTripController = forceResolveTripController;
exports.listPaymentsController = listPaymentsController;
exports.getTripLedgerController = getTripLedgerController;
exports.getPaymentController = getPaymentController;
exports.listWalletTransactionsController = listWalletTransactionsController;
exports.listSettingsController = listSettingsController;
exports.updateSettingController = updateSettingController;
exports.getSettingController = getSettingController;
exports.listAuditLogsController = listAuditLogsController;
exports.getAdminDisputeController = getAdminDisputeController;
exports.adminUpdateDisputeController = adminUpdateDisputeController;
const AppError_1 = require("../errors/AppError");
const adminService_1 = require("../services/adminService");
const disputeService_1 = require("../services/disputeService");
const client_1 = require("@prisma/client");
const socket_1 = require("../socket");
const adminForceResolveService_1 = require("../services/adminForceResolveService");
async function listUsersController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const users = await (0, adminService_1.listUsersAdmin)({
            search: typeof req.query.search === "string" ? req.query.search : undefined,
            role: typeof req.query.role === "string" ? req.query.role : undefined,
            accountStatus: typeof req.query.accountStatus === "string" ? req.query.accountStatus : undefined,
        }, req.user);
        res.status(200).json({ data: users });
    }
    catch (error) {
        next(error);
    }
}
async function getUserController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const user = await (0, adminService_1.getUserAdmin)(req.params.userId, req.user);
        res.status(200).json({ data: user });
    }
    catch (error) {
        next(error);
    }
}
async function updateUserStatusController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const user = await (0, adminService_1.updateUserAccountStatusAdmin)(req.params.userId, req.body, req.user);
        if (user.accountStatus !== client_1.AccountStatus.ACTIVE) {
            const io = req.app.io;
            if (io) {
                (0, socket_1.disconnectUserSockets)(io, user.id);
            }
        }
        res.status(200).json({ data: user });
    }
    catch (error) {
        next(error);
    }
}
async function listDriversController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const drivers = await (0, adminService_1.listDriversAdmin)({ status: typeof req.query.status === "string" ? req.query.status : undefined }, req.user);
        res.status(200).json({ data: drivers });
    }
    catch (error) {
        next(error);
    }
}
async function getDriverController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const driver = await (0, adminService_1.getDriverAdmin)(req.params.driverId, req.user);
        res.status(200).json({ data: driver });
    }
    catch (error) {
        next(error);
    }
}
async function approveDriverController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const driver = await (0, adminService_1.approveDriverAdmin)(req.params.driverId, req.body, req.user);
        res.status(200).json({ data: driver });
    }
    catch (error) {
        next(error);
    }
}
async function rejectDriverController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const driver = await (0, adminService_1.rejectDriverAdmin)(req.params.driverId, req.body, req.user);
        res.status(200).json({ data: driver });
    }
    catch (error) {
        next(error);
    }
}
async function suspendDriverController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const driver = await (0, adminService_1.suspendDriverAdmin)(req.params.driverId, req.body, req.user);
        res.status(200).json({ data: driver });
    }
    catch (error) {
        next(error);
    }
}
async function reactivateDriverController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const driver = await (0, adminService_1.reactivateDriverAdmin)(req.params.driverId, req.body, req.user);
        res.status(200).json({ data: driver });
    }
    catch (error) {
        next(error);
    }
}
async function listTripsController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const trips = await (0, adminService_1.listTripsAdmin)({
            status: typeof req.query.status === "string" ? req.query.status : undefined,
            search: typeof req.query.search === "string" ? req.query.search : undefined,
        }, req.user);
        res.status(200).json({ data: trips });
    }
    catch (error) {
        next(error);
    }
}
async function getTripController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const trip = await (0, adminService_1.getTripAdmin)(req.params.tripId, req.user);
        res.status(200).json({ data: trip });
    }
    catch (error) {
        next(error);
    }
}
async function forceResolveTripController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const result = await (0, adminForceResolveService_1.forceResolveTrip)(req.params.tripId, req.body, req.user);
        res.status(result.payout?.error ? 202 : 200).json({ data: result });
    }
    catch (error) {
        next(error);
    }
}
async function listPaymentsController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const payments = await (0, adminService_1.listPaymentsAdmin)({
            status: typeof req.query.status === "string" ? req.query.status : undefined,
            search: typeof req.query.search === "string" ? req.query.search : undefined,
        }, req.user);
        res.status(200).json({ data: payments });
    }
    catch (error) {
        next(error);
    }
}
async function getTripLedgerController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const ledgerEntries = await (0, adminService_1.getTripLedgerAdmin)(req.params.tripId, req.user);
        res.status(200).json({ data: ledgerEntries });
    }
    catch (error) {
        next(error);
    }
}
async function getPaymentController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const payment = await (0, adminService_1.getPaymentAdmin)(req.params.paymentId, req.user);
        res.status(200).json({ data: payment });
    }
    catch (error) {
        next(error);
    }
}
async function listWalletTransactionsController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const transactions = await (0, adminService_1.listWalletTransactionsAdmin)({
            type: typeof req.query.type === "string" ? req.query.type : undefined,
            search: typeof req.query.search === "string" ? req.query.search : undefined,
        }, req.user);
        res.status(200).json({ data: transactions });
    }
    catch (error) {
        next(error);
    }
}
async function listSettingsController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const settings = await (0, adminService_1.listPlatformSettingsAdmin)(req.user);
        res.status(200).json({ data: settings });
    }
    catch (error) {
        next(error);
    }
}
async function updateSettingController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const setting = await (0, adminService_1.updatePlatformSettingAdmin)(req.params.key, req.body, req.user);
        res.status(200).json({ data: setting });
    }
    catch (error) {
        next(error);
    }
}
async function getSettingController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const setting = await (0, adminService_1.getPlatformSettingAdmin)(req.params.key, req.user);
        res.status(200).json({ data: setting });
    }
    catch (error) {
        next(error);
    }
}
async function listAuditLogsController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const logs = await (0, adminService_1.listAuditLogsAdmin)(req.user);
        res.status(200).json({ data: logs });
    }
    catch (error) {
        next(error);
    }
}
async function getAdminDisputeController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const dispute = await (0, disputeService_1.getDisputeById)(req.params.disputeId, req.user);
        res.status(200).json({ data: dispute });
    }
    catch (error) {
        next(error);
    }
}
async function adminUpdateDisputeController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const dispute = await (0, disputeService_1.updateDispute)(req.params.disputeId, req.body, req.user);
        res.status(200).json({ data: dispute });
    }
    catch (error) {
        next(error);
    }
}
