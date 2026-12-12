"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const crypto_1 = require("crypto");
const multer_1 = __importDefault(require("multer"));
const express_1 = require("express");
const authMiddleware_1 = require("../middleware/authMiddleware");
const AppError_1 = require("../errors/AppError");
const disputeController_1 = require("../controllers/disputeController");
const validateRequest_1 = require("../middleware/validateRequest");
const inspectionPhotoService_1 = require("../services/inspectionPhotoService");
const disputeEvidenceService_1 = require("../services/disputeEvidenceService");
const storageService_1 = require("../services/storageService");
const upload = (0, multer_1.default)({
    storage: multer_1.default.diskStorage({
        destination: (_req, _file, callback) => {
            try {
                callback(null, storageService_1.storageService.getInspectionTempDirectory());
            }
            catch (error) {
                callback(error instanceof Error ? error : new Error(String(error)), "");
            }
        },
        filename: (_req, _file, callback) => {
            callback(null, `${(0, crypto_1.randomBytes)(16).toString("hex")}.upload`);
        },
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, callback) => {
        if (new Set(["image/jpeg", "image/png", "image/webp"]).has(file.mimetype)) {
            callback(null, true);
            return;
        }
        callback(new AppError_1.AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400));
    },
});
const validateEvidenceMagicBytes = async (req, _res, next) => {
    try {
        if (req.file) {
            await (0, inspectionPhotoService_1.validateMagicBytes)(req.file.path, req.file.size, req.file.mimetype);
        }
        next();
    }
    catch (error) {
        next(error);
    }
};
const router = (0, express_1.Router)();
router.post("/trips/:tripId/disputes", authMiddleware_1.authenticate, validateRequest_1.validateCreateDispute, disputeController_1.createDisputeController);
router.get("/disputes/:disputeId", authMiddleware_1.authenticate, disputeController_1.getDisputeController);
router.patch("/disputes/:disputeId", authMiddleware_1.authenticate, validateRequest_1.validateUpdateDispute, disputeController_1.updateDisputeController);
router.post("/disputes/:disputeId/evidence", authMiddleware_1.authenticate, upload.single("file"), validateEvidenceMagicBytes, disputeController_1.uploadDisputeEvidenceController);
router.get("/disputes/:disputeId/evidence/:fileName", authMiddleware_1.authenticate, disputeController_1.serveDisputeEvidenceController);
const cleanupTemporaryUploadOnError = (error, req, _res, next) => {
    const uploadedFile = req.file;
    if (uploadedFile?.path) {
        void (0, disputeEvidenceService_1.cleanupDisputeEvidenceTempFile)(uploadedFile.path).catch((cleanupError) => {
            console.error("[DisputeEvidence] Temporary upload cleanup failed", cleanupError);
        });
    }
    next(error);
};
router.use(cleanupTemporaryUploadOnError);
exports.default = router;
