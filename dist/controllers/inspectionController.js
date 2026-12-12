"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createInspectionController = createInspectionController;
exports.listInspectionsController = listInspectionsController;
exports.uploadInspectionPhotoController = uploadInspectionPhotoController;
exports.serveInspectionPhotoController = serveInspectionPhotoController;
const AppError_1 = require("../errors/AppError");
const inspectionService_1 = require("../services/inspectionService");
const inspectionPhotoService_1 = require("../services/inspectionPhotoService");
async function createInspectionController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const inspection = await (0, inspectionService_1.createTripInspection)(req.params.tripId, req.body, req.user);
        res.status(201).json({ data: inspection });
    }
    catch (error) {
        next(error);
    }
}
async function listInspectionsController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const inspections = await (0, inspectionService_1.listTripInspections)(req.params.tripId, req.user);
        res.status(200).json({ data: inspections });
    }
    catch (error) {
        next(error);
    }
}
async function uploadInspectionPhotoController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
            throw new AppError_1.AppError("At least one image file is required", 400);
        }
        const uploadedFiles = await Promise.all(req.files.map((file) => (0, inspectionPhotoService_1.uploadInspectionPhoto)(req.params.tripId, file, req.user)));
        res.status(200).json({ data: uploadedFiles });
    }
    catch (error) {
        next(error);
    }
}
async function serveInspectionPhotoController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { tripId, fileName } = req.params;
        const photo = await (0, inspectionPhotoService_1.getInspectionPhotoStream)(tripId, fileName, req.user);
        res.setHeader("Content-Type", photo.mimeType);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).send(photo.fileData);
    }
    catch (error) {
        next(error);
    }
}
