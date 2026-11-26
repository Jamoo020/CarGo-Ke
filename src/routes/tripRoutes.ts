import { randomBytes } from "crypto";
import { UserRole } from "@prisma/client";
import { ErrorRequestHandler, Router } from "express";
import type { Express } from "express";
import multer from "multer";
import { AppError } from "../errors/AppError";
import { authenticate, authorize } from "../middleware/authMiddleware";
import {
  confirmTripCompletionController,
  listTripsController,
  getTripController,
  transitionTripController,
} from "../controllers/tripController";
import {
  serveTripLicensePhotoController,
  uploadTripLicensePhotoController,
} from "../controllers/tripLicensePhotoController";
import { validateTripTransition } from "../middleware/validateRequest";
import { validateMagicBytes } from "../services/inspectionPhotoService";
import { storageService } from "../services/storageService";

const router = Router();

const licensePhotoUpload = multer({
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
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (new Set(["image/jpeg", "image/png", "image/webp"]).has(file.mimetype)) {
      callback(null, true);
      return;
    }
    callback(new AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400));
  },
});

router.post(
  "/trips/:tripId/license-photo",
  authenticate,
  authorize([UserRole.DRIVER]),
  licensePhotoUpload.single("file"),
  async (req, _res, next) => {
    try {
      if (!req.file) throw new AppError("A driver license photo is required", 400);
      await validateMagicBytes(req.file.path, req.file.size, req.file.mimetype);
      next();
    } catch (error) {
      next(error);
    }
  },
  uploadTripLicensePhotoController,
);
router.get(
  "/trips/:tripId/license-photo/:fileName",
  authenticate,
  serveTripLicensePhotoController,
);
router.get("/trips", authenticate, listTripsController);
router.get("/trips/:tripId", authenticate, getTripController);
router.post("/trips/:tripId/completion-confirmations", authenticate, confirmTripCompletionController);
router.post("/trips/:tripId/transitions", authenticate, validateTripTransition, transitionTripController);

const cleanupTemporaryLicensePhotoOnError: ErrorRequestHandler = (error, req, _res, next) => {
  const file = (req as typeof req & { file?: Express.Multer.File }).file;
  if (file) {
    void storageService.cleanupTemporaryFiles([file.path]).catch((cleanupError: unknown) => {
      console.error("[TripLicensePhoto] Temporary file cleanup failed", cleanupError);
    });
  }
  next(error);
};

router.use(cleanupTemporaryLicensePhotoOnError);

export default router;
