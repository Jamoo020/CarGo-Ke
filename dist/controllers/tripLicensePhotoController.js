"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.uploadTripLicensePhotoController = uploadTripLicensePhotoController;
exports.serveTripLicensePhotoController = serveTripLicensePhotoController;
const AppError_1 = require("../errors/AppError");
const tripLicensePhotoService_1 = require("../services/tripLicensePhotoService");
async function uploadTripLicensePhotoController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        if (!req.file)
            throw new AppError_1.AppError("A driver license photo is required", 400);
        const data = await (0, tripLicensePhotoService_1.uploadTripLicensePhoto)(req.params.tripId, req.user, req.file);
        res.status(200).json({ data });
    }
    catch (error) {
        next(error);
    }
}
async function serveTripLicensePhotoController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const file = await (0, tripLicensePhotoService_1.getTripLicensePhoto)(req.params.tripId, req.params.fileName, req.user);
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Type", file.mimeType);
        res.status(200).send(file.fileData);
    }
    catch (error) {
        next(error);
    }
}
