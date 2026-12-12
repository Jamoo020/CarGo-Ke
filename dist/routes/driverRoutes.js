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
const rateLimitMiddleware_1 = require("../middleware/rateLimitMiddleware");
const inspectionPhotoService_1 = require("../services/inspectionPhotoService");
const storageService_1 = require("../services/storageService");
const driverController_1 = require("../controllers/driverController");
const driverReputationController_1 = require("../controllers/driverReputationController");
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
        files: 4,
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
function getUploadedFiles(req) {
    if (Array.isArray(req.files))
        return req.files;
    if (req.files && typeof req.files === "object") {
        return Object.values(req.files).flat();
    }
    return [];
}
const validateDriverDocumentMagicBytes = async (req, _res, next) => {
    try {
        const files = req.files;
        const licensePhotos = files?.licensePhoto ?? [];
        const idPhotos = files?.idPhoto ?? [];
        if (licensePhotos.length !== 2 || idPhotos.length !== 2 || getUploadedFiles(req).length !== 4) {
            throw new AppError_1.AppError("Upload exactly two license photos and two ID photos", 400);
        }
        await Promise.all([...licensePhotos, ...idPhotos].map((file) => (0, inspectionPhotoService_1.validateMagicBytes)(file.path, file.size, file.mimetype)));
        next();
    }
    catch (error) {
        next(error);
    }
};
const router = (0, express_1.Router)();
router.get("/drivers/:driverId/reputation", authMiddleware_1.authenticate, driverReputationController_1.getDriverReputationController);
router.get("/drivers/me/verification", authMiddleware_1.authenticate, (0, authMiddleware_1.authorize)([client_1.UserRole.DRIVER]), driverController_1.getMyDriverVerificationController);
router.get("/drivers/me/wallet", authMiddleware_1.authenticate, (0, authMiddleware_1.authorize)([client_1.UserRole.DRIVER]), driverController_1.getMyDriverWalletController);
router.post("/drivers/withdraw", rateLimitMiddleware_1.withdrawalRateLimiter, authMiddleware_1.authenticate, (0, authMiddleware_1.authorize)([client_1.UserRole.DRIVER]), driverController_1.withdrawDriverFundsController);
router.post("/drivers/verify", authMiddleware_1.authenticate, (0, authMiddleware_1.authorize)([client_1.UserRole.DRIVER]), upload.fields([
    { name: "licensePhoto", maxCount: 2 },
    { name: "idPhoto", maxCount: 2 },
]), validateDriverDocumentMagicBytes, driverController_1.submitDriverVerificationController);
router.get("/drivers/:driverId/verification/photos/:fileName", authMiddleware_1.authenticate, driverController_1.serveDriverVerificationPhotoController);
const cleanupTemporaryUploadsOnError = (error, req, _res, next) => {
    const files = getUploadedFiles(req);
    if (files.length > 0) {
        void storageService_1.storageService.cleanupTemporaryFiles(files.map((file) => file.path)).catch((cleanupError) => {
            console.error("[DriverVerification] Temporary file cleanup failed", cleanupError);
        });
    }
    next(error);
};
router.use(cleanupTemporaryUploadsOnError);
exports.default = router;
