"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const crypto_1 = require("crypto");
const client_1 = require("@prisma/client");
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const AppError_1 = require("../errors/AppError");
const authMiddleware_1 = require("../middleware/authMiddleware");
const tripController_1 = require("../controllers/tripController");
const tripLicensePhotoController_1 = require("../controllers/tripLicensePhotoController");
const validateRequest_1 = require("../middleware/validateRequest");
const inspectionPhotoService_1 = require("../services/inspectionPhotoService");
const storageService_1 = require("../services/storageService");
const router = (0, express_1.Router)();
const licensePhotoUpload = (0, multer_1.default)({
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
router.post("/trips/:tripId/license-photo", authMiddleware_1.authenticate, (0, authMiddleware_1.authorize)([client_1.UserRole.DRIVER]), licensePhotoUpload.single("file"), async (req, _res, next) => {
    try {
        if (!req.file)
            throw new AppError_1.AppError("A driver license photo is required", 400);
        await (0, inspectionPhotoService_1.validateMagicBytes)(req.file.path, req.file.size, req.file.mimetype);
        next();
    }
    catch (error) {
        next(error);
    }
}, tripLicensePhotoController_1.uploadTripLicensePhotoController);
router.get("/trips/:tripId/license-photo/:fileName", authMiddleware_1.authenticate, tripLicensePhotoController_1.serveTripLicensePhotoController);
router.get("/trips", authMiddleware_1.authenticate, tripController_1.listTripsController);
router.get("/trips/:tripId", authMiddleware_1.authenticate, tripController_1.getTripController);
router.post("/trips/:tripId/completion-confirmations", authMiddleware_1.authenticate, tripController_1.confirmTripCompletionController);
router.post("/trips/:tripId/transitions", authMiddleware_1.authenticate, validateRequest_1.validateTripTransition, tripController_1.transitionTripController);
const cleanupTemporaryLicensePhotoOnError = (error, req, _res, next) => {
    const file = req.file;
    if (file) {
        void storageService_1.storageService.cleanupTemporaryFiles([file.path]).catch((cleanupError) => {
            console.error("[TripLicensePhoto] Temporary file cleanup failed", cleanupError);
        });
    }
    next(error);
};
router.use(cleanupTemporaryLicensePhotoOnError);
exports.default = router;
