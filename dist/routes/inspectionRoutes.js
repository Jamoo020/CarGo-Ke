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
const inspectionPhotoService_1 = require("../services/inspectionPhotoService");
const storageService_1 = require("../services/storageService");
const inspectionController_1 = require("../controllers/inspectionController");
const validateRequest_1 = require("../middleware/validateRequest");
const MAX_TOTAL_UPLOAD_SIZE = 20 * 1024 * 1024;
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
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 10,
        fieldArrayIndexLimit: 10,
    },
    fileFilter: (_req, file, callback) => {
        const allowedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
        if (allowedMimeTypes.has(file.mimetype)) {
            callback(null, true);
            return;
        }
        callback(new AppError_1.AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400));
    },
});
const validateUploadedPhotoMagicBytes = async (req, _res, next) => {
    try {
        if (Array.isArray(req.files)) {
            await Promise.all(req.files.map((file) => (0, inspectionPhotoService_1.validateMagicBytes)(file.path, file.size, file.mimetype)));
        }
        next();
    }
    catch (error) {
        next(error);
    }
};
const enforceAggregateUploadSize = (req, _res, next) => {
    const files = Array.isArray(req.files) ? req.files : [];
    const totalSize = files.reduce((total, file) => total + file.size, 0);
    if (totalSize > MAX_TOTAL_UPLOAD_SIZE) {
        next(new AppError_1.AppError("Total upload size exceeds maximum allowed (20 MB)", 400));
        return;
    }
    next();
};
const router = (0, express_1.Router)();
router.post("/trips/:tripId/inspections/photos", authMiddleware_1.authenticate, upload.array("files", 10), enforceAggregateUploadSize, validateUploadedPhotoMagicBytes, inspectionController_1.uploadInspectionPhotoController);
router.get("/trips/:tripId/inspections/photos/:fileName", authMiddleware_1.authenticate, inspectionController_1.serveInspectionPhotoController);
router.post("/trips/:tripId/inspections", authMiddleware_1.authenticate, validateRequest_1.validateInspection, inspectionController_1.createInspectionController);
router.get("/trips/:tripId/inspections", authMiddleware_1.authenticate, inspectionController_1.listInspectionsController);
const cleanupTemporaryUploadsOnError = (error, req, _res, next) => {
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length > 0) {
        void storageService_1.storageService.cleanupTemporaryFiles(files.map((file) => file.path)).catch((cleanupError) => {
            console.error("[InspectionUpload] Temporary file cleanup failed", cleanupError);
        });
    }
    next(error);
};
router.use(cleanupTemporaryUploadsOnError);
exports.default = router;
