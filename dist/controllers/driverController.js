"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMyDriverVerificationController = getMyDriverVerificationController;
exports.getMyDriverWalletController = getMyDriverWalletController;
exports.withdrawDriverFundsController = withdrawDriverFundsController;
exports.submitDriverVerificationController = submitDriverVerificationController;
exports.serveDriverVerificationPhotoController = serveDriverVerificationPhotoController;
const AppError_1 = require("../errors/AppError");
const driverVerificationService_1 = require("../services/driverVerificationService");
const driverWalletService_1 = require("../services/driverWalletService");
async function getMyDriverVerificationController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const data = await (0, driverVerificationService_1.getMyDriverVerification)(req.user);
        res.status(200).json({ data });
    }
    catch (error) {
        next(error);
    }
}
async function getMyDriverWalletController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const data = await (0, driverWalletService_1.getMyDriverWallet)(req.user);
        res.status(200).json({ data });
    }
    catch (error) {
        next(error);
    }
}
async function withdrawDriverFundsController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const data = await (0, driverWalletService_1.withdrawDriverFunds)(req.user, {
            amount: req.body?.amount,
            phoneNumber: req.body?.phoneNumber,
            idempotencyKey: req.body?.idempotencyKey,
        });
        res.status(202).json({
            data: {
                id: data.id,
                amount: Number(data.amount),
                note: data.note,
                mpesaPayoutStatus: data.mpesaPayoutStatus,
                mpesaFailureReason: data.mpesaFailureReason,
                createdAt: data.createdAt,
            },
        });
    }
    catch (error) {
        next(error);
    }
}
async function submitDriverVerificationController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const files = req.files;
        const licensePhotos = files?.licensePhoto ?? [];
        const idPhotos = files?.idPhoto ?? [];
        if (licensePhotos.length !== 2 || idPhotos.length !== 2) {
            throw new AppError_1.AppError("Two license photos and two ID photos are required", 400);
        }
        const data = await (0, driverVerificationService_1.submitDriverVerification)(req.user, { nationalId: req.body.nationalId, licenseNumber: req.body.licenseNumber }, { licensePhotos, idPhotos });
        res.status(200).json({ data });
    }
    catch (error) {
        next(error);
    }
}
async function serveDriverVerificationPhotoController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const file = await (0, driverVerificationService_1.getDriverVerificationPhoto)(req.params.driverId, req.params.fileName, req.user);
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Type", file.mimeType);
        res.status(200).send(file.fileData);
    }
    catch (error) {
        next(error);
    }
}
