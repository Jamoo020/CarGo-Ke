import { randomBytes } from "crypto";
import { UserRole } from "@prisma/client";
import { ErrorRequestHandler, Request, RequestHandler, Router } from "express";
import type { Express } from "express";
import multer from "multer";
import { AppError } from "../errors/AppError";
import { authenticate, authorize } from "../middleware/authMiddleware";
import { withdrawalRateLimiter } from "../middleware/rateLimitMiddleware";
import { validateMagicBytes } from "../services/inspectionPhotoService";
import { storageService } from "../services/storageService";
import {
  getMyDriverVerificationController,
  getMyDriverWalletController,
  serveDriverVerificationPhotoController,
  submitDriverVerificationController,
  withdrawDriverFundsController,
} from "../controllers/driverController";

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => {
      try {
        callback(null, storageService.getInspectionTempDirectory());
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)), "");
      }
    },
    filename: (_req, _file, callback) => {
      callback(null, `${randomBytes(16).toString("hex")}.upload`);
    },
  }),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 2,
  },
  fileFilter: (_req, file, callback) => {
    const allowedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (allowedMimeTypes.has(file.mimetype)) {
      callback(null, true);
      return;
    }
    callback(new AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400));
  },
});

function getUploadedFiles(req: Request): Express.Multer.File[] {
  if (Array.isArray(req.files)) return req.files;
  if (req.files && typeof req.files === "object") {
    return Object.values(req.files).flat();
  }
  return [];
}

const validateDriverDocumentMagicBytes: RequestHandler = async (req, _res, next) => {
  try {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const licensePhoto = files?.licensePhoto?.[0];
    const idPhoto = files?.idPhoto?.[0];
    if (!licensePhoto || !idPhoto || getUploadedFiles(req).length !== 2) {
      throw new AppError("Upload exactly one license photo and one ID photo", 400);
    }
    await Promise.all(
      [licensePhoto, idPhoto].map((file) => validateMagicBytes(file.path, file.size, file.mimetype)),
    );
    next();
  } catch (error) {
    next(error);
  }
};

const router = Router();

router.get(
  "/drivers/me/verification",
  authenticate,
  authorize([UserRole.DRIVER]),
  getMyDriverVerificationController,
);
router.get(
  "/drivers/me/wallet",
  authenticate,
  authorize([UserRole.DRIVER]),
  getMyDriverWalletController,
);
router.post(
  "/drivers/withdraw",
  withdrawalRateLimiter,
  authenticate,
  authorize([UserRole.DRIVER]),
  withdrawDriverFundsController,
);
router.post(
  "/drivers/verify",
  authenticate,
  authorize([UserRole.DRIVER]),
  upload.fields([
    { name: "licensePhoto", maxCount: 1 },
    { name: "idPhoto", maxCount: 1 },
  ]),
  validateDriverDocumentMagicBytes,
  submitDriverVerificationController,
);
router.get(
  "/drivers/:driverId/verification/photos/:fileName",
  authenticate,
  serveDriverVerificationPhotoController,
);

const cleanupTemporaryUploadsOnError: ErrorRequestHandler = (error, req, _res, next) => {
  const files = getUploadedFiles(req);
  if (files.length > 0) {
    void storageService.cleanupTemporaryFiles(files.map((file) => file.path)).catch((cleanupError: unknown) => {
      console.error("[DriverVerification] Temporary file cleanup failed", cleanupError);
    });
  }
  next(error);
};

router.use(cleanupTemporaryUploadsOnError);

export default router;
