"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDisputeController = createDisputeController;
exports.getDisputeController = getDisputeController;
exports.updateDisputeController = updateDisputeController;
exports.uploadDisputeEvidenceController = uploadDisputeEvidenceController;
exports.serveDisputeEvidenceController = serveDisputeEvidenceController;
const AppError_1 = require("../errors/AppError");
const disputeService_1 = require("../services/disputeService");
const disputeEvidenceService_1 = require("../services/disputeEvidenceService");
async function createDisputeController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const dispute = await (0, disputeService_1.createDispute)(req.params.tripId, req.body, req.user);
        res.status(201).json({ data: dispute });
    }
    catch (error) {
        next(error);
    }
}
async function getDisputeController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const dispute = await (0, disputeService_1.getDisputeById)(req.params.disputeId, req.user);
        res.status(200).json({ data: dispute });
    }
    catch (error) {
        next(error);
    }
}
async function updateDisputeController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const dispute = await (0, disputeService_1.updateDispute)(req.params.disputeId, req.body, req.user);
        res.status(200).json({ data: dispute });
    }
    catch (error) {
        next(error);
    }
}
async function uploadDisputeEvidenceController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        if (!req.file) {
            throw new AppError_1.AppError("An image file is required", 400);
        }
        const dispute = await (0, disputeEvidenceService_1.uploadDisputeEvidence)(req.params.disputeId, req.file, req.user);
        res.status(200).json({ data: dispute });
    }
    catch (error) {
        next(error);
    }
}
async function serveDisputeEvidenceController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const evidence = await (0, disputeEvidenceService_1.getDisputeEvidenceStream)(req.params.disputeId, req.params.fileName, req.user);
        res.setHeader("Content-Type", evidence.mimeType);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).send(evidence.fileData);
    }
    catch (error) {
        next(error);
    }
}
